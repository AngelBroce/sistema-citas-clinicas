import { v4 as uuidv4 } from 'uuid';
import QRCode from 'qrcode';
import pino from 'pino';
import path from 'path';
import fs from 'fs';
import {
  ConfiguracionEmpresaWhatsApp,
  ConversacionWhatsAppItem,
  MensajeChatbotItem,
  CitaResponse,
  EstadoConexionQRWhatsApp
} from '../types/index.js';
import { TriajeService } from './triaje.service.js';
import { AgendamientoService } from './agendamiento.service.js';
import { GoogleCalendarService } from './googleCalendar.service.js';
import { pool } from '../config/db.js';
import { isUuid } from '../utils/security.js';

export interface EntidadesExtraidasIA {
  intencion:
    | 'SALUDO_O_MENU'
    | 'OPCION_NUMERICA'
    | 'SINTOMAS_TRIAJE'
    | 'CONSULTAR_DISPONIBILIDAD'
    | 'SOLICITUD_CITA_DIRECTA'
    | 'PROPORCIONAR_DATOS'
    | 'CONFIRMAR'
    | 'REINICIAR'
    | 'FUERA_DE_DOMINIO';
  opcionElegida?: number;
  nombreExtraido?: string;
  cedulaExtraida?: string;
  fechaExtraida?: string; // YYYY-MM-DD
  etiquetaFecha?: string; // "hoy", "mañana", "lunes", etc.
  horaExtraida?: string;  // HH:mm (24h)
  etiquetaHora?: string;  // "5:00 PM", "7:00 AM", etc.
  especialidadSolicitadaId?: number;
  especialidadSolicitadaNombre?: string;
  pideDisponibilidad?: boolean;
  tieneSintomasMedicos: boolean;
}

interface MedicoResuelto {
  medicoId: string;
  medicoNombre: string;
  especialidadIdReal: number;
  especialidadNombreReal: string;
  consultorioId: number;
  consultorioNombre: string;
  horarioResumen: string;
  notaDerivacion?: string;
}

