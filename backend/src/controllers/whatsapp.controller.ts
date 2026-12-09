import { Request, Response } from 'express';
import { ChatbotService } from '../services/chatbot.service.js';

export class WhatsAppController {
  /**
   * GET /api/whatsapp/webhook
   */
  public static async verificarWebhook(req: Request, res: Response): Promise<void> {
    try {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];

      const configActual = ChatbotService.obtenerConfiguracion();

      if (mode === 'subscribe' && token === configActual.verifyToken) {
        res.status(200).send(challenge);
      } else {
        res.status(403).json({ error: 'Token de verificación inválido' });
      }
    } catch (error) {
      res.status(500).json({ error: 'Error interno en verificación' });
    }
  }

  /**
   * POST /api/whatsapp/webhook
   */
  public static async procesarMensaje(req: Request, res: Response): Promise<void> {
    try {
      const entry = req.body?.entry?.[0];
      const change = entry?.changes?.[0];
      const value = change?.value;
      const message = value?.messages?.[0];
      const contact = value?.contacts?.[0];

      res.status(200).send('EVENT_RECEIVED');

      if (!message || message.type !== 'text') {
        return;
      }

      const remitente = '+' + String(message.from).replace(/^\+/, '');
      const nombrePerfil = contact?.profile?.name || undefined;
      const textoMensaje = message.text?.body || '';

      await ChatbotService.procesarMensajeEntrante({
        telefonoRemitente: remitente,
        nombrePerfil,
        mensajeTexto: textoMensaje
      });
    } catch (error) {
      console.error('[WhatsApp Processing Error]:', error);
    }
  }

  /**
   * GET /api/whatsapp/config
   */
  public static async obtenerConfiguracion(_req: Request, res: Response): Promise<void> {
    try {
      const config = ChatbotService.obtenerConfiguracion();
      res.json({
        ok: true,
        systemPrompt: ChatbotService.SYSTEM_PROMPT_IA,
        qrStatus: ChatbotService.obtenerEstadoQR(),
        data: config
      });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al obtener la configuración de WhatsApp.'
      });
    }
  }

  /**
   * POST /api/whatsapp/config
   */
  public static async actualizarConfiguracion(req: Request, res: Response): Promise<void> {
    try {
      const nuevaConfig = ChatbotService.actualizarConfiguracion(req.body);
      res.json({
        ok: true,
        message: `Número empresarial ${nuevaConfig.numeroWhatsAppEmpresa} vinculado exitosamente a ${nuevaConfig.nombreEmpresa}.`,
        data: nuevaConfig
      });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al actualizar la configuración de WhatsApp.'
      });
    }
  }

  /**
   * GET /api/whatsapp/qr-view
   * Consola local en vivo para escanear el QR real de Baileys y verificar conexión con Supabase.
   */
  public static async renderizarVistaQR(_req: Request, res: Response): Promise<void> {
    const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MedPulse — Conexión WhatsApp Baileys en Vivo</title>
  <style>
    * { box-sizing: border-box; font-family: Inter, Segoe UI, system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; background: #090D16; color: #F8FAFC; display: grid; place-items: center; padding: 24px; }
    .card { width: 100%; max-width: 620px; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 18px; padding: 26px; box-shadow: 0 20px 50px rgba(0,0,0,0.5); }
    h1 { margin: 0 0 6px; font-size: 22px; color: #10B981; }
    .sub { margin: 0 0 18px; color: #94A3B8; font-size: 13px; line-height: 1.5; }
    .pills { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 18px; }
    .pill { padding: 7px 12px; border-radius: 999px; font-size: 12px; font-weight: 700; border: 1px solid rgba(255,255,255,0.12); background: rgba(2,6,23,0.6); }
    .pill.ok { border-color: rgba(16,185,129,0.5); color: #6ee7b7; background: rgba(16,185,129,0.12); }
    .pill.wait { border-color: rgba(245,158,11,0.5); color: #fcd34d; background: rgba(245,158,11,0.12); }
    .qr-box { display: grid; place-items: center; padding: 18px; border-radius: 14px; background: #0B1220; border: 1px solid rgba(255,255,255,0.08); margin-bottom: 16px; min-height: 310px; }
    .qr-box img { width: 270px; height: 270px; background: #FFFFFF; padding: 10px; border-radius: 12px; display: none; }
    .msg { font-size: 13px; color: #CBD5E1; line-height: 1.55; margin-bottom: 16px; padding: 12px 14px; border-radius: 10px; background: rgba(6,182,212,0.08); border: 1px solid rgba(6,182,212,0.28); }
    .steps { margin: 0 0 18px; padding-left: 18px; color: #CBD5E1; font-size: 13px; line-height: 1.6; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; }
    button, a.btn { cursor: pointer; border: none; border-radius: 10px; padding: 11px 16px; font-size: 13px; font-weight: 700; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
    button { background: linear-gradient(135deg, #10B981, #059669); color: #04130D; }
    a.btn { background: rgba(139, 92, 246, 0.16); color: #DDD6FE; border: 1px solid rgba(139, 92, 246, 0.45); }
  </style>
</head>
<body>
  <div class="card">
    <h1>MedPulse — Puente WhatsApp QR en Vivo</h1>
    <p class="sub">Servidor local Baileys conectado directamente a tu base de datos Supabase de producción. Todo mensaje y cita creada desde WhatsApp aparecerá en tiempo real en la web.</p>
    <div class="pills">
      <span id="db-pill" class="pill wait">Supabase: verificando...</span>
      <span id="wa-pill" class="pill wait">WhatsApp: iniciando...</span>
    </div>
    <div class="qr-box">
      <img id="qr-img" alt="Código QR WhatsApp Baileys" />
      <div id="qr-wait" style="color:#94A3B8;font-size:13px;text-align:center;">Generando código QR de vinculación con WhatsApp...</div>
    </div>
    <div id="wa-msg" class="msg">Cargando estado de conexión...</div>
    <ol class="steps">
      <li>Abre <strong>WhatsApp</strong> en tu celular → <strong>Dispositivos vinculados</strong> → <strong>Vincular un dispositivo</strong>.</li>
      <li>Escanea el código QR blanco de arriba.</li>
      <li>Para probar sin molestar a tus contactos: escribe en tu propio chat (<strong>Tú / Mensajes a ti mismo</strong>) o pide a alguien del grupo que escriba a tu número (ej. <em>"Hola"</em> o síntomas).</li>
    </ol>
    <div class="actions">
      <button id="btn-regen" type="button">Generar nuevo QR</button>
      <a class="btn" href="https://medpulse-panama.vercel.app" target="_blank" rel="noopener">Abrir MedPulse Web ↗</a>
    </div>
  </div>
  <script>
    const dbPill = document.getElementById('db-pill');
    const waPill = document.getElementById('wa-pill');
    const qrImg = document.getElementById('qr-img');
    const qrWait = document.getElementById('qr-wait');
    const waMsg = document.getElementById('wa-msg');

    async function refreshStatus(regen = false) {
      try {
        const [dbRes, qrRes] = await Promise.all([
          fetch('/api/db/status', { cache: 'no-store' }),
          fetch(regen ? '/api/whatsapp/qr?regen=true' : '/api/whatsapp/qr', { cache: 'no-store' })
        ]);
        const db = await dbRes.json();
        const qrPayload = await qrRes.json();
        const qr = qrPayload.data || {};

        const dbInfo = (db && db.data) ? db.data : (db || {});
        if (dbInfo.conectado) {
          dbPill.textContent = 'Supabase: Conectado (Producción)';
          dbPill.className = 'pill ok';
        } else {
          dbPill.textContent = 'Supabase: Desconectado';
          dbPill.className = 'pill wait';
        }

        if (qr.estado === 'CONECTADO') {
          waPill.textContent = 'WhatsApp: Conectado (' + (qr.numeroConectado || '') + ')';
          waPill.className = 'pill ok';
          qrImg.style.display = 'none';
          qrWait.style.display = 'block';
          qrWait.innerHTML = '<strong style="color:#10B981;font-size:16px;">✅ ¡WhatsApp Vinculado en Vivo!</strong><br/><span style="color:#94A3B8;font-size:13px;">Ya puedes enviar mensajes de prueba y revisar las citas en medpulse-panama.vercel.app</span>';
        } else {
          waPill.textContent = 'WhatsApp: ' + (qr.estado || 'ESPERANDO');
          waPill.className = 'pill wait';
          if (qr.qrDataUrl) {
            qrImg.src = qr.qrDataUrl;
            qrImg.style.display = 'block';
            qrWait.style.display = 'none';
          }
        }
        if (qr.mensajeEstado) waMsg.textContent = qr.mensajeEstado;
      } catch (err) {
        waMsg.textContent = 'Error consultando el servidor local: ' + err;
      }
    }

    document.getElementById('btn-regen').addEventListener('click', () => refreshStatus(true));
    refreshStatus(false);
    setInterval(() => refreshStatus(false), 2500);
  </script>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(html);
  }

  /**
   * GET /api/whatsapp/qr
   * Obtiene o inicia el código QR de conexión en vivo con el WhatsApp del usuario (+507 6598-2118)
   */
  public static async obtenerQR(req: Request, res: Response): Promise<void> {
    try {
      const actual = ChatbotService.obtenerEstadoQR();
      if (actual.estado === 'DESCONECTADO' || req.query.regen === 'true') {
        const nuevo = await ChatbotService.iniciarConexionQR(req.query.regen === 'true');
        res.json({ ok: true, data: nuevo });
        return;
      }
      res.json({ ok: true, data: actual });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al obtener el código QR de WhatsApp.'
      });
    }
  }

  /**
   * POST /api/whatsapp/qr/iniciar
   * Fuerza la regeneración de un nuevo código QR de vinculación de WhatsApp
   */
  public static async iniciarQR(req: Request, res: Response): Promise<void> {
    try {
      const forzar = Boolean(req.body?.forzarNuevo);
      const estado = await ChatbotService.iniciarConexionQR(forzar);
      res.json({
        ok: true,
        data: estado
      });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al iniciar la conexión QR de WhatsApp.'
      });
    }
  }

  /**
   * GET /api/whatsapp/conversaciones
   */
  public static async listarConversaciones(_req: Request, res: Response): Promise<void> {
    try {
      const conversaciones = ChatbotService.listarConversaciones();
      res.json({
        ok: true,
        total: conversaciones.length,
        data: conversaciones
      });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al listar conversaciones de WhatsApp.'
      });
    }
  }

  /**
   * POST /api/whatsapp/simular
   * Procesa un mensaje con el motor de IA / Menú de Opciones / Extractor de Nombre, Cédula, Fecha y Hora
   */
  public static async simularMensaje(req: Request, res: Response): Promise<void> {
    try {
      const configEmpresa = ChatbotService.obtenerConfiguracion();
      const {
        telefono = configEmpresa.numeroWhatsAppEmpresa || '+507 6598-2118',
        nombrePerfil,
        mensaje
      } = req.body;

      if (!mensaje || !String(mensaje).trim()) {
        res.status(400).json({
          ok: false,
          error: 'El campo "mensaje" es obligatorio.'
        });
        return;
      }

      const resultado = await ChatbotService.procesarMensajeEntrante({
        telefonoRemitente: telefono,
        nombrePerfil,
        mensajeTexto: String(mensaje)
      });

      res.json({
        ok: true,
        canal: 'CHATBOT_WHATSAPP',
        empresaConfigurada: configEmpresa.nombreEmpresa,
        numeroEmpresa: configEmpresa.numeroWhatsAppEmpresa,
        remitente: resultado.conversacion.whatsappFrom,
        mensajeEntrada: mensaje,
        respuestaBot: resultado.respuestaBot,
        entidadesDetectadas: resultado.entidadesDetectadas,
        estadoConversacion: resultado.conversacion.estadoConversacion,
        nivelTriaje: resultado.conversacion.nivelTriaje,
        especialidadSugerida: resultado.conversacion.especialidadSugeridaNombre,
        medicoSugerido: resultado.conversacion.medicoSugeridoNombre,
        citaCreada: resultado.citaCreada || null,
        conversacion: resultado.conversacion,
        enviadoMetaCloud: resultado.enviadoMetaCloud
      });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al procesar mensaje de WhatsApp'
      });
    }
  }

  /**
   * POST /api/whatsapp/reiniciar
   */
  public static async reiniciarConversacion(req: Request, res: Response): Promise<void> {
    try {
      const configEmpresa = ChatbotService.obtenerConfiguracion();
      const { telefono = configEmpresa.numeroWhatsAppEmpresa } = req.body;
      ChatbotService.reiniciarConversacion(telefono);

      res.json({
        ok: true,
        message: `Conversación del número ${telefono} reiniciada correctamente.`
      });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al reiniciar la conversación.'
      });
    }
  }

  /**
   * POST /api/whatsapp/enviar-prueba
   */
  public static async enviarMensajePruebaReal(req: Request, res: Response): Promise<void> {
    try {
      const configEmpresa = ChatbotService.obtenerConfiguracion();
      const {
        telefono = '+50765982118',
        mensaje = `🏥 *${configEmpresa.nombreEmpresa}*\n\n¡Hola! Tu línea de WhatsApp (+507 6598-2118) ya está conectada.`
      } = req.body;

      const resultado = await ChatbotService.enviarMensajeMetaCloudAPI(telefono, mensaje);

      if (!resultado.ok) {
        res.status(400).json({
          ok: false,
          error: 'No se pudo enviar a Meta Cloud API.',
          detalleMeta: resultado.detalle
        });
        return;
      }

      res.json({
        ok: true,
        message: `Mensaje enviado al WhatsApp real ${telefono}`,
        detalleMeta: resultado.detalle
      });
    } catch (error: any) {
      res.status(500).json({
        ok: false,
        error: error.message || 'Error al enviar mensaje de prueba.'
      });
    }
  }
}
