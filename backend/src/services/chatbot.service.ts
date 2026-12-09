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
    | 'CONSULTAR_MEDICOS'
    | 'CONSULTAR_DISPONIBILIDAD'
    | 'CAMBIAR_DATO'
    | 'SOLICITUD_CITA_DIRECTA'
    | 'PROPORCIONAR_DATOS'
    | 'CONFIRMAR'
    | 'RECHAZAR'
    | 'CORTESIA'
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
  medicoSolicitadoNombre?: string;
  quiereCambiar?: 'HORA' | 'FECHA' | 'ESPECIALIDAD' | 'GENERAL';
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
      if (typeof ctx._pendienteConfirmacionFinal === 'boolean') {
        (conv as any)._pendienteConfirmacionFinal = ctx._pendienteConfirmacionFinal;
      }
      if (ctx._esperandoDato) {
        (conv as any)._esperandoDato = ctx._esperandoDato;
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
        _horasAlternativas: Array.isArray((conv as any)._horasAlternativas) ? (conv as any)._horasAlternativas : [],
        _pendienteConfirmacionFinal: Boolean((conv as any)._pendienteConfirmacionFinal),
        _esperandoDato: (conv as any)._esperandoDato || null
      });

      const estadosValidosDb = ['ACTIVA', 'EN_TRIAJE', 'ESPERANDO_CONFIRMACION', 'DERIVADA_RECEPCION', 'FINALIZADA'];
      const estadoDb = estadosValidosDb.includes(conv.estadoConversacion)
        ? conv.estadoConversacion
        : 'ESPERANDO_CONFIRMACION';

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
          estadoDb,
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

    // 1. Detectar si eligió una opción numérica rápida (1..6)
    if (/^[1-6]$/.test(limpio)) {
      return {
        intencion: 'OPCION_NUMERICA',
        opcionElegida: parseInt(limpio, 10),
        tieneSintomasMedicos: false
      };
    }

    // 2. Detectar comando de reinicio
    if (['reiniciar', 'menu', 'inicio', 'empezar', '0', 'cancelar', 'salir'].includes(norm)) {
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
    if (!nombreExtraido && cedulaExtraida) {
      const antesCedula = limpio
        .split(cedulaExtraida)[0]
        .replace(/\b(c[eé]dula|doc(?:umento)?|pasaporte|mi|es|con|y|,|:|-)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const palabrasNom = antesCedula.split(/\s+/).filter(Boolean);
      if (
        palabrasNom.length >= 2 &&
        palabrasNom.length <= 4 &&
        palabrasNom.every(w => /^[a-záéíóúñüA-ZÁÉÍÓÚÑÜ]{2,}$/.test(w)) &&
        !/\b(quiero|cita|para|manana|hoy|cardiologia|pediatria|medicina|hola)\b/i.test(normalizarNlu(antesCedula))
      ) {
        nombreExtraido = palabrasNom.map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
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

    // 9. Detectar especialidad o médico explícito solicitado por el paciente
    let especialidadSolicitadaId: number | undefined;
    let especialidadSolicitadaNombre: string | undefined;
    let medicoSolicitadoNombre: string | undefined;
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

    if (/\b(mendoza|roberto)\b/.test(norm)) {
      medicoSolicitadoNombre = 'Mendoza';
      if (!especialidadSolicitadaId) {
        especialidadSolicitadaId = 2;
        especialidadSolicitadaNombre = 'Cardiología';
      }
    } else if (/\b(silva|carmen)\b/.test(norm)) {
      medicoSolicitadoNombre = 'Silva';
      if (!especialidadSolicitadaId) {
        especialidadSolicitadaId = 3;
        especialidadSolicitadaNombre = 'Pediatría';
      }
    }

    // 10. Detectar consulta de médicos, especialidades, tarifas o disponibilidad
    const pideMedicos =
      /\b(que medicos|cuales medicos|que doctores|cuales doctores|quien atiende|quienes atienden|lista de medicos|que especialidades|cuales especialidades|que servicios|cuanto cuesta|precio|tarifa|quienes son los doctores|doctores disponibles)\b/.test(
        norm
      );
    const pideDisponibilidad =
      /\b(que dias|cuales dias|cual dia|cuales son los dias|cuales tiene[sn]?|cuales tien|cuales hay|que fechas|cuales fechas|cuando atiende|cuando tiene|dias disponible|dias disponibles|horarios disponibles|que horarios|que horas|disponibilidad|tiene disponible|tienen disponible|hay cupo|hay citas|cuando hay)\b/.test(
        norm
      );

    // 11. Detectar cambio de dato, confirmación o rechazo conversacional
    const normSinPuntuacion = norm.replace(/[¡!¿?.,]/g, '').trim();
    const pideCambio = /\b(cambiar|otra hora|otro dia|otra fecha|otra especialidad|otro medico|mejor a las|mejor el|mejor para)\b/.test(norm);
    let quiereCambiar: EntidadesExtraidasIA['quiereCambiar'];
    if (pideCambio) {
      if (horaExtraida || /\b(hora|otra hora)\b/.test(norm)) quiereCambiar = 'HORA';
      else if (fechaExtraida || /\b(dia|fecha|otro dia|otra fecha)\b/.test(norm)) quiereCambiar = 'FECHA';
      else if (especialidadSolicitadaId || /\b(especialidad|medico|doctor)\b/.test(norm)) quiereCambiar = 'ESPECIALIDAD';
      else quiereCambiar = 'GENERAL';
    }

    const esConfirmacionNatural =
      /^(si|sii|sip|claro|confirmo|confirmar|confirma|confirmala|confirmalo|agendala|agendar|agendalo|dale|ok|okay|listo|perfecto|de acuerdo|esta bien|por favor|si por favor|si agendala|si confirmo|si confirmala|hazlo)$/.test(
        normSinPuntuacion
      );
    const esRechazoNatural = /^(no|nop|todavia no|aun no|espera|esperate|no gracias)$/.test(normSinPuntuacion);
    const esCortesia =
      /\b(gracias|muchas gracias|excelente|genial|muy bien|perfecto gracias|buen dia|buenos dias|buenas tardes|buenas noches)\b/.test(
        normSinPuntuacion
      );

    let intencion: EntidadesExtraidasIA['intencion'] = 'SALUDO_O_MENU';

    if (tieneSintomasMedicos) {
      intencion = 'SINTOMAS_TRIAJE';
    } else if (pideMedicos) {
      intencion = 'CONSULTAR_MEDICOS';
    } else if (pideDisponibilidad && !horaExtraida) {
      intencion = 'CONSULTAR_DISPONIBILIDAD';
    } else if (pideCambio) {
      intencion = 'CAMBIAR_DATO';
    } else if (esConfirmacionNatural) {
      intencion = 'CONFIRMAR';
    } else if (esRechazoNatural) {
      intencion = 'RECHAZAR';
    } else if (fechaExtraida || horaExtraida || especialidadSolicitadaId || medicoSolicitadoNombre || /\b(cita|turno|agendar|reservar|quiero)\b/.test(norm)) {
      intencion = 'SOLICITUD_CITA_DIRECTA';
    } else if (cedulaExtraida || nombreExtraido) {
      intencion = 'PROPORCIONAR_DATOS';
    } else if (esCortesia) {
      intencion = 'CORTESIA';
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
      medicoSolicitadoNombre,
      quiereCambiar,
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

    if (conv.estadoConversacion === 'FINALIZADA' && analisis.intencion !== 'REINICIAR' && analisis.intencion !== 'CORTESIA') {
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
      (conv as any)._pendienteConfirmacionFinal = false;
      (conv as any)._esperandoDato = null;
    }

    if (analisis.nombreExtraido) conv.nombrePaciente = analisis.nombreExtraido;
    if (analisis.cedulaExtraida) conv.cedulaPaciente = analisis.cedulaExtraida;
    if (analisis.fechaExtraida) {
      conv.fechaDeseada = analisis.fechaExtraida;
      (conv as any)._pendienteConfirmacionFinal = false;
    }
    if (analisis.horaExtraida) {
      conv.horaDeseada = analisis.horaExtraida;
      (conv as any)._pendienteConfirmacionFinal = false;
    }
    if (analisis.especialidadSolicitadaId) {
      conv.especialidadSugeridaId = analisis.especialidadSolicitadaId;
      conv.especialidadSugeridaNombre = analisis.especialidadSolicitadaNombre;
      (conv as any)._pendienteConfirmacionFinal = false;
    }

    // Si estábamos esperando datos personales y envió solo su nombre sin prefijo "soy"
    if (
      (conv as any)._esperandoDato === 'DATOS' &&
      !conv.nombrePaciente &&
      !analisis.nombreExtraido &&
      analisis.intencion === 'SALUDO_O_MENU'
    ) {
      const palabras = texto.replace(/[,.-]/g, ' ').trim().split(/\s+/).filter(Boolean);
      if (palabras.length >= 2 && palabras.length <= 4 && palabras.every(w => /^[a-záéíóúñüA-ZÁÉÍÓÚÑÜ]{2,}$/.test(w))) {
        conv.nombrePaciente = palabras.map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
        analisis.intencion = 'PROPORCIONAR_DATOS';
      }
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
      conv.especialidadSugeridaId = undefined;
      conv.especialidadSugeridaNombre = undefined;
      conv.medicoSugeridoId = undefined;
      conv.medicoSugeridoNombre = undefined;
      conv.fechaDeseada = undefined;
      conv.horaDeseada = undefined;
      conv.citaCreadaCodigo = undefined;
      conv.citaCreadaId = undefined;
      (conv as any)._horasAlternativas = [];
      (conv as any)._pendienteConfirmacionFinal = false;
      (conv as any)._esperandoDato = null;

      const respMenu = this.construirMenuPrincipal();
      const msgBot = this.agregarMensajeBot(conv, respMenu, 'MENU_PRINCIPAL');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return { conversacion: conv, respuestaBot: respMenu, citaCreada: null, enviadoMetaCloud: false, entidadesDetectadas: analisis };
    }

    // Manejo de opciones numéricas rápidas (1..6) o selección de horario de una lista
    if (analisis.intencion === 'OPCION_NUMERICA') {
      const op = analisis.opcionElegida!;

      const ctxAlternativas: string[] = (conv as any)._horasAlternativas || [];
      if (ctxAlternativas.length >= op && (conv.estadoConversacion === 'ESPERANDO_CONFIRMACION' || (conv as any)._esperandoDato === 'HORA')) {
        conv.horaDeseada = ctxAlternativas[op - 1];
        (conv as any)._horasAlternativas = [];
        (conv as any)._pendienteConfirmacionFinal = false;
        return await this.intentarCerrarOCompletarCita(conv, remitente, analisis, undefined, nuevosMensajesParaDB, false);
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
        conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
        return await this.intentarCerrarOCompletarCita(conv, remitente, analisis, undefined, nuevosMensajesParaDB, false);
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

    // Consulta de médicos, especialidades y tarifas reales desde Supabase
    if (analisis.intencion === 'CONSULTAR_MEDICOS') {
      const cat = await AgendamientoService.obtenerCatalogos(false, false).catch(() => null);
      const medicos = cat?.data?.medicos || [];
      const esps = cat?.data?.especialidades || [];
      const rels = cat?.data?.medicos_especialidades || [];
      const rooms = cat?.data?.consultorios || [];
      const horarios = cat?.data?.horarios_medicos || [];

      const tarjetas: string[] = [];
      for (const m of medicos) {
        const espIds = rels.filter((r: any) => r.medico_id === m.id).map((r: any) => Number(r.especialidad_id));
        const espNombres = esps
          .filter((e: any) => espIds.includes(Number(e.id)))
          .map((e: any) => e.nombre)
          .join(', ') || 'Medicina General';
        const horDoc = horarios.find((h: any) => h.medico_id === m.id);
        const roomObj = rooms.find((c: any) => Number(c.id) === Number(horDoc?.consultorio_id));
        const hIni = horDoc ? this.formatearHora12(String(horDoc.hora_inicio).slice(0, 5)) : '8:00 AM';
        const hFin = horDoc ? this.formatearHora12(String(horDoc.hora_fin).slice(0, 5)) : '6:00 PM';
        const tarifa = m.tarifa_consulta ? `$${Number(m.tarifa_consulta).toFixed(2)} USD` : 'Consulta estándar';
        tarjetas.push(
          `👨‍⚕️ *Dr(a). ${m.nombres} ${m.apellidos}*\n` +
          `• Especialidad(es): ${espNombres}\n` +
          `• Consultorio: ${roomObj ? `${roomObj.nombre} (${roomObj.piso})` : 'Sede Central'}\n` +
          `• Horario: ${hIni} a ${hFin} · Tarifa: ${tarifa}`
        );
      }

      const respMedicos =
        `🏥 *Especialidades y Médicos Disponibles en MedPulse*\n\n` +
        `${tarjetas.length > 0 ? tarjetas.join('\n\n') : '• Dr. Roberto Mendoza (Cardiología / Medicina General)\n• Dra. Carmen Silva (Pediatría / Medicina General)'}\n\n` +
        `¿Con qué especialidad o médico te gustaría consultar horarios o agendar tu cita?`;

      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._esperandoDato = 'ESPECIALIDAD';
      const msgBot = this.agregarMensajeBot(conv, respMedicos, 'CONSULTAR_MEDICOS');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respMedicos, null, analisis);
    }

    // Consulta de días y horarios disponibles reales (responde conversacionalmente sin agendar todavía)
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
        conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';

        // Si ya preguntó por una fecha específica (ej. "qué horarios hay mañana"), listar horas exactas numeradas
        if (analisis.fechaExtraida || conv.fechaDeseada) {
          const fechaObj = analisis.fechaExtraida || conv.fechaDeseada!;
          conv.fechaDeseada = fechaObj;
          const slotsDia = await AgendamientoService.obtenerDisponibilidad(infoMedico.medicoId, fechaObj);
          const muestraHoras = slotsDia.slice(0, 6);
          (conv as any)._horasAlternativas = muestraHoras.map(s => s.horaInicio);
          (conv as any)._esperandoDato = 'HORA';

          const listaHoras = muestraHoras.length > 0
            ? muestraHoras.map((s, idx) => `*${idx + 1}️⃣* ${this.formatearHora12(s.horaInicio)} (${s.duracionMin} min)`).join('\n')
            : 'No quedan turnos disponibles para esa fecha.';

          const respHorasDia =
            `🕒 *Horarios disponibles en ${infoMedico.especialidadNombreReal} (${fechaObj})*\n` +
            `👨‍⚕️ *Especialista:* ${infoMedico.medicoNombre}\n` +
            `📍 *Consultorio:* ${infoMedico.consultorioNombre}\n\n` +
            `${listaHoras}\n\n` +
            (muestraHoras.length > 0
              ? `¿A qué hora prefieres? Puedes responder con el número (1 al ${muestraHoras.length}) o escribir la hora (ej. *"a las 10 am"*).`
              : `¿Para qué otro día te gustaría consultar?`);

          const msgBot = this.agregarMensajeBot(conv, respHorasDia, 'CONSULTA_HORAS_FECHA');
          nuevosMensajesParaDB.push(msgBot);
          await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
          return await this.finalizarConEnvioMeta(conv, remitente, respHorasDia, null, analisis);
        }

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

        (conv as any)._esperandoDato = 'FECHA';
        const respDisp =
          `📅 *Disponibilidad en ${infoMedico.especialidadNombreReal}*\n\n` +
          (infoMedico.notaDerivacion ? `ℹ️ ${infoMedico.notaDerivacion}\n` : '') +
          `👨‍⚕️ *Especialista:* ${infoMedico.medicoNombre}\n` +
          `📍 *Consultorio:* ${infoMedico.consultorioNombre}\n` +
          `🕒 *Días de atención:* ${resumenDias}\n\n` +
          `✅ *Próximos días con cupos libres:*\n` +
          `${proximosDias.length > 0 ? proximosDias.join('\n') : '• No se encontraron cupos próximos disponibles.'}\n\n` +
          `¿Qué día y a qué hora te gustaría reservar con *${infoMedico.medicoNombre}*?`;

        const msgBot = this.agregarMensajeBot(conv, respDisp, 'CONSULTA_DISPONIBILIDAD_ESPECIALIDAD');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return await this.finalizarConEnvioMeta(conv, remitente, respDisp, null, analisis);
      }

      const fManana = analisis.fechaExtraida || siguienteDiaHabilYYYYMMDD(1);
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
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._esperandoDato = 'ESPECIALIDAD';
      const respGeneral =
        `🕒 *Horarios Disponibles Próximos (${fManana}):*\n\n` +
        `${bloquesDisponibilidad.join('\n\n')}\n\n` +
        `¿Para qué especialidad (ej. *Cardiología*, *Pediatría* o *Medicina General*) y qué horario te gustaría agendar?`;
      const msgBot = this.agregarMensajeBot(conv, respGeneral, 'CONSULTA_DISPONIBILIDAD');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respGeneral, null, analisis);
    }

    // Cambio de algún dato durante la conversación
    if (analisis.intencion === 'CAMBIAR_DATO') {
      (conv as any)._pendienteConfirmacionFinal = false;
      (conv as any)._horasAlternativas = [];
      if (analisis.quiereCambiar === 'HORA' && !analisis.horaExtraida) {
        conv.horaDeseada = undefined;
      } else if (analisis.quiereCambiar === 'FECHA' && !analisis.fechaExtraida) {
        conv.fechaDeseada = undefined;
        conv.horaDeseada = undefined;
      } else if (analisis.quiereCambiar === 'ESPECIALIDAD' && !analisis.especialidadSolicitadaId) {
        conv.especialidadSugeridaId = undefined;
        conv.especialidadSugeridaNombre = undefined;
        conv.medicoSugeridoId = undefined;
        conv.medicoSugeridoNombre = undefined;
      }
      return await this.intentarCerrarOCompletarCita(conv, remitente, analisis, undefined, nuevosMensajesParaDB, false);
    }

    // Rechazo o pausa antes de confirmar
    if (analisis.intencion === 'RECHAZAR') {
      (conv as any)._pendienteConfirmacionFinal = false;
      const respCambio =
        `De acuerdo, no he guardado ninguna cita todavía. 😊\n\n` +
        `Dime qué dato te gustaría cambiar (*la especialidad*, *el día* o *la hora*) o escribe *"cancelar"* para volver al menú principal.`;
      const msgBot = this.agregarMensajeBot(conv, respCambio, 'SOLICITAR_MODIFICACION');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respCambio, null, analisis);
    }

    // Confirmación explícita cuando el resumen estaba listo
    if (analisis.intencion === 'CONFIRMAR') {
      return await this.intentarCerrarOCompletarCita(
        conv,
        remitente,
        analisis,
        undefined,
        nuevosMensajesParaDB,
        Boolean((conv as any)._pendienteConfirmacionFinal)
      );
    }

    // Cortesía o agradecimiento
    if (analisis.intencion === 'CORTESIA') {
      const respCortesia = conv.citaCreadaCodigo
        ? `¡Con mucho gusto${conv.nombrePaciente ? `, *${conv.nombrePaciente}*` : ''}! 😊 Recuerda que tu cita *${conv.citaCreadaCodigo}* ya quedó guardada. Si necesitas otra consulta o ayuda, escríbeme cuando gustes.`
        : `¡Con mucho gusto! 😊 ¿En qué más te puedo ayudar? Puedo mostrarte *médicos*, *horarios disponibles* o ayudarte a *agendar una cita*.`;
      const msgBot = this.agregarMensajeBot(conv, respCortesia, 'CORTESIA');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respCortesia, null, analisis);
    }

    // Solicitud directa de cita o continuación guiada paso a paso
    if (
      analisis.intencion === 'SOLICITUD_CITA_DIRECTA' ||
      analisis.intencion === 'PROPORCIONAR_DATOS' ||
      conv.estadoConversacion === 'ESPERANDO_CEDULA_FECHA' ||
      conv.estadoConversacion === 'ESPERANDO_CONFIRMACION'
    ) {
      return await this.intentarCerrarOCompletarCita(conv, remitente, analisis, undefined, nuevosMensajesParaDB, false);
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
    nuevosMensajesParaDB: MensajeChatbotItem[] = [],
    confirmadoPorUsuario = false
  ): Promise<{
    conversacion: ConversacionWhatsAppItem;
    respuestaBot: string;
    citaCreada?: CitaResponse | null;
    enviadoMetaCloud: boolean;
    entidadesDetectadas?: EntidadesExtraidasIA;
  }> {
    // PASO A: Asegurar que el paciente haya elegido o confirmado la especialidad
    if (!conv.especialidadSugeridaId) {
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._esperandoDato = 'ESPECIALIDAD';
      const cat = await AgendamientoService.obtenerCatalogos(false, false).catch(() => null);
      const esps = cat?.data?.especialidades || [];
      const listaEsp = esps.length > 0
        ? esps.map((e: any) => `• *${e.nombre}* (${e.duracion_cita_min || 30} min)`).join('\n')
        : '• *Medicina General*\n• *Cardiología*\n• *Pediatría*';

      const respEsp =
        `🩺 ¡Con gusto te ayudo a agendar tu cita!\n\n` +
        `¿Para qué *especialidad* o con qué médico deseas atenderte? Actualmente tenemos disponibles:\n` +
        `${listaEsp}\n\n` +
        `_También puedes contarme qué síntomas tienes y yo te oriento automáticamente._`;
      const msgBot = this.agregarMensajeBot(conv, respEsp, 'SOLICITAR_ESPECIALIDAD');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respEsp, null, analisis);
    }

    const infoMedico = await this.resolverMedicoYEspecialidad(
      conv.especialidadSugeridaId,
      conv.especialidadSugeridaNombre
    );
    conv.especialidadSugeridaId = infoMedico.especialidadIdReal;
    conv.especialidadSugeridaNombre = infoMedico.especialidadNombreReal;
    conv.medicoSugeridoId = infoMedico.medicoId;
    conv.medicoSugeridoNombre = infoMedico.medicoNombre;

    // PASO B: Si aún no indicó fecha, mostrar próximos días con cupos libres y preguntar
    if (!conv.fechaDeseada) {
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._esperandoDato = 'FECHA';
      const nombresDias = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
      const diasDisponibles: string[] = [];
      let countDias = 0;
      for (let offset = 0; offset <= 10 && countDias < 4; offset++) {
        const { yyyyMmDd, dayOfWeek } = getPanamaDateParts(offset);
        if (dayOfWeek === 0) continue;
        const slots = await AgendamientoService.obtenerDisponibilidad(infoMedico.medicoId, yyyyMmDd);
        if (slots.length > 0) {
          diasDisponibles.push(`• *${nombresDias[dayOfWeek]} (${yyyyMmDd}):* ${slots.length} horarios disponibles`);
          countDias++;
        }
      }

      const respFecha =
        `🩺 *${infoMedico.especialidadNombreReal} — ${infoMedico.medicoNombre}*\n` +
        (infoMedico.notaDerivacion ? `ℹ️ ${infoMedico.notaDerivacion}\n` : '') +
        `📍 *Consultorio:* ${infoMedico.consultorioNombre}\n` +
        (notaTriajePrevia ? `📋 *Recomendación:* ${notaTriajePrevia}\n` : '') +
        `\n📅 *¿Para qué día deseas la cita?* Próximos días disponibles:\n` +
        `${diasDisponibles.length > 0 ? diasDisponibles.join('\n') : '• Lunes a Sábado (' + infoMedico.horarioResumen + ')'}\n\n` +
        `Dime el día (por ejemplo _"hoy"_, _"mañana"_, _"jueves"_ o una fecha) y, si ya sabes, la hora que prefieres.`;
      const msgBot = this.agregarMensajeBot(conv, respFecha, 'SOLICITAR_FECHA');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respFecha, null, analisis);
    }

    const fechaTarget = conv.fechaDeseada;

    // PASO C: Si ya eligió fecha pero no ha elegido hora, mostrar horarios libres numerados y preguntar
    if (!conv.horaDeseada) {
      const slotsDia = await AgendamientoService.obtenerDisponibilidad(infoMedico.medicoId, fechaTarget);
      if (slotsDia.length === 0) {
        conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
        (conv as any)._esperandoDato = 'FECHA';
        conv.fechaDeseada = undefined;
        const respSinCupo =
          `😔 El día *${fechaTarget}* no tiene horarios disponibles con *${infoMedico.medicoNombre}* (${infoMedico.especialidadNombreReal}).\n\n` +
          `¿Para qué otro día te gustaría buscar turno? (ej. *"mañana"* o *"viernes"*).`;
        const msgBot = this.agregarMensajeBot(conv, respSinCupo, 'SIN_CUPOS_FECHA');
        nuevosMensajesParaDB.push(msgBot);
        await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
        return await this.finalizarConEnvioMeta(conv, remitente, respSinCupo, null, analisis);
      }

      const muestra = slotsDia.slice(0, 6);
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._horasAlternativas = muestra.map(s => s.horaInicio);
      (conv as any)._esperandoDato = 'HORA';

      const listaHoras = muestra
        .map((s, idx) => `*${idx + 1}️⃣* ${this.formatearHora12(s.horaInicio)} (${s.duracionMin} min)`)
        .join('\n');

      const respElegirHora =
        `📅 Perfecto, revisé el día *${fechaTarget}* en *${infoMedico.especialidadNombreReal}* con *${infoMedico.medicoNombre}*.\n\n` +
        `⏰ *¿A qué hora te gustaría tu cita?* Estos son algunos horarios libres:\n` +
        `${listaHoras}\n\n` +
        `Responde con el *número (1 al ${muestra.length})* o escríbeme directamente la hora que prefieres (ej. _"a las 10:30 am"_ o _"a las 2 pm"_).`;
      const msgBot = this.agregarMensajeBot(conv, respElegirHora, 'SOLICITAR_HORA');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respElegirHora, null, analisis);
    }

    // PASO D: Validar que la hora elegida esté realmente libre y dentro de turno
    const verificacion = await AgendamientoService.verificarSlotEspecifico(
      infoMedico.medicoId,
      fechaTarget,
      conv.horaDeseada
    );

    if (!verificacion.disponible) {
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._esperandoDato = 'HORA';
      const alternativas = verificacion.alternativasDisponibles.slice(0, 6);
      (conv as any)._horasAlternativas = alternativas.map(a => a.horaInicio);

      const horaPedida12 = this.formatearHora12(conv.horaDeseada);
      const razonTexto =
        verificacion.motivoRechazo === 'HORA_OCUPADA'
          ? `❌ *La hora ${horaPedida12} del día ${fechaTarget} ya está OCUPADA* (Cita: ${verificacion.citaExistenteCodigo}).`
          : `⏳ *La hora ${horaPedida12} del día ${fechaTarget} está fuera del turno disponible del especialista* (Horario configurado: ${infoMedico.horarioResumen}).`;

      const listaOpciones = alternativas.length > 0
        ? alternativas
            .map((alt, idx) => `*${idx + 1}️⃣* ${this.formatearHora12(alt.horaInicio)} (${alt.duracionMin} min)`)
            .join('\n')
        : 'No quedan turnos para esa fecha. Por favor indícame otro día (ej. *"mañana"*).';

      conv.horaDeseada = undefined;

      const respOcupado =
        `${razonTexto}\n\n` +
        `👨‍⚕️ *Médico:* ${infoMedico.medicoNombre} (${infoMedico.especialidadNombreReal})\n` +
        `📅 *Fecha seleccionada:* ${fechaTarget}\n\n` +
        `¿Cuál de estas horas libres prefieres? Responde con el número o escribe la hora:\n` +
        `${listaOpciones}`;

      const msgBot = this.agregarMensajeBot(conv, respOcupado, 'HORA_OCUPADA_ALTERNATIVAS');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respOcupado, null, analisis);
    }

    // PASO E: Solicitar Nombre y/o Cédula si faltan
    if (!conv.cedulaPaciente || !conv.nombrePaciente) {
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._esperandoDato = 'DATOS';
      const horaConfirmadaTxt = this.formatearHora12(conv.horaDeseada);

      const queFalta = !conv.nombrePaciente && !conv.cedulaPaciente
        ? `tu *Nombre completo* y tu *Cédula Panameña* (ej. _"Angel Broce, 8-1020-1119"_)`
        : !conv.cedulaPaciente
          ? `tu *Cédula Panameña* (ej. _"8-1020-1119"_)`
          : `tu *Nombre completo*`;

      const respPedirDatos =
        `👍 ¡Excelente! Tengo libre el *${fechaTarget}* a las *${horaConfirmadaTxt}* en *${infoMedico.especialidadNombreReal}* con *${infoMedico.medicoNombre}*.\n\n` +
        (notaTriajePrevia ? `🩺 *Triaje:* ${notaTriajePrevia}\n\n` : '') +
        `🪪 Para preparar el resumen de tu cita, por favor indícame ${queFalta}.`;

      const msgBot = this.agregarMensajeBot(conv, respPedirDatos, 'SOLICITAR_CEDULA_PACIENTE');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respPedirDatos, null, analisis);
    }

    // PASO F: Mostrar resumen completo y pedir confirmación explícita ANTES de guardar
    const hora12Resumen = this.formatearHora12(conv.horaDeseada);
    if (!confirmadoPorUsuario) {
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      (conv as any)._pendienteConfirmacionFinal = true;
      (conv as any)._esperandoDato = 'CONFIRMACION';

      const respConfirmar =
        `📋 *Ya tengo todos los datos de tu cita, ${conv.nombrePaciente}:*\n\n` +
        `• 👤 *Paciente:* ${conv.nombrePaciente}\n` +
        `• 🪪 *Cédula:* ${conv.cedulaPaciente}\n` +
        `• 🩺 *Especialidad:* ${infoMedico.especialidadNombreReal}\n` +
        `• 👨‍⚕️ *Médico:* ${infoMedico.medicoNombre}\n` +
        `• 📅 *Fecha:* ${fechaTarget}\n` +
        `• ⏰ *Hora:* ${hora12Resumen} (${conv.horaDeseada})\n` +
        `• 📍 *Consultorio:* ${infoMedico.consultorioNombre}\n\n` +
        `¿Deseas que *confirme y agende* tu cita con estos datos?\n` +
        `Responde *«Sí»* o *«Confirmo»* para guardarla, o dime qué te gustaría cambiar (*la hora*, *el día* o *la especialidad*).`;

      const msgBot = this.agregarMensajeBot(conv, respConfirmar, 'PEDIR_CONFIRMACION_FINAL');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respConfirmar, null, analisis);
    }

    // PASO G: Confirmado por el paciente -> Guardar cita real en Supabase y entregar enlace Google Calendar + .ics
    try {
      (conv as any)._pendienteConfirmacionFinal = false;
      (conv as any)._esperandoDato = null;
      const pacIdReserva = conv.pacienteId || uuidv4();

      const citaCreada = await AgendamientoService.reservarCita({
        pacienteId: pacIdReserva,
        pacienteNombre: conv.nombrePaciente,
        pacienteDocumento: conv.cedulaPaciente,
        pacienteTelefono: remitente,
        medicoId: infoMedico.medicoId,
        especialidadId: infoMedico.especialidadIdReal,
        consultorioId: infoMedico.consultorioId,
        fecha: fechaTarget,
        horaInicio: conv.horaDeseada,
        motivoConsulta: `[WhatsApp ${remitente} · Paciente: ${conv.nombrePaciente} · Cédula: ${conv.cedulaPaciente}] ${conv.resumenTriaje || 'Cita agendada por WhatsApp IA'}`,
        canalOrigen: 'CHATBOT_WHATSAPP',
        reservadoPor: 'PACIENTE',
        sincronizarGoogleCalendar: true
      });
      const horarioFinalTexto = `${hora12Resumen} (${conv.horaDeseada})`;

      conv.pacienteId = citaCreada.pacienteId;
      conv.citaCreadaCodigo = citaCreada.codigoCita;
      conv.citaCreadaId = citaCreada.id;
      conv.estadoConversacion = 'FINALIZADA';

      const calendarLink = GoogleCalendarService.construirEnlaceGoogleCalendar({
        summary: `Cita MedPulse — ${infoMedico.especialidadNombreReal} (${infoMedico.medicoNombre})`,
        description: `Código: ${citaCreada.codigoCita} | Paciente: ${conv.nombrePaciente} (${conv.cedulaPaciente}) | Estado: PENDIENTE DE CONFIRMACIÓN`,
        startDateTime: citaCreada.fechaHoraInicio,
        endDateTime: citaCreada.fechaHoraFin,
        location: `MedPulse Clínica Inteligente — ${infoMedico.consultorioNombre}`
      });
      const respExito =
        `✅ *¡CITA AGENDADA EN MEDPULSE!*\n\n` +
        `📋 *Código de Reserva:* ${citaCreada.codigoCita}\n` +
        `⏳ *Estado Actual:* *PENDIENTE DE CONFIRMACIÓN* (Por Administración / Secretaría)\n` +
        `👤 *Paciente:* ${conv.nombrePaciente}\n` +
        `🪪 *Cédula:* ${conv.cedulaPaciente}\n` +
        `🩺 *Especialidad:* ${infoMedico.especialidadNombreReal}\n` +
        `👨‍⚕️ *Médico:* ${infoMedico.medicoNombre}\n` +
        `📅 *Fecha:* ${fechaTarget}\n` +
        `⏰ *Hora Separada:* ${horarioFinalTexto}\n` +
        `📍 *Consultorio:* ${infoMedico.consultorioNombre}\n\n` +
        `🗓️ *Agregar a Google Calendar:*\n${calendarLink}\n\n` +
        `✨ _Tu turno ya quedó guardado en nuestra agenda para que Administración o Secretaría lo confirme._\n\n` +
        `Escribe *0* o *"menú"* si necesitas otra consulta.`;

      conv.horaDeseada = undefined;
      const msgBot = this.agregarMensajeBot(conv, respExito, 'CITA_GUARDADA');
      nuevosMensajesParaDB.push(msgBot);
      await this.persistirEnSupabase(conv, nuevosMensajesParaDB);
      return await this.finalizarConEnvioMeta(conv, remitente, respExito, citaCreada, analisis);
    } catch {
      const slotsRestantes = await AgendamientoService.obtenerDisponibilidad(infoMedico.medicoId, fechaTarget);
      const sugerencias = slotsRestantes.slice(0, 6);
      (conv as any)._horasAlternativas = sugerencias.map(s => s.horaInicio);
      (conv as any)._pendienteConfirmacionFinal = false;
      (conv as any)._esperandoDato = 'HORA';
      conv.estadoConversacion = 'ESPERANDO_CONFIRMACION';
      conv.horaDeseada = undefined;

      const respColision =
        `❌ *Esa hora acaba de ocuparse en la agenda del especialista.*\n` +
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
      `👋 ¡Hola${nombre ? ` *${nombre}*` : ''}! Soy el asistente clínico de *${this.configEmpresa.nombreEmpresa}*.\n\n` +
      `Podemos conversar libremente o puedes elegir una opción:\n\n` +
      `*1️⃣* Evaluar mis síntomas (Triaje Clínico IA)\n` +
      `*2️⃣* Agendar una cita médica paso a paso\n` +
      `*3️⃣* Consultar médicos, especialidades y horarios\n` +
      `*4️⃣* Información de Urgencias Médicas\n\n` +
      `💬 *También puedes preguntarme directo*, por ejemplo:\n` +
      `• _"¿Qué médicos y especialidades tienen?"_\n` +
      `• _"¿Qué días atiende Cardiología?"_\n` +
      `• _"Quiero una cita en Pediatría para mañana"_`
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