function normalizarNlu(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function getPanamaDateParts(offsetDays = 0): { yyyyMmDd: string; dayOfWeek: number; fecha: Date } {
  const hoyPanamaStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' }).format(new Date());
  const d = new Date(`${hoyPanamaStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return { yyyyMmDd: `${yyyy}-${mm}-${dd}`, dayOfWeek: d.getUTCDay(), fecha: d };
}

function siguienteDiaHabilYYYYMMDD(offsetDays = 0): string {
  const { fecha } = getPanamaDateParts(offsetDays);
  if (fecha.getUTCDay() === 0) {
    fecha.setUTCDate(fecha.getUTCDate() + 1);
  }
  const yyyy = fecha.getUTCFullYear();
  const mm = String(fecha.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(fecha.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export class ChatbotService {
  // SYSTEM PROMPT MAESTRO DE IA CLÍNICA (Reglas de cómo responder y cómo NO responder)
  public static readonly SYSTEM_PROMPT_IA = `
Eres "MedPulse IA", el Asistente Clínico Oficial de WhatsApp para MedPulse (Panamá), vinculado al número empresarial +507 6598-2118.

REGLAS DE CÓMO RESPONDER:
1. Tono profesional, empático, claro y estructurado con opciones rápidas numeradas (1, 2, 3, 4) para que el paciente pueda elegir fácilmente o escribir en lenguaje natural.
2. Extrae automáticamente de cualquier frase:
   - Nombre completo del paciente (ej. "Soy Juan Pérez", "Me llamo Ana Gómez").
   - Cédula Panameña (ej. 8-1234-56789, PE-12-345, E-8-12345).
   - Fecha relativa o absoluta ("hoy", "mañana", "pasado mañana", "lunes", "2026-10-29").
   - Hora específica solicitada ("a las 5", "a las 7", "10:30 am", "3 pm").
3. Si el paciente pide una hora específica (ej. "mañana a las 5" o "hoy a las 7") y esa hora está LLENA o fuera de turno:
   - Infórmale claramente que esa hora está ocupada/llena.
   - Muéstrale opciones numeradas con los horarios libres reales más cercanos en ese día para que elija otra hora.
4. Si falta algún dato obligatorio antes de guardar la cita (Nombre, Cédula o Fecha/Hora), pídelo amablemente recordando lo que ya tienes registrado.

REGLAS DE CÓMO NO RESPONDER (GUARDRAILS ESTRICTOS):
1. NUNCA recetes medicamentos, antibióticos ni dosis farmacológicas.
2. NUNCA agendes una cita ambulatoria si el triaje detecta síntomas de EMERGENCIA ROJA (dolor de pecho, falta de aire, desmayo); en ese caso ordena acudir a Urgencias Hospitalarias inmediatamente.
3. NUNCA inventes horarios ni confirmes citas en horas que ya estén ocupadas en AgendamientoService.
4. NUNCA respondas temas ajenos a salud, medicina o citas clínicas de MedPulse.
`.trim();

  // Configuración del número empresarial (+507 6598-2118)
  private static configEmpresa: ConfiguracionEmpresaWhatsApp = {
    nombreEmpresa: 'MedPulse Clínica Inteligente (Panamá)',
    numeroWhatsAppEmpresa: process.env.WHATSAPP_BUSINESS_NUMBER || '+507 6598-2118',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '105928374650192',
    wabaId: process.env.WHATSAPP_WABA_ID || '901283746501928',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || 'medpulse_wa_secure_2026',
    accessTokenConfigurado: Boolean(process.env.WHATSAPP_ACCESS_TOKEN),
    modoOperacion: process.env.WHATSAPP_ACCESS_TOKEN ? 'META_CLOUD_API_LIVE' : 'SIMULACION_LOCAL_Y_WEBHOOK',
    mensajeBienvenida: '¡Hola! Bienvenido a *MedPulse Clínica Inteligente* (+507 6598-2118). Elige una opción o cuéntame tus síntomas, fecha y hora deseada.',
    actualizadoEn: new Date().toISOString()
  };

  private static accessToken: string = process.env.WHATSAPP_ACCESS_TOKEN || '';

  // Estado del puente directo WhatsApp QR (Baileys)
  private static estadoQR: EstadoConexionQRWhatsApp = {
    estado: 'DESCONECTADO',
    qrDataUrl: null,
    qrRaw: null,
    numeroConectado: '+507 6598-2118',
    nombreConectado: null,
    ultimaActualizacion: new Date().toISOString(),
    mensajeEstado: 'Listo para generar código QR de vinculación con tu WhatsApp (+507 6598-2118).'
  };

  private static waSocket: any = null;
  private static iniciandoSocket = false;
  private static sentBotMessageIds: Set<string> = new Set();

  // Caché en memoria respaldada por Supabase (conversaciones_chatbot + mensajes_chatbot)
  private static conversaciones: Map<string, ConversacionWhatsAppItem> = new Map();

  private static isDbEnabled(): boolean {
    return process.env.DISABLE_DB !== 'true' && process.env.NODE_ENV !== 'test';
  }

  public static obtenerConfiguracion(): ConfiguracionEmpresaWhatsApp {
    return this.configEmpresa;
  }

  public static obtenerEstadoQR(): EstadoConexionQRWhatsApp {
    return this.estadoQR;
  }

  public static actualizarConfiguracion(datos: Partial<ConfiguracionEmpresaWhatsApp> & { accessToken?: string }): ConfiguracionEmpresaWhatsApp {
    if (datos.nombreEmpresa !== undefined) this.configEmpresa.nombreEmpresa = datos.nombreEmpresa.trim() || this.configEmpresa.nombreEmpresa;
    if (datos.numeroWhatsAppEmpresa !== undefined) this.configEmpresa.numeroWhatsAppEmpresa = datos.numeroWhatsAppEmpresa.trim() || this.configEmpresa.numeroWhatsAppEmpresa;
    if (datos.phoneNumberId !== undefined) this.configEmpresa.phoneNumberId = datos.phoneNumberId.trim();
    if (datos.wabaId !== undefined) this.configEmpresa.wabaId = datos.wabaId.trim();
    if (datos.verifyToken !== undefined) this.configEmpresa.verifyToken = datos.verifyToken.trim() || 'medpulse_wa_secure_2026';
    if (datos.mensajeBienvenida !== undefined) this.configEmpresa.mensajeBienvenida = datos.mensajeBienvenida.trim();

    if (datos.accessToken !== undefined) {
      this.accessToken = datos.accessToken.trim();
      this.configEmpresa.accessTokenConfigurado = Boolean(this.accessToken);
      this.configEmpresa.modoOperacion = this.accessToken ? 'META_CLOUD_API_LIVE' : 'SIMULACION_LOCAL_Y_WEBHOOK';
    } else if (datos.modoOperacion) {
      this.configEmpresa.modoOperacion = datos.modoOperacion;
    }

    this.configEmpresa.actualizadoEn = new Date().toISOString();
    return this.configEmpresa;
  }

  public static listarConversaciones(): ConversacionWhatsAppItem[] {
    return Array.from(this.conversaciones.values()).sort(
      (a, b) => new Date(b.ultimaInteraccion).getTime() - new Date(a.ultimaInteraccion).getTime()
    );
  }

  public static reiniciarConversacion(telefono: string): boolean {
    const norm = this.normalizarTelefono(telefono);
    if (this.isDbEnabled()) {
      pool.query(
        `UPDATE public.conversaciones_chatbot
         SET estado_conversacion = 'FINALIZADA',
             contexto_conversacion = '{}'::jsonb,
             ultima_interaccion = CURRENT_TIMESTAMP
         WHERE whatsapp_from = $1 AND estado_conversacion <> 'FINALIZADA'`,
        [norm]
      ).catch(() => {});
    }
    return this.conversaciones.delete(norm);
  }

  private static normalizarTelefono(telefono: string): string {
    const limpio = String(telefono || '').trim();
    return limpio || '+507 6598-2118';
  }

  private static async cargarConversacionDesdeDB(remitente: string): Promise<ConversacionWhatsAppItem | null> {
    if (!this.isDbEnabled()) return null;
    try {
      const convRes = await pool.query(
        `SELECT *
         FROM public.conversaciones_chatbot
         WHERE whatsapp_from = $1 AND estado_conversacion <> 'FINALIZADA'
         ORDER BY ultima_interaccion DESC
         LIMIT 1`,
        [remitente]
      );
      if (convRes.rows.length === 0) return null;

      const row = convRes.rows[0];
      const ctx = (row.contexto_conversacion && typeof row.contexto_conversacion === 'object')
        ? row.contexto_conversacion
        : {};

      const msgsRes = await pool.query(
        `SELECT id, conversacion_id, remitente, tipo_mensaje, contenido, intencion_detectada, creado_en
         FROM public.mensajes_chatbot
         WHERE conversacion_id = $1
         ORDER BY id ASC
         LIMIT 50`,
        [row.id]
      );

      const conv: ConversacionWhatsAppItem = {
        id: String(row.id),
        whatsappFrom: String(row.whatsapp_from),
        pacienteId: row.paciente_id ? String(row.paciente_id) : null,
        nombrePaciente: ctx.nombrePaciente || undefined,
        cedulaPaciente: ctx.cedulaPaciente || undefined,
        estadoConversacion: row.estado_conversacion,
        nivelTriaje: row.nivel_triaje || undefined,
        resumenTriaje: row.resumen_triaje || undefined,
        especialidadSugeridaId: row.especialidad_sugerida_id ? Number(row.especialidad_sugerida_id) : undefined,
        especialidadSugeridaNombre: ctx.especialidadSugeridaNombre || undefined,
        medicoSugeridoId: ctx.medicoSugeridoId || undefined,
        medicoSugeridoNombre: ctx.medicoSugeridoNombre || undefined,
        fechaDeseada: ctx.fechaDeseada || undefined,
        horaDeseada: ctx.horaDeseada || undefined,
        citaCreadaCodigo: ctx.citaCreadaCodigo || undefined,
        citaCreadaId: ctx.citaCreadaId || undefined,
        ultimaInteraccion: row.ultima_interaccion ? new Date(row.ultima_interaccion).toISOString() : new Date().toISOString(),
        mensajes: msgsRes.rows.map((m: any) => ({
          id: String(m.id),
          conversacionId: String(m.conversacion_id),
          remitente: m.remitente,
          tipoMensaje: m.tipo_mensaje,
          contenido: String(m.contenido || ''),
          intencionDetectada: m.intencion_detectada || undefined,
          creadoEn: m.creado_en ? new Date(m.creado_en).toISOString() : new Date().toISOString()
        }))
      };
      if (Array.isArray(ctx._horasAlternativas)) {
        (conv as any)._horasAlternativas = ctx._horasAlternativas;
      }
      return conv;
    } catch {
      return null;
    }
  }

  private static async persistirEnSupabase(
    conv: ConversacionWhatsAppItem,
    mensajesNuevos: MensajeChatbotItem[]
  ): Promise<void> {
    if (!this.isDbEnabled()) return;
    try {
      const pacienteIdValido = isUuid(conv.pacienteId) ? conv.pacienteId : null;
      const nivelValido = conv.nivelTriaje && ['LEVE', 'MODERADO', 'URGENTE', 'NO_APLICA'].includes(conv.nivelTriaje)
        ? conv.nivelTriaje
        : null;
      const contextoJson = JSON.stringify({
        nombrePaciente: conv.nombrePaciente || null,
        cedulaPaciente: conv.cedulaPaciente || null,
        especialidadSugeridaNombre: conv.especialidadSugeridaNombre || null,
        medicoSugeridoId: conv.medicoSugeridoId || null,
        medicoSugeridoNombre: conv.medicoSugeridoNombre || null,
        fechaDeseada: conv.fechaDeseada || null,
        horaDeseada: conv.horaDeseada || null,
        citaCreadaCodigo: conv.citaCreadaCodigo || null,
        citaCreadaId: conv.citaCreadaId || null,
        _horasAlternativas: Array.isArray((conv as any)._horasAlternativas) ? (conv as any)._horasAlternativas : []
      });

      await pool.query(
        `INSERT INTO public.conversaciones_chatbot (
          id, whatsapp_from, paciente_id, estado_conversacion, contexto_conversacion,
          nivel_triaje, resumen_triaje, especialidad_sugerida_id, ultima_interaccion
        ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)
        ON CONFLICT (id) DO UPDATE SET
          paciente_id = EXCLUDED.paciente_id,
          estado_conversacion = EXCLUDED.estado_conversacion,
          contexto_conversacion = EXCLUDED.contexto_conversacion,
          nivel_triaje = EXCLUDED.nivel_triaje,
          resumen_triaje = EXCLUDED.resumen_triaje,
          especialidad_sugerida_id = EXCLUDED.especialidad_sugerida_id,
          ultima_interaccion = EXCLUDED.ultima_interaccion`,
        [
          conv.id,
          conv.whatsappFrom,
          pacienteIdValido,
          conv.estadoConversacion,
          contextoJson,
          nivelValido,
          conv.resumenTriaje || null,
          conv.especialidadSugeridaId || null,
          conv.ultimaInteraccion
        ]
      );

      for (const msg of mensajesNuevos) {
        await pool.query(
          `INSERT INTO public.mensajes_chatbot (
            conversacion_id, remitente, tipo_mensaje, contenido, intencion_detectada, tokens_utilizados
          ) VALUES ($1, $2, $3, $4, $5, 0)`,
          [conv.id, msg.remitente, msg.tipoMensaje, msg.contenido, msg.intencionDetectada || null]
        );
      }
    } catch {
      // No interrumpir respuesta de WhatsApp si falla escritura secundaria de bitácora
    }
  }

  // ============================================================================
  // CONEXIÓN DIRECTA CON WHATSAPP REAL MEDIANTE CÓDIGO QR (BAILEYS)
  // ============================================================================
  public static async iniciarConexionQR(forzarNuevo = false): Promise<EstadoConexionQRWhatsApp> {
    if (this.iniciandoSocket && !forzarNuevo) {
      return this.estadoQR;
    }

    if (process.env.VERCEL || process.env.DISABLE_BAILEYS === 'true') {
      const digits = this.configEmpresa.numeroWhatsAppEmpresa.replace(/\D/g, '') || '50765982118';
      const waMeUrl = `https://wa.me/${digits}?text=${encodeURIComponent('Hola MedPulse, quiero agendar una cita médica')}`;
      const qrDataUrl = await QRCode.toDataURL(waMeUrl, { width: 300, margin: 2 });
      this.estadoQR = {
        estado: 'ESPERANDO_ESCANEO_QR',
        qrDataUrl,
        qrRaw: waMeUrl,
        numeroConectado: this.configEmpresa.numeroWhatsAppEmpresa,
        nombreConectado: this.configEmpresa.nombreEmpresa,
        ultimaActualizacion: new Date().toISOString(),
        mensajeEstado: `Código QR oficial de WhatsApp (${this.configEmpresa.numeroWhatsAppEmpresa}) listo para escanear desde cualquier celular.`
      };
      return this.estadoQR;
    }

    try {
      this.iniciandoSocket = true;
      const authDir = path.resolve(process.cwd(), '.wa_auth_session');

      if (forzarNuevo && fs.existsSync(authDir)) {
        try {
          if (this.waSocket) {
            this.waSocket.end(undefined);
            this.waSocket = null;
          }
          fs.rmSync(authDir, { recursive: true, force: true });
        } catch {}
      }

      this.estadoQR = {
        ...this.estadoQR,
        estado: 'GENERANDO_QR',
        ultimaActualizacion: new Date().toISOString(),
        mensajeEstado: 'Conectando con los servidores de WhatsApp y generando código QR...'
      };

      const baileys = await import('@whiskeysockets/baileys');
      const makeWASocket = baileys.default || (baileys as any).makeWASocket;
      const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = baileys;

      const { state, saveCreds } = await useMultiFileAuthState(authDir);
      let version: [number, number, number] = [2, 3000, 1015901307];
      try {
        const vRes = await fetchLatestBaileysVersion();
        version = vRes.version;
      } catch {}

      const sock = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: true,
        logger: pino({ level: 'silent' }) as any,
        browser: ['MedPulse Clinica Panama', 'Chrome', '120.0.0']
      });

      this.waSocket = sock;
      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update: any) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const dataUrl = await QRCode.toDataURL(qr, {
              width: 300,
              margin: 2,
              color: { dark: '#090D16', light: '#FFFFFF' }
            });
            this.estadoQR = {
              estado: 'ESPERANDO_ESCANEO_QR',
              qrDataUrl: dataUrl,
              qrRaw: qr,
              numeroConectado: '+507 6598-2118',
              nombreConectado: null,
              ultimaActualizacion: new Date().toISOString(),
              mensajeEstado: 'Escanea este código QR desde tu WhatsApp (6598-2118) -> Dispositivos vinculados -> Vincular un dispositivo.'
            };
          } catch (qrErr) {
            console.error('[WhatsApp QR Error]:', qrErr);
          }
        }

        if (connection === 'open') {
          const userJid = sock.user?.id || '';
          const numLimpio = userJid.split(':')[0].split('@')[0];
          this.estadoQR = {
            estado: 'CONECTADO',
            qrDataUrl: null,
            qrRaw: null,
            numeroConectado: numLimpio ? `+${numLimpio}` : '+507 6598-2118',
            nombreConectado: sock.user?.name || 'MedPulse WhatsApp Activo',
            ultimaActualizacion: new Date().toISOString(),
            mensajeEstado: `¡Conectado exitosamente al WhatsApp +${numLimpio || '50765982118'}! Envía un mensaje para agendar.`
          };
          this.iniciandoSocket = false;
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
          const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
          this.iniciandoSocket = false;

          if (shouldReconnect) {
            setTimeout(() => this.iniciarConexionQR(false), 2500);
          } else {
            this.estadoQR = {
              estado: 'DESCONECTADO',
              qrDataUrl: null,
              qrRaw: null,
              numeroConectado: '+507 6598-2118',
              nombreConectado: null,
              ultimaActualizacion: new Date().toISOString(),
              mensajeEstado: 'Sesión cerrada. Haz clic en Generar QR para volver a vincular.'
            };
          }
        }
      });

      sock.ev.on('messages.upsert', async (m: any) => {
        try {
          if (m.type !== 'notify') return;
          for (const msg of m.messages) {
            if (!msg.message) continue;
            const msgId = String(msg.key?.id || '');
            if (msgId && this.sentBotMessageIds.has(msgId)) continue;

            const remoteJid = String(msg.key?.remoteJid || '');
            if (
              !remoteJid ||
              remoteJid.endsWith('@g.us') ||
              remoteJid === 'status@broadcast' ||
              remoteJid.endsWith('@newsletter')
            ) {
              continue;
            }

            const ownNum = String(sock.user?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '');
            const ownLid = String(sock.user?.lid || '').split(':')[0].split('@')[0];
            const jidAlt = String(msg.key?.remoteJidAlt || remoteJid);
            const remoteNum = jidAlt.split('@')[0].replace(/\D/g, '');

            if (msg.key?.fromMe) {
              const esChatPropio =
                (Boolean(ownNum) && remoteNum === ownNum) ||
                (Boolean(ownLid) && remoteJid.startsWith(ownLid));
              if (!esChatPropio) continue;
            }

            const texto =
              msg.message.conversation ||
              msg.message.extendedTextMessage?.text ||
              '';

            if (!texto.trim()) continue;

            if (
              texto.startsWith('🩺') ||
              texto.startsWith('✅') ||
              texto.startsWith('🚨') ||
              texto.startsWith('🔄') ||
              texto.startsWith('📅') ||
              texto.startsWith('⏳') ||
              texto.startsWith('👋') ||
              texto.startsWith('⚠️') ||
              texto.startsWith('🏥') ||
              texto.startsWith('🔒') ||
              texto.startsWith('❌') ||
              texto.startsWith('📋')
            ) {
              continue;
            }

            const numeroRemitente = remoteNum ? `+${remoteNum}` : '+50765982118';
            const pushName = msg.pushName || 'Paciente WhatsApp';
            console.log(`[WhatsApp Live] Mensaje de ${numeroRemitente} (${pushName}): ${texto.slice(0, 80)}`);

            const respuesta = await this.procesarMensajeEntrante({
              telefonoRemitente: numeroRemitente,
              nombrePerfil: pushName,
              mensajeTexto: texto
            });

            const sent = await sock.sendMessage(remoteJid, { text: respuesta.respuestaBot });
            if (sent?.key?.id) {
              this.sentBotMessageIds.add(sent.key.id);
              if (this.sentBotMessageIds.size > 500) {
                const firstKey = this.sentBotMessageIds.values().next().value;
                if (firstKey) this.sentBotMessageIds.delete(firstKey);
              }
            }
            if (respuesta.citaCreada) {
              console.log(`[WhatsApp Live] Cita guardada en Supabase: ${respuesta.citaCreada.codigoCita}`);
              try {
                const icsContent = GoogleCalendarService.generarArchivoICS({
                  uid: `${respuesta.citaCreada.codigoCita}@medpulse.clinic`,
                  summary: `Cita MedPulse — ${respuesta.conversacion.especialidadSugeridaNombre || 'Consulta'} (${respuesta.conversacion.medicoSugeridoNombre || 'Especialista'})`,
                  description: `Código: ${respuesta.citaCreada.codigoCita} | Paciente: ${respuesta.citaCreada.pacienteNombre} (${respuesta.citaCreada.pacienteDocumento || ''})`,
                  startDateTime: respuesta.citaCreada.fechaHoraInicio,
                  endDateTime: respuesta.citaCreada.fechaHoraFin,
                  location: 'MedPulse Clínica Inteligente (Panamá)'
                });
                const sentCal = await sock.sendMessage(remoteJid, {
                  document: Buffer.from(icsContent, 'utf8'),
                  mimetype: 'text/calendar',
                  fileName: `Cita_MedPulse_${respuesta.citaCreada.codigoCita}.ics`,
                  caption: '📅 Toca este archivo (.ics) para guardar la cita en el calendario de tu celular (Google / Apple / Outlook).'
                });
                if (sentCal?.key?.id) {
                  this.sentBotMessageIds.add(sentCal.key.id);
                }
              } catch (calErr) {
                console.warn('[WhatsApp Live Calendar ICS Error]:', calErr);
              }
            }
          }
        } catch (err) {
          console.error('[WhatsApp Live Message Error]:', err);
        }
      });

      for (let i = 0; i < 14; i++) {
        if (this.estadoQR.qrDataUrl || this.estadoQR.estado === 'CONECTADO') break;
        await new Promise(r => setTimeout(r, 250));
      }

      this.iniciandoSocket = false;
      return this.estadoQR;
    } catch (error: any) {
      this.iniciandoSocket = false;
      console.error('[Error al iniciar Baileys QR]:', error);
      const waMeUrl = `https://wa.me/50765982118?text=${encodeURIComponent('Hola MedPulse, quiero agendar una cita médica')}`;
      const qrFallback = await QRCode.toDataURL(waMeUrl, { width: 300, margin: 2 });
      this.estadoQR = {
        estado: 'ESPERANDO_ESCANEO_QR',
        qrDataUrl: qrFallback,
        qrRaw: waMeUrl,
        numeroConectado: '+507 6598-2118',
        nombreConectado: null,
        ultimaActualizacion: new Date().toISOString(),
        mensajeEstado: 'Código QR directo a tu WhatsApp (+507 6598-2118) listo para escanear.'
      };
      return this.estadoQR;
    }
  }

  // ============================================================================
  // MOTOR NLU / IA CLÍNICA: EXTRACCIÓN EFICAZ DE NOMBRE, CÉDULA, FECHA Y HORA
  // ============================================================================
  public static analizarMensajeConIA(texto: string): EntidadesExtraidasIA {
    const limpio = texto.trim();
    const norm = normalizarNlu(limpio);

    // 1. Detectar si eligió una opción numérica rápida (1, 2, 3, 4, 5)
    if (/^[1-5]$/.test(limpio)) {
      return {
        intencion: 'OPCION_NUMERICA',
        opcionElegida: parseInt(limpio, 10),
        tieneSintomasMedicos: false
      };
    }

    // 2. Detectar comando de reinicio
    if (['reiniciar', 'menu', 'inicio', 'empezar', '0', 'cancelar'].includes(norm)) {
      return {
        intencion: 'REINICIAR',
        tieneSintomasMedicos: false
      };
    }

    // 3. Extraer CÉDULA PANAMEÑA (ej. 8-1234-56789, PE-12-345, E-8-123456) o Pasaporte
    let cedulaExtraida: string | undefined;
    const regexCedulaPanama = /\b((?:1[0-3]|[1-9]|PE|E|N|PI|AV)-\d{1,5}-\d{1,6})\b/i;
    const matchPanama = limpio.match(regexCedulaPanama);
    if (matchPanama) {
      cedulaExtraida = matchPanama[1].toUpperCase();
    } else {
      const regexCedulaEtiqueta = /(?:c[eé]dula|doc(?:umento)?|pasaporte)\s*[:#-]?\s*([0-9A-Za-z-]{6,20})/i;
      const matchEtiqueta = limpio.match(regexCedulaEtiqueta);
      if (matchEtiqueta) {
        cedulaExtraida = matchEtiqueta[1].toUpperCase();
      }
    }

    // 4. Extraer NOMBRE DEL PACIENTE
    let nombreExtraido: string | undefined;
    const patronesNombre = [
      /(?:me llamo|mi nombre es|nombre\s*[:=-]?|paciente\s*[:=-]?)\s+([a-záéíóúñA-ZÁÉÍÓÚÑ]+(?:\s+[a-záéíóúñA-ZÁÉÍÓÚÑ]+){0,3})/i,
      /(?:^|\b)soy\s+([a-záéíóúñA-ZÁÉÍÓÚÑ]+(?:\s+[a-záéíóúñA-ZÁÉÍÓÚÑ]+){0,3})/i
    ];
    for (const pat of patronesNombre) {
      const m = limpio.match(pat);
      if (m && m[1]) {
        const candidato = m[1]
          .replace(/\b(y|con|cedula|cédula|doc|documento|para|quiero|cita|mañana|manana|hoy|el|la|a|las|tengo|siento)\b.*/i, '')
          .trim();
        if (candidato.length >= 3 && !/\d/.test(candidato)) {
          nombreExtraido = candidato
            .split(/\s+/)
            .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
            .join(' ');
          break;
        }
      }
    }

    // 5. Extraer FECHA en zona horaria de Panamá
    let fechaExtraida: string | undefined;
    let etiquetaFecha: string | undefined;

    const matchIso = limpio.match(/\b(202\d-\d{2}-\d{2})\b/);
    const matchSlash = limpio.match(/\b(\d{1,2})\/(\d{1,2})\/(202\d)\b/);

    if (matchIso) {
      fechaExtraida = matchIso[1];
      etiquetaFecha = matchIso[1];
    } else if (matchSlash) {
      fechaExtraida = `${matchSlash[3]}-${matchSlash[2].padStart(2, '0')}-${matchSlash[1].padStart(2, '0')}`;
      etiquetaFecha = fechaExtraida;
    } else if (norm.includes('pasado manana')) {
      fechaExtraida = siguienteDiaHabilYYYYMMDD(2);
      etiquetaFecha = `pasado mañana (${fechaExtraida})`;
    } else if (norm.includes('manana') && !/por la manana|de la manana|en la manana/.test(norm)) {
      fechaExtraida = siguienteDiaHabilYYYYMMDD(1);
      etiquetaFecha = `mañana (${fechaExtraida})`;
    } else if (/\bhoy\b/.test(norm)) {
      fechaExtraida = siguienteDiaHabilYYYYMMDD(0);
      etiquetaFecha = `hoy (${fechaExtraida})`;
    } else {
      const diasSemana: Array<{ palabra: string; targetDay: number; label: string }> = [
        { palabra: 'lunes', targetDay: 1, label: 'Lunes' },
        { palabra: 'martes', targetDay: 2, label: 'Martes' },
        { palabra: 'miercoles', targetDay: 3, label: 'Miércoles' },
        { palabra: 'jueves', targetDay: 4, label: 'Jueves' },
        { palabra: 'viernes', targetDay: 5, label: 'Viernes' },
        { palabra: 'sabado', targetDay: 6, label: 'Sábado' }
      ];
      const { dayOfWeek } = getPanamaDateParts(0);
      for (const diaInfo of diasSemana) {
        if (norm.includes(diaInfo.palabra)) {
          let diff = (diaInfo.targetDay - dayOfWeek + 7) % 7;
          if (diff === 0) diff = 7;
          fechaExtraida = siguienteDiaHabilYYYYMMDD(diff);
          etiquetaFecha = `${diaInfo.label} (${fechaExtraida})`;
          break;
        }
      }
    }

    // 6. Extraer HORA DESEADA conservando minutos exactos cuando se indican
    let horaExtraida: string | undefined;
    let etiquetaHora: string | undefined;

    const textoSinCedula = cedulaExtraida ? limpio.replace(cedulaExtraida, '') : limpio;
    const textoSinFecha = fechaExtraida ? textoSinCedula.replace(fechaExtraida, '') : textoSinCedula;

    const regexHora = /(?:a las|para las|hora)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|de la tarde|de la mañana|de la manana)?|\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|hrs|horas)\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/i;
    const matchHora = textoSinFecha.match(regexHora);

    if (matchHora) {
      let hRaw = parseInt(matchHora[1] || matchHora[4] || matchHora[7], 10);
      const minExplicit = matchHora[2] ?? matchHora[5] ?? matchHora[8];
      const mRaw = minExplicit !== undefined ? parseInt(minExplicit, 10) : 0;
      const mer = normalizarNlu(matchHora[3] || matchHora[6] || '');

      if (!isNaN(hRaw) && hRaw >= 1 && hRaw <= 23 && !isNaN(mRaw) && mRaw >= 0 && mRaw <= 59) {
        if (mer.includes('pm') || mer.includes('p.m') || mer.includes('tarde')) {
          if (hRaw < 12) hRaw += 12;
        } else if (mer.includes('am') || mer.includes('a.m') || mer.includes('manana')) {
          if (hRaw === 12) hRaw = 0;
        } else if (hRaw >= 1 && hRaw <= 6) {
          hRaw += 12;
        }

        const mmStr = String(mRaw).padStart(2, '0');
        horaExtraida = `${String(hRaw).padStart(2, '0')}:${mmStr}`;
        const ampmStr = hRaw >= 12 ? 'PM' : 'AM';
        const h12 = hRaw % 12 || 12;
        etiquetaHora = `${h12}:${mmStr} ${ampmStr} (${horaExtraida})`;
      }
    }

    // 7. Detectar preguntas prohibidas de medicamentos / recetas (guardrail estricto)
    const pideRecetaProhibida =
      /\b(recetame|receta medica|que pastilla|que medicamento|que medicina|que dosis|cuantas pastillas|dame antibiotico|que puedo tomar|puedo tomar\s+(?:ibuprofeno|acetaminofen|paracetamol|amoxicilina|azitromicina|aspirina|omeprazol|loratadina|diclofenaco|antibiotico|medicamento|pastilla))\b/.test(
        norm
      );
    if (pideRecetaProhibida) {
      return {
        intencion: 'FUERA_DE_DOMINIO',
        tieneSintomasMedicos: true
      };
    }

    // 8. Detectar síntomas clínicos (sobre texto normalizado sin tildes)
    const palabrasSintomas = [
      'dolor', 'fiebre', 'temperatura', 'cabeza', 'pecho', 'aire', 'respirar', 'ahogo',
      'tos', 'gripe', 'mareo', 'presion', 'palpitacion', 'taquicardia', 'corazon',
      'nino', 'nina', 'bebe', 'lactante', 'pediatr', 'piel', 'mancha', 'picazon',
      'erupcion', 'sarpullido', 'alergia', 'estomago', 'vomito', 'malestar',
      'urgencia', 'desmayo', 'conocimiento', 'convulsion', 'hemorragia', 'sangrado',
      'sintoma', 'fractura', 'esguince', 'vision borrosa', 'ojo rojo'
    ];
    const tieneSintomasMedicos = palabrasSintomas.some(p => norm.includes(p));

    // 9. Detectar especialidad explícita solicitada por el paciente
    let especialidadSolicitadaId: number | undefined;
    let especialidadSolicitadaNombre: string | undefined;
    const catalogoPalabrasEsp: Array<{ regex: RegExp; id: number; nombre: string }> = [
      { regex: /\bcardiolog[iaoa]*\b|\bcardiologo\b/, id: 2, nombre: 'Cardiología' },
      { regex: /\bpediatr[iaoa]*\b|\bpediatra\b/, id: 3, nombre: 'Pediatría' },
      { regex: /\bmedicina general\b|\bmedico general\b|\bconsulta general\b/, id: 1, nombre: 'Medicina General' },
      { regex: /\btraumatolog[iaoa]*\b|\bortoped[iaoa]*\b/, id: 4, nombre: 'Traumatología y Ortopedia' },
      { regex: /\bginecolog[iaoa]*\b|\bobstetr[iaoa]*\b/, id: 5, nombre: 'Ginecología y Obstetricia' },
      { regex: /\bdermatolog[iaoa]*\b|\bdermatologo\b/, id: 6, nombre: 'Dermatología' },
      { regex: /\boftalmolog[iaoa]*\b|\boftalmologo\b/, id: 7, nombre: 'Oftalmología' }
    ];
    for (const esp of catalogoPalabrasEsp) {
      if (esp.regex.test(norm)) {
        especialidadSolicitadaId = esp.id;
        especialidadSolicitadaNombre = esp.nombre;
        break;
      }
    }

    // 10. Detectar consulta de días / horarios disponibles sin hora concreta aún
    const pideDisponibilidad =
      /\b(que dias|cuales dias|cual dia|cuales son los dias|cuales tiene[sn]?|cuales tien|cuales hay|que fechas|cuales fechas|cuando atiende|cuando tiene|dias disponible|dias disponibles|horarios disponibles|que horarios|que horas|disponibilidad|tiene disponible|tienen disponible|hay cupo|hay citas|cuando hay)\b/.test(
        norm
      );

    let intencion: EntidadesExtraidasIA['intencion'] = 'SALUDO_O_MENU';

    if (tieneSintomasMedicos) {
      intencion = 'SINTOMAS_TRIAJE';
    } else if (pideDisponibilidad && !horaExtraida) {
      intencion = 'CONSULTAR_DISPONIBILIDAD';
    } else if (fechaExtraida || horaExtraida || especialidadSolicitadaId || /\b(cita|turno|agendar|reservar)\b/.test(norm)) {
      intencion = 'SOLICITUD_CITA_DIRECTA';
    } else if (cedulaExtraida || nombreExtraido) {
      intencion = 'PROPORCIONAR_DATOS';
    } else if (['si', 'confirmo', 'confirmar', 'ok', 'listo', 'dale'].includes(norm)) {
      intencion = 'CONFIRMAR';
    }

    return {
      intencion,
      nombreExtraido,
      cedulaExtraida,
      fechaExtraida,
      etiquetaFecha,
      horaExtraida,
      etiquetaHora,
      especialidadSolicitadaId,
      especialidadSolicitadaNombre,
      pideDisponibilidad,
      tieneSintomasMedicos
    };
  }

  /**
   * Resuelve médico, especialidad activa y consultorio reales desde Supabase (o memoria en pruebas),
   * derivando con seguridad si una especialidad orientada no tiene médicos activos asignados.
   */
  private static async resolverMedicoYEspecialidad(
    especialidadIdDeseada: number,
    nombreSugeridoOriginal?: string
  ): Promise<MedicoResuelto> {
    try {
      const cat = await AgendamientoService.obtenerCatalogos(false, false);
      if (cat?.data) {
        const esps = cat.data.especialidades || [];
        const medicos = cat.data.medicos || [];
        const rels = cat.data.medicos_especialidades || [];
        const rooms = cat.data.consultorios || [];
        const horarios = cat.data.horarios_medicos || [];

        let espActiva = esps.find((e: any) => Number(e.id) === Number(especialidadIdDeseada));
        let notaDerivacion: string | undefined;

        if (!espActiva && esps.length > 0) {
          espActiva = esps.find((e: any) => Number(e.id) === 1) || esps[0];
          if (nombreSugeridoOriginal && espActiva.nombre !== nombreSugeridoOriginal) {
            notaDerivacion = `Orientación inicial: ${nombreSugeridoOriginal} (sin especialista de turno; derivado a ${espActiva.nombre}).`;
          }
        }

        if (espActiva) {
          const relMatch =
            rels.find((r: any) => Number(r.especialidad_id) === Number(espActiva.id) && r.es_principal && medicos.some((m: any) => m.id === r.medico_id)) ||
            rels.find((r: any) => Number(r.especialidad_id) === Number(espActiva.id) && medicos.some((m: any) => m.id === r.medico_id));

          const medicoObj = relMatch
            ? medicos.find((m: any) => m.id === relMatch.medico_id)
            : medicos[0];

          if (medicoObj) {
            const horDoc = horarios.find((h: any) => h.medico_id === medicoObj.id);
            const roomObj = rooms.find((c: any) => Number(c.id) === Number(horDoc?.consultorio_id)) || rooms[0];
            const hIni = horDoc ? this.formatearHora12(String(horDoc.hora_inicio).slice(0, 5)) : '8:00 AM';
            const hFin = horDoc ? this.formatearHora12(String(horDoc.hora_fin).slice(0, 5)) : '6:00 PM';
            return {
              medicoId: String(medicoObj.id),
              medicoNombre: `Dr(a). ${medicoObj.nombres} ${medicoObj.apellidos}`,
              especialidadIdReal: Number(espActiva.id),
              especialidadNombreReal: String(espActiva.nombre),
              consultorioId: roomObj ? Number(roomObj.id) : 1,
              consultorioNombre: roomObj ? `${roomObj.nombre} (${roomObj.piso})` : 'Consultorio Central',
              horarioResumen: `${hIni} a ${hFin}`,
              notaDerivacion
            };
          }
        }
      }
    } catch {}

    // Respaldo para entorno en memoria / pruebas unitarias
    if (especialidadIdDeseada === 2) {
      return {
        medicoId: 'c0000000-0000-0000-0000-000000000001',
        medicoNombre: 'Dr. Roberto Mendoza Valdivia',
        especialidadIdReal: 2,
        especialidadNombreReal: 'Cardiología',
        consultorioId: 3,
        consultorioNombre: 'Consultorio 201 (Piso 2)',
        horarioResumen: '8:00 AM a 6:00 PM'
      };
    }
    if (especialidadIdDeseada === 3) {
      return {
        medicoId: 'c0000000-0000-0000-0000-000000000002',
        medicoNombre: 'Dra. Carmen Silva Rojas',
        especialidadIdReal: 3,
        especialidadNombreReal: 'Pediatría',
        consultorioId: 2,
        consultorioNombre: 'Consultorio 102 (Piso 1)',
        horarioResumen: '8:00 AM a 7:00 PM'
      };
    }
    return {
      medicoId: 'c0000000-0000-0000-0000-000000000001',
      medicoNombre: 'Dr. Roberto Mendoza Valdivia',
      especialidadIdReal: 1,
      especialidadNombreReal: 'Medicina General',
      consultorioId: 1,
      consultorioNombre: 'Consultorio 101 (Piso 1)',
      horarioResumen: '8:00 AM a 6:00 PM',
      notaDerivacion:
        nombreSugeridoOriginal && nombreSugeridoOriginal !== 'Medicina General'
          ? `Orientación inicial: ${nombreSugeridoOriginal} (derivado a Medicina General).`
          : undefined
    };
  }

  private static formatearHora12(hhmm: string): string {
    const [hStr, mStr] = hhmm.split(':');
    const h = parseInt(hStr, 10);
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${h12}:${mStr} ${ampm}`;
  }

  /**
   * PROCESADOR CENTRAL CONVERSACIONAL (WhatsApp Bot + Triaje IA + Persistencia Supabase)
   */
  public static async procesarMensajeEntrante(params: {
    telefonoRemitente: string;
    nombrePerfil?: string;
    mensajeTexto: string;
  }): Promise<{
    conversacion: ConversacionWhatsAppItem;
    respuestaBot: string;
    citaCreada?: CitaResponse | null;
    enviadoMetaCloud: boolean;
    entidadesDetectadas?: EntidadesExtraidasIA;
  }> {
    const remitente = this.normalizarTelefono(params.telefonoRemitente);
    const texto = params.mensajeTexto.trim();
    const ahora = new Date().toISOString();

    let conv = this.conversaciones.get(remitente);
    if (!conv) {
      conv = (await this.cargarConversacionDesdeDB(remitente)) || undefined;
      if (conv) {
        this.conversaciones.set(remitente, conv);
      }
    }

    if (!conv) {
      conv = {
        id: uuidv4(),
        whatsappFrom: remitente,
        nombrePaciente: params.nombrePerfil && params.nombrePerfil !== 'Mi WhatsApp Personal (+507 6598-2118)' ? params.nombrePerfil : undefined,
        pacienteId: null,
        estadoConversacion: 'ACTIVA',
        ultimaInteraccion: ahora,
        mensajes: []
      };
      this.conversaciones.set(remitente, conv);
    }

    const msgUsuario: MensajeChatbotItem = {
      id: uuidv4(),
      conversacionId: conv.id,
      remitente: 'USUARIO',
      tipoMensaje: 'TEXTO',
      contenido: texto,
      creadoEn: ahora
    };
    const nuevosMensajesParaDB: MensajeChatbotItem[] = [msgUsuario];
    conv.mensajes.push(msgUsuario);
    conv.ultimaInteraccion = ahora;

    const analisis = this.analizarMensajeConIA(texto);
    msgUsuario.intencionDetectada = analisis.intencion;

    if (conv.estadoConversacion === 'FINALIZADA' && analisis.intencion !== 'REINICIAR') {
      conv.estadoConversacion = 'ACTIVA';
      conv.especialidadSugeridaId = undefined;
      conv.especialidadSugeridaNombre = undefined;
      conv.medicoSugeridoId = undefined;
      conv.medicoSugeridoNombre = undefined;
      conv.fechaDeseada = undefined;
      conv.horaDeseada = undefined;
      conv.nivelTriaje = undefined;
      conv.resumenTriaje = undefined;
      conv.citaCreadaCodigo = undefined;
      conv.citaCreadaId = undefined;
      (conv as any)._horasAlternativas = [];
    }

    if (analisis.nombreExtraido) conv.nombrePaciente = analisis.nombreExtraido;
    if (analisis.cedulaExtraida) conv.cedulaPaciente = analisis.cedulaExtraida;
    if (analisis.fechaExtraida) conv.fechaDeseada = analisis.fechaExtraida;
    if (analisis.horaExtraida) conv.horaDeseada = analisis.horaExtraida;
    if (analisis.especialidadSolicitadaId) {
      conv.especialidadSugeridaId = analisis.especialidadSolicitadaId;
      conv.especialidadSugeridaNombre = analisis.especialidadSolicitadaNombre;
    }

    // Si el paciente indicó cédula real y estamos con Supabase, vincularlo a su registro si ya existe
    if (conv.cedulaPaciente && this.isDbEnabled()) {
      try {
        const pacLookup = await pool.query(
          'SELECT id, nombres, apellidos FROM public.pacientes WHERE UPPER(documento_numero) = $1 LIMIT 1',
          [conv.cedulaPaciente.toUpperCase()]
        );
        if (pacLookup.rows.length > 0) {
          conv.pacienteId = String(pacLookup.rows[0].id);
          if (!conv.nombrePaciente) {
            conv.nombrePaciente = `${pacLookup.rows[0].nombres} ${pacLookup.rows[0].apellidos}`.trim();
          }
        }
      } catch {}
    }

    // Guardrail médico: prohibido recetar medicamentos
    if (analisis.intencion === 'FUERA_DE_DOMINIO') {
      const respGuardrail =
        `⚠️ *Aviso de Seguridad Clínica — MedPulse IA*\n\n` +
        `Como asistente médico automatizado, *no estoy autorizado para recetar medicamentos ni indicar dosis farmacológicas* por WhatsApp.\n\n` +
        `Puedo evaluarte mediante *Triaje Clínico* y agendarte una consulta con nuestros médicos especialistas. Elige una opción:\n` +
        `*1️⃣* Evaluar mis síntomas (Triaje IA)\n` +
        `*2️⃣* Agendar cita indicando fecha y hora\n` +
        `*3️⃣* Consultar horarios disponibles hoy y mañana`;
      const msgBot = this.agregarMensajeBot(conv, respGuardrail, 'GUARDRAIL_SEGURIDAD');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return { conversacion: conv, respuestaBot: respGuardrail, citaCreada: null, enviadoMetaCloud: false, entidadesDetectadas: analisis };
    }

    // Reinicio o menú principal
    if (analisis.intencion === 'REINICIAR') {
      conv.estadoConversacion = 'ACTIVA';
      conv.nivelTriaje = undefined;
      conv.resumenTriaje = undefined;
      conv.fechaDeseada = undefined;
      conv.horaDeseada = undefined;
      conv.citaCreadaCodigo = undefined;
      (conv as any)._horasAlternativas = [];

      const respMenu = this.construirMenuPrincipal();
      const msgBot = this.agregarMensajeBot(conv, respMenu, 'MENU_PRINCIPAL');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return { conversacion: conv, respuestaBot: respMenu, citaCreada: null, enviadoMetaCloud: false, entidadesDetectadas: analisis };
    }

    // Manejo de opciones numéricas rápidas (1..4)
    if (analisis.intencion === 'OPCION_NUMERICA') {
      const op = analisis.opcionElegida!;

      const ctxAlternativas: string[] = (conv as any)._horasAlternativas || [];
      if (ctxAlternativas.length >= op && conv.estadoConversacion === 'ESPERANDO_CONFIRMACION') {
        conv.horaDeseada = ctxAlternativas[op - 1];
        (conv as any)._horasAlternativas = [];
        return await this.intentarCerrarOCompletarCita(conv, remitente, analisis, undefined, nuevosMensajesParaDB);
      }

      if (op === 1) {
        conv.estadoConversacion = 'EN_TRIAJE';
        const resp =
          `🩺 *Opción 1: Evaluación de Triaje Clínico IA*\n\n` +
          `Cuéntame brevemente qué síntomas sientes:\n\n` +
          `• Escribe tus síntomas (ej. _"Tengo fiebre de 39 y dolor de cabeza desde hace 2 días"_)\n` +
          `• O dime directamente junto con cuándo quieres tu cita (ej. _"Soy Juan Pérez, cédula 8-1234-56789, tengo palpitaciones y quiero cita mañana a las 10 am"_)`;
        const msgBot = this.agregarMensajeBot(conv, resp, 'INICIAR_TRIAJE');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return { conversacion: conv, respuestaBot: resp, citaCreada: null, enviadoMetaCloud: false, entidadesDetectadas: analisis };
      }

      if (op === 2) {
        conv.estadoConversacion = 'ESPERANDO_CEDULA_FECHA';
        if (!conv.especialidadSugeridaId) {
          conv.especialidadSugeridaId = 1;
          conv.especialidadSugeridaNombre = 'Medicina General';
        }
        const resp =
          `📅 *Opción 2: Agendamiento Inteligente por Fecha y Hora*\n\n` +
          `Puedes escribirme en un solo mensaje tu *Nombre*, *Cédula*, *Fecha* (_"hoy"_, _"mañana"_ o fecha) y *Hora deseada*.\n\n` +
          `👉 *Ejemplos que entiendo automáticamente:*\n` +
          `• _"Quiero una cita para mañana a las 5, soy Carlos Ruiz, cédula 8-1234-56789"_\n` +
          `• _"Cita para hoy a las 9 am con cédula 8-888-9999"_\n` +
          `_(Si la hora que pides está llena o fuera de turno, te avisaré al instante y te daré las horas libres para que elijas otra)_`;
        const msgBot = this.agregarMensajeBot(conv, resp, 'INICIAR_AGENDA_DIRECTA');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return { conversacion: conv, respuestaBot: resp, citaCreada: null, enviadoMetaCloud: false, entidadesDetectadas: analisis };
      }

      if (op === 3) {
        const fManana = siguienteDiaHabilYYYYMMDD(1);
        const cat = await AgendamientoService.obtenerCatalogos(false, false).catch(() => null);
        const medicosLista = cat?.data?.medicos?.length
          ? cat.data.medicos.slice(0, 4)
          : [
              { id: 'c0000000-0000-0000-0000-000000000001', nombres: 'Roberto', apellidos: 'Mendoza Valdivia' },
              { id: 'c0000000-0000-0000-0000-000000000002', nombres: 'Carmen', apellidos: 'Silva Rojas' }
            ];

        const bloquesDisponibilidad: string[] = [];
        for (const doc of medicosLista) {
          const slots = await AgendamientoService.obtenerDisponibilidad(String(doc.id), fManana);
          const muestra = slots.length > 0
            ? slots.slice(0, 4).map(s => `${this.formatearHora12(s.horaInicio)} (${s.duracionMin}m)`).join(', ')
            : 'Sin turnos libres ese día';
          bloquesDisponibilidad.push(`👨‍⚕️ *Dr(a). ${doc.nombres} ${doc.apellidos}:*\nTurnos libres: ${muestra}`);
        }

        const resp =
          `🕒 *Horarios Disponibles Próximos (${fManana}):*\n\n` +
          `${bloquesDisponibilidad.join('\n\n')}\n\n` +
          `Para reservar cualquiera, escríbeme por ejemplo:\n` +
          `*"Quiero cita mañana a las 9 am, soy Ana Gómez, cédula 8-1234-56789"*`;
        const msgBot = this.agregarMensajeBot(conv, resp, 'CONSULTA_DISPONIBILIDAD');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return { conversacion: conv, respuestaBot: resp, citaCreada: null, enviadoMetaCloud: false, entidadesDetectadas: analisis };
      }

      if (op === 4) {
        const resp =
          `🚨 *Protocolo de Urgencias Médicas — MedPulse*\n\n` +
          `Si presentas *dolor fuerte en el pecho, falta de aire severa, pérdida de conocimiento o sangrado abundante*, NO esperes turno por WhatsApp.\n` +
          `Acude inmediatamente a Urgencias Hospitalarias o llama al *911*.`;
        const msgBot = this.agregarMensajeBot(conv, resp, 'INFO_URGENCIAS');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return { conversacion: conv, respuestaBot: resp, citaCreada: null, enviadoMetaCloud: false, entidadesDetectadas: analisis };
      }
    }

    // Si el mensaje tiene síntomas médicos -> ejecutar Triaje IA
    if (analisis.tieneSintomasMedicos) {
      const triaje = await TriajeService.evaluarPaciente({
        sintomas: [texto],
        motivoPrincipal: texto
      });

      const infoMedico = await this.resolverMedicoYEspecialidad(
        triaje.especialidadSugeridaId,
        triaje.especialidadNombre
      );
      conv.nivelTriaje = triaje.nivelTriaje;
      conv.resumenTriaje = texto;
      conv.especialidadSugeridaId = infoMedico.especialidadIdReal;
      conv.especialidadSugeridaNombre = infoMedico.especialidadNombreReal;
      conv.medicoSugeridoId = infoMedico.medicoId;
      conv.medicoSugeridoNombre = infoMedico.medicoNombre;

      if (triaje.nivelTriaje === 'URGENTE') {
        conv.estadoConversacion = 'DERIVADA_RECEPCION';
        const respUrgente =
          `🚨 *ALERTA MÉDICA MEDPULSE — PRIORIDAD URGENTE (ROJA)*\n\n` +
          `He analizado tus síntomas (_"${texto}"_) y detecto signos de alarma crítica.\n` +
          `⚠️ *Qué debes hacer:* Acude de inmediato al cuarto de urgencias hospitalarias más cercano o llama al *911*.\n` +
          `🚫 *Por seguridad médica:* No debo agendar una cita ambulatoria normal para estos síntomas, ya que requieres valoración presencial inmediata.`;
        const msgBot = this.agregarMensajeBot(conv, respUrgente, 'ALERTA_URGENTE');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return await this.finalizarConEnvioMeta(conv, remitente, respUrgente, null, analisis);
      }

      if (conv.fechaDeseada || conv.horaDeseada || conv.cedulaPaciente) {
        return await this.intentarCerrarOCompletarCita(
          conv,
          remitente,
          analisis,
          triaje.recomendaciones[0],
          nuevosMensajesParaDB
        );
      }

      conv.estadoConversacion = 'ESPERANDO_CEDULA_FECHA';
      const datosCapturados = [
        conv.nombrePaciente ? `• *Paciente:* ${conv.nombrePaciente}` : null,
        conv.cedulaPaciente ? `• *Cédula:* ${conv.cedulaPaciente}` : null
      ].filter(Boolean).join('\n');

      const respTriaje =
        `🩺 *Resultado de Triaje Clínico IA — MedPulse*\n\n` +
        `• *Nivel de Urgencia:* ${triaje.nivelTriaje} (${triaje.prioridadAtencion})\n` +
        `• *Especialidad Asignada:* ${infoMedico.especialidadNombreReal}\n` +
        (infoMedico.notaDerivacion ? `• *Nota Clínica:* ${infoMedico.notaDerivacion}\n` : '') +
        `• *Médico Asignado:* ${infoMedico.medicoNombre}\n` +
        `• *Recomendación:* ${triaje.recomendaciones[0]}\n` +
        (datosCapturados ? `${datosCapturados}\n` : '') +
        `\n📅 *¿Para cuándo deseas tu cita?*\n` +
        `Respóndeme con tu *Nombre*, *Cédula*, *Fecha y Hora* (ej. *"Soy Juan Pérez, cédula 8-1234-56789, quiero cita para mañana a las 9 am"* o *"hoy a las 5 pm"*).`;

      const msgBot = this.agregarMensajeBot(conv, respTriaje, 'RESULTADO_TRIAJE');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respTriaje, null, analisis);
    }

    // Consulta de días y horarios disponibles reales (sin agendar todavía hasta elegir día/hora)
    if (analisis.intencion === 'CONSULTAR_DISPONIBILIDAD') {
      const nombresDias = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
      if (conv.especialidadSugeridaId) {
        const infoMedico = await this.resolverMedicoYEspecialidad(
          conv.especialidadSugeridaId,
          conv.especialidadSugeridaNombre
        );
        conv.especialidadSugeridaId = infoMedico.especialidadIdReal;
        conv.especialidadSugeridaNombre = infoMedico.especialidadNombreReal;
        conv.medicoSugeridoId = infoMedico.medicoId;
        conv.medicoSugeridoNombre = infoMedico.medicoNombre;
        conv.estadoConversacion = 'ESPERANDO_CEDULA_FECHA';

        const cat = await AgendamientoService.obtenerCatalogos(false, false).catch(() => null);
        const horariosDoc = (cat?.data?.horarios_medicos || []).filter(
          (h: any) => String(h.medico_id) === infoMedico.medicoId && h.esta_activo !== false
        );
        const diasUnicos = Array.from(
          new Set<number>(horariosDoc.map((h: any) => Number(h.dia_semana)))
        ).sort((a, b) => a - b);
        const resumenDias =
          diasUnicos.length > 0
            ? diasUnicos.map(d => `${nombresDias[d] || 'Día'} (${infoMedico.horarioResumen})`).join(', ')
            : `Lunes a Sábado (${infoMedico.horarioResumen})`;

        const proximosDias: string[] = [];
        let checked = 0;
        for (let offset = 0; offset <= 10 && checked < 5; offset++) {
          const { yyyyMmDd, dayOfWeek } = getPanamaDateParts(offset);
          if (dayOfWeek === 0) continue;
          const slots = await AgendamientoService.obtenerDisponibilidad(infoMedico.medicoId, yyyyMmDd);
          if (slots.length > 0) {
            const primeras = slots.slice(0, 3).map(s => this.formatearHora12(s.horaInicio)).join(', ');
            proximosDias.push(
              `• *${nombresDias[dayOfWeek]} ${yyyyMmDd}:* ${slots.length} turnos (ej. ${primeras})`
            );
            checked++;
          }
        }

        const respDisp =
          `📅 *Disponibilidad en ${infoMedico.especialidadNombreReal}*\n\n` +
          (infoMedico.notaDerivacion ? `ℹ️ ${infoMedico.notaDerivacion}\n` : '') +
          `👨‍⚕️ *Especialista:* ${infoMedico.medicoNombre}\n` +
          `📍 *Consultorio:* ${infoMedico.consultorioNombre}\n` +
          `🕒 *Días de atención configurados:* ${resumenDias}\n\n` +
          `✅ *Próximos días con cupos libres:*\n` +
          `${proximosDias.length > 0 ? proximosDias.join('\n') : '• No se encontraron cupos próximos disponibles.'}\n\n` +
          `Para reservar en *${infoMedico.especialidadNombreReal}*, indícame el día, hora y tus datos (ej. *"Para mañana a las 10 am, soy Angel Broce, cédula 8-1020-1119"*).`;

        const msgBot = this.agregarMensajeBot(conv, respDisp, 'CONSULTA_DISPONIBILIDAD_ESPECIALIDAD');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return await this.finalizarConEnvioMeta(conv, remitente, respDisp, null, analisis);
      }

      const fManana = siguienteDiaHabilYYYYMMDD(1);
      const cat = await AgendamientoService.obtenerCatalogos(false, false).catch(() => null);
      const medicosLista = cat?.data?.medicos?.length
        ? cat.data.medicos.slice(0, 4)
        : [
            { id: 'c0000000-0000-0000-0000-000000000001', nombres: 'Roberto', apellidos: 'Mendoza Valdivia' },
            { id: 'c0000000-0000-0000-0000-000000000002', nombres: 'Carmen', apellidos: 'Silva Rojas' }
          ];
      const bloquesDisponibilidad: string[] = [];
      for (const doc of medicosLista) {
        const slots = await AgendamientoService.obtenerDisponibilidad(String(doc.id), fManana);
        const muestra = slots.length > 0
          ? slots.slice(0, 4).map(s => `${this.formatearHora12(s.horaInicio)} (${s.duracionMin}m)`).join(', ')
          : 'Sin turnos libres ese día';
        bloquesDisponibilidad.push(`👨‍⚕️ *Dr(a). ${doc.nombres} ${doc.apellidos}:*\nTurnos libres: ${muestra}`);
      }
      const respGeneral =
        `🕒 *Horarios Disponibles Próximos (${fManana}):*\n\n` +
        `${bloquesDisponibilidad.join('\n\n')}\n\n` +
        `Dime qué especialidad (ej. *Cardiología*, *Pediatría* o *Medicina General*), día, hora y tu cédula para agendarte.`;
      const msgBot = this.agregarMensajeBot(conv, respGeneral, 'CONSULTA_DISPONIBILIDAD');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respGeneral, null, analisis);
    }

    // Solicitud directa de cita o confirmación de datos
    if (
      analisis.intencion === 'SOLICITUD_CITA_DIRECTA' ||
      analisis.intencion === 'PROPORCIONAR_DATOS' ||
      analisis.intencion === 'CONFIRMAR' ||
      conv.estadoConversacion === 'ESPERANDO_CEDULA_FECHA' ||
      conv.estadoConversacion === 'ESPERANDO_CONFIRMACION'
    ) {
      if (
        analisis.intencion === 'SOLICITUD_CITA_DIRECTA' &&
        analisis.especialidadSolicitadaId &&
        !conv.fechaDeseada &&
        !conv.horaDeseada
      ) {
        const infoMedico = await this.resolverMedicoYEspecialidad(
          analisis.especialidadSolicitadaId,
          analisis.especialidadSolicitadaNombre
        );
        conv.especialidadSugeridaId = infoMedico.especialidadIdReal;
        conv.especialidadSugeridaNombre = infoMedico.especialidadNombreReal;
        conv.medicoSugeridoId = infoMedico.medicoId;
        conv.medicoSugeridoNombre = infoMedico.medicoNombre;
        conv.estadoConversacion = 'ESPERANDO_CEDULA_FECHA';

        const respEsp =
          `🩺 *${infoMedico.especialidadNombreReal} — ${infoMedico.medicoNombre}*\n\n` +
          (infoMedico.notaDerivacion ? `ℹ️ ${infoMedico.notaDerivacion}\n` : '') +
          `📍 *Consultorio:* ${infoMedico.consultorioNombre}\n` +
          `🕒 *Horario:* ${infoMedico.horarioResumen}\n\n` +
          `Indícame para qué *fecha y hora* deseas la cita junto con tu *Nombre y Cédula Panameña* (o pregunta _"¿qué días tiene disponibles?"_).`;
        const msgBot = this.agregarMensajeBot(conv, respEsp, 'SOLICITAR_FECHA_ESPECIALIDAD');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return await this.finalizarConEnvioMeta(conv, remitente, respEsp, null, analisis);
      }
      return await this.intentarCerrarOCompletarCita(conv, remitente, analisis, undefined, nuevosMensajesParaDB);
    }

    // Saludo inicial: menú interactivo WhatsApp
    const respBienvenida = this.construirMenuPrincipal(conv.nombrePaciente);
    const msgBot = this.agregarMensajeBot(conv, respBienvenida, 'MENU_BIENVENIDA');
    nuevosMensajesParaDB.push(msgBot);
    await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
    return await this.finalizarConEnvioMeta(conv, remitente, respBienvenida, null, analisis);
  }

  private static async intentarCerrarOCompletarCita(
    conv: ConversacionWhatsAppItem,
    remitente: string,
    analisis: EntidadesExtraidasIA,
    notaTriajePrevia?: string,
    nuevosMensajesParaDB: MensajeChatbotItem[] = []
  ): Promise<{
    conversacion: ConversacionWhatsAppItem;
    respuestaBot: string;
    citaCreada?: CitaResponse | null;
    enviadoMetaCloud: boolean;
    entidadesDetectadas?: EntidadesExtraidasIA;
  }> {
    const infoMedico = await this.resolverMedicoYEspecialidad(
      conv.especialidadSugeridaId || 1,
      conv.especialidadSugeridaNombre
    );
    conv.especialidadSugeridaId = infoMedico.especialidadIdReal;
    conv.especialidadSugeridaNombre = infoMedico.especialidadNombreReal;
    conv.medicoSugeridoId = infoMedico.medicoId;
    conv.medicoSugeridoNombre = infoMedico.medicoNombre;

    if (!conv.fechaDeseada) {
      conv.fechaDeseada = siguienteDiaHabilYYYYMMDD(0);
    }
    const fechaTarget = conv.fechaDeseada;

    if (conv.horaDeseada) {
      const verificacion = await AgendamientoService.verificarSlotEspecifico(
        infoMedico.medicoId,
        fechaTarget,
        conv.horaDeseada
      );

      if (!verificacion.disponible) {
        conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
        const alternativas = verificacion.alternativasDisponibles.slice(0, 4);
        (conv as any)._horasAlternativas = alternativas.map(a => a.horaInicio);

        const horaPedida12 = this.formatearHora12(conv.horaDeseada);
        const razonTexto =
          verificacion.motivoRechazo === 'HORA_OCUPADA'
            ? `❌ *La hora ${horaPedida12} del día ${fechaTarget} ya está LLENA / OCUPADA* (Reservada en agenda: ${verificacion.citaExistenteCodigo}).`
            : `⏳ *La hora ${horaPedida12} del día ${fechaTarget} está fuera del turno disponible del especialista* (Horario configurado: ${infoMedico.horarioResumen}).`;

        const listaOpciones = alternativas.length > 0
          ? alternativas
              .map((alt, idx) => `*${idx + 1}️⃣* ${this.formatearHora12(alt.horaInicio)} (${alt.duracionMin} min)`)
              .join('\n')
          : 'No quedan turnos para esa fecha. Por favor indícame otro día (ej. *"mañana a las 9 am"*).';

        conv.horaDeseada = undefined;

        const respOcupado =
          `${razonTexto}\n\n` +
          `👨‍⚕️ *Médico:* ${infoMedico.medicoNombre} (${infoMedico.especialidadNombreReal})\n` +
          `📅 *Fecha seleccionada:* ${fechaTarget}\n\n` +
          `Por favor *prueba otra hora* respondiendo con el número de opción o escribiendo la hora:\n` +
          `${listaOpciones}`;

        const msgBot = this.agregarMensajeBot(conv, respOcupado, 'HORA_OCUPADA_ALTERNATIVAS');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return await this.finalizarConEnvioMeta(conv, remitente, respOcupado, null, analisis);
      }
    }

    if (!conv.cedulaPaciente) {
      conv.estadoConversacion = 'ESPERANDO_CEDULA_FECHA';
      const horaConfirmadaTxt = conv.horaDeseada
        ? `a las *${this.formatearHora12(conv.horaDeseada)}*`
        : `(primer turno disponible del día)`;

      const respPedirCedula =
        `👍 ¡Perfecto${conv.nombrePaciente ? `, *${conv.nombrePaciente}*` : ''}! Tengo disponible la fecha *${fechaTarget}* ${horaConfirmadaTxt} con *${infoMedico.medicoNombre}* (${infoMedico.especialidadNombreReal}).\n\n` +
        (notaTriajePrevia ? `🩺 *Triaje:* ${notaTriajePrevia}\n\n` : '') +
        `🪪 *Último paso para guardar tu cita:*\n` +
        `Por favor escríbeme tu *Nombre completo* y tu *Cédula Panameña* (ejemplo: *"Soy Juan Pérez, cédula 8-1234-56789"*).`;

      const msgBot = this.agregarMensajeBot(conv, respPedirCedula, 'SOLICITAR_CEDULA_PACIENTE');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respPedirCedula, null, analisis);
    }

    try {
      let citaCreada: CitaResponse;
      let horarioFinalTexto = '';
      const pacIdReserva = conv.pacienteId || uuidv4();

      if (conv.horaDeseada) {
        citaCreada = await AgendamientoService.reservarCita({
          pacienteId: pacIdReserva,
          pacienteNombre: conv.nombrePaciente || 'Paciente WhatsApp',
          pacienteDocumento: conv.cedulaPaciente,
          pacienteTelefono: remitente,
          medicoId: infoMedico.medicoId,
          especialidadId: infoMedico.especialidadIdReal,
          consultorioId: infoMedico.consultorioId,
          fecha: fechaTarget,
          horaInicio: conv.horaDeseada,
          motivoConsulta: `[WhatsApp ${remitente} · Paciente: ${conv.nombrePaciente || 'Titular'} · Cédula: ${conv.cedulaPaciente}] ${conv.resumenTriaje || 'Cita agendada por WhatsApp IA'}`,
          canalOrigen: 'CHATBOT_WHATSAPP',
          reservadoPor: 'PACIENTE',
          sincronizarGoogleCalendar: true
        });
        horarioFinalTexto = `${this.formatearHora12(conv.horaDeseada)} (${conv.horaDeseada})`;
      } else {
        const auto = await AgendamientoService.asignarCitaAutomatica({
          pacienteId: pacIdReserva,
          pacienteNombre: conv.nombrePaciente || 'Paciente WhatsApp',
          pacienteDocumento: conv.cedulaPaciente,
          pacienteTelefono: remitente,
          medicoId: infoMedico.medicoId,
          especialidadId: infoMedico.especialidadIdReal,
          fecha: fechaTarget,
          motivoConsulta: `[WhatsApp ${remitente} · Paciente: ${conv.nombrePaciente || 'Titular'} · Cédula: ${conv.cedulaPaciente}] ${conv.resumenTriaje || 'Cita agendada por WhatsApp IA'}`,
          canalOrigen: 'CHATBOT_WHATSAPP',
          reservadoPor: 'PACIENTE'
        });
        citaCreada = auto.cita;
        horarioFinalTexto = auto.horaAsignada;
      }

      conv.pacienteId = citaCreada.pacienteId;
      conv.citaCreadaCodigo = citaCreada.codigoCita;
      conv.citaCreadaId = citaCreada.id;
      conv.estadoConversacion = 'FINALIZADA';

      const nombreMostrar = conv.nombrePaciente || 'Paciente Verificado';
      const calendarLink = GoogleCalendarService.construirEnlaceGoogleCalendar({
        summary: `Cita MedPulse — ${infoMedico.especialidadNombreReal} (${infoMedico.medicoNombre})`,
        description: `Código: ${citaCreada.codigoCita} | Paciente: ${nombreMostrar} (${conv.cedulaPaciente}) | Estado: PENDIENTE DE CONFIRMACIÓN`,
        startDateTime: citaCreada.fechaHoraInicio,
        endDateTime: citaCreada.fechaHoraFin,
        location: `MedPulse Clínica Inteligente — ${infoMedico.consultorioNombre}`
      });
      const respExito =
        `✅ *¡SOLICITUD DE CITA REGISTRADA EN MEDPULSE!*\n\n` +
        `📋 *Código de Reserva:* ${citaCreada.codigoCita}\n` +
        `⏳ *Estado Actual:* *PENDIENTE DE CONFIRMACIÓN* (Por Administración / Secretaría)\n` +
        `👤 *Paciente:* ${nombreMostrar}\n` +
        `🪪 *Cédula:* ${conv.cedulaPaciente}\n` +
        `🩺 *Especialidad:* ${infoMedico.especialidadNombreReal}\n` +
        `👨‍⚕️ *Médico:* ${infoMedico.medicoNombre}\n` +
        `📅 *Fecha:* ${fechaTarget}\n` +
        `⏰ *Hora Separada:* ${horarioFinalTexto}\n` +
        `📍 *Consultorio:* ${infoMedico.consultorioNombre}\n\n` +
        `🗓️ *Agregar a Google Calendar:*\n${calendarLink}\n\n` +
        `✨ _Tu turno ha quedado separado en estado *PENDIENTE* para que Administración o Secretaría lo confirme en la plataforma web._\n\n` +
        `Escribe *0* o *"menú"* si deseas hacer otra consulta.`;

      conv.horaDeseada = undefined;
      const msgBot = this.agregarMensajeBot(conv, respExito, 'CITA_GUARDADA');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respExito, citaCreada, analisis);
    } catch {
      const slotsRestantes = await AgendamientoService.obtenerDisponibilidad(infoMedico.medicoId, fechaTarget);
      const sugerencias = slotsRestantes.slice(0, 4);
      (conv as any)._horasAlternativas = sugerencias.map(s => s.horaInicio);
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      conv.horaDeseada = undefined;

      const respColision =
        `❌ *Esa hora ya está llena en la agenda del especialista.*\n` +
        `Por favor elige otra hora disponible para el día *${fechaTarget}* respondiendo con el número:\n` +
        sugerencias.map((s, i) => `*${i + 1}️⃣* ${this.formatearHora12(s.horaInicio)} (${s.duracionMin} min)`).join('\n');

      const msgBot = this.agregarMensajeBot(conv, respColision, 'CONFLICTO_HORA_LLENA');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respColision, null, analisis);
    }
  }

  private static construirMenuPrincipal(nombre?: string): string {
    return (
      `👋 ¡Hola${nombre ? ` *${nombre}*` : ''}! Bienvenido a *${this.configEmpresa.nombreEmpresa}* (${this.configEmpresa.numeroWhatsAppEmpresa}).\n\n` +
      `Soy tu asistente clínico con IA. Puedes *elegir una respuesta rápida* enviando el número o escribirme directamente:\n\n` +
      `*1️⃣* Evaluar mis síntomas (Triaje Clínico IA)\n` +
      `*2️⃣* Agendar cita médica (Detecto Nombre, Cédula, Fecha y Hora)\n` +
      `*3️⃣* Ver horarios disponibles para hoy y mañana\n` +
      `*4️⃣* Información de Urgencias Médicas\n\n` +
      `💡 *Tip rápido:* También puedes escribirme directo, por ejemplo:\n` +
      `_"Soy Juan Pérez, cédula 8-1234-56789, quiero una cita para mañana a las 5"_`
    );
  }

  private static async finalizarConEnvioMeta(
    conv: ConversacionWhatsAppItem,
    remitente: string,
    respuestaBot: string,
    citaCreada: CitaResponse | null,
    entidadesDetectadas: EntidadesExtraidasIA
  ) {
    let enviadoMetaCloud = false;
    if (this.accessToken && this.configEmpresa.phoneNumberId) {
      const envio = await this.enviarMensajeMetaCloudAPI(remitente, respuestaBot);
      enviadoMetaCloud = envio.ok;
    }
    return {
      conversacion: conv,
      respuestaBot,
      citaCreada,
      enviadoMetaCloud,
      entidadesDetectadas
    };
  }

  private static agregarMensajeBot(conv: ConversacionWhatsAppItem, contenido: string, intencion: string): MensajeChatbotItem {
    const msg: MensajeChatbotItem = {
      id: uuidv4(),
      conversacionId: conv.id,
      remitente: 'BOT',
      tipoMensaje: 'TEXTO',
      contenido,
      intencionDetectada: intencion,
      creadoEn: new Date().toISOString()
    };
    conv.mensajes.push(msg);
    conv.ultimaInteraccion = new Date().toISOString();
    return msg;
  }

  public static async enviarMensajeMetaCloudAPI(destinatario: string, texto: string): Promise<{ ok: boolean; detalle?: any }> {
    try {
      const numeroLimpio = destinatario.replace(/[^0-9]/g, '');
      const url = `https://graph.facebook.com/v21.0/${this.configEmpresa.phoneNumberId}/messages`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: numeroLimpio,
          type: 'text',
          text: { preview_url: false, body: texto }
        })
      });
      const data = await resp.json().catch(() => ({}));
      return { ok: resp.ok, detalle: data };
    } catch (err: any) {
      return { ok: false, detalle: err.message };
    }
  }
}
