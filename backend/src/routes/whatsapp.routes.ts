import { Router } from 'express';
import { WhatsAppController } from '../controllers/whatsapp.controller.js';
import { requerirRoles } from '../middlewares/auth.middleware.js';

const router = Router();

// Handshake de validación requerido por Meta Cloud API
router.get('/webhook', WhatsAppController.verificarWebhook);

// Recepción de eventos y mensajes entrantes reales de WhatsApp Cloud API
router.post('/webhook', WhatsAppController.procesarMensaje);

// Configuración del número empresarial (+507 6598-2118) y System Prompt IA
router.get('/config', WhatsAppController.obtenerConfiguracion);
router.post('/config', requerirRoles(['ADMINISTRADOR', 'RECEPCIONISTA']), WhatsAppController.actualizarConfiguracion);

// Generación y estado del Código QR de conexión en vivo con WhatsApp
router.get('/qr-view', WhatsAppController.renderizarVistaQR);
router.get('/qr', WhatsAppController.obtenerQR);
router.post('/qr/iniciar', requerirRoles(['ADMINISTRADOR', 'RECEPCIONISTA']), WhatsAppController.iniciarQR);

// Historial de conversaciones y citas agendadas por WhatsApp
router.get('/conversaciones', WhatsAppController.listarConversaciones);

// Endpoints de prueba administrativa (bloqueados al público general; el chatbot opera exclusivamente por WhatsApp)
router.post('/simular', requerirRoles(['ADMINISTRADOR']), WhatsAppController.simularMensaje);
router.post('/reiniciar', requerirRoles(['ADMINISTRADOR']), WhatsAppController.reiniciarConversacion);

// Enviar mensaje real de prueba vía Meta Cloud API
router.post('/enviar-prueba', requerirRoles(['ADMINISTRADOR', 'RECEPCIONISTA']), WhatsAppController.enviarMensajePruebaReal);

export default router;
