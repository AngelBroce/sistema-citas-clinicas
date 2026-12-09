process.env.DISABLE_DB = 'true';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ChatbotService } from '../src/services/chatbot.service.js';
import { AgendamientoService } from '../src/services/agendamiento.service.js';
import { GoogleCalendarService } from '../src/services/googleCalendar.service.js';

describe('ChatbotService — NLU, Guardrails y Agendamiento WhatsApp', () => {
  beforeEach(async () => {
    await AgendamientoService.limpiarTodasLasCitas();
  });

  it('extrae nombre, cédula panameña, fecha relativa y hora correctamente', () => {
    const analisis = ChatbotService.analizarMensajeConIA(
      'Hola, soy Ana Morales cédula 8-1234-56789 y quiero una cita para mañana a las 5'
    );

    assert.equal(analisis.intencion, 'SOLICITUD_CITA_DIRECTA');
    assert.equal(analisis.nombreExtraido, 'Ana Morales');
    assert.equal(analisis.cedulaExtraida, '8-1234-56789');
    assert.equal(analisis.horaExtraida, '17:00');
    assert.match(analisis.fechaExtraida || '', /^202\d-\d{2}-\d{2}$/);
  });

  it('preserva minutos explícitos solicitados por el usuario (ej. 9:15 am)', () => {
    const analisis = ChatbotService.analizarMensajeConIA('Quiero cita mañana a las 9:15 am');
    assert.equal(analisis.horaExtraida, '09:15');
  });

  it('aplica guardrail y se niega a recetar medicamentos o dosis por WhatsApp', async () => {
    const resp = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: '+507 6000-1111',
      mensajeTexto: '¿Qué dosis de ibuprofeno puedo tomar para el dolor?'
    });

    assert.equal(resp.citaCreada, null);
    assert.match(resp.respuestaBot, /no estoy autorizado para recetar medicamentos/i);
    assert.equal(resp.respuestaBot.includes('**'), false);
  });

  it('evalúa triaje con fiebre de 39 como MODERADO y formato limpio de WhatsApp', async () => {
    const tel = '+507 6555-7701';
    ChatbotService.reiniciarConversacion(tel);

    const resp = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: tel,
      mensajeTexto: 'Tengo fiebre de 39 y dolor de cabeza hace 2 días'
    });

    assert.equal(resp.conversacion.nivelTriaje, 'MODERADO');
    assert.equal(resp.conversacion.estadoConversacion, 'ESPERANDO_CEDULA_FECHA');
    assert.equal(resp.respuestaBot.includes('**'), false);
  });

  it('detecta hora llena, sugiere alternativas y crea la cita en PENDIENTE al elegir otra hora', async () => {
    const primerAnalisis = ChatbotService.analizarMensajeConIA('mañana a las 5');
    const fechaObjetivo = primerAnalisis.fechaExtraida!;

    // Ocupar las 17:00 del día objetivo
    await AgendamientoService.reservarCita({
      pacienteId: 'e0000000-0000-0000-0000-000000000099',
      pacienteNombre: 'Paciente Previo',
      medicoId: 'c0000000-0000-0000-0000-000000000001',
      especialidadId: 1,
      fecha: fechaObjetivo,
      horaInicio: '17:00',
      sincronizarGoogleCalendar: false
    });

    const telPrueba = '+507 6555-9901';
    await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telPrueba,
      mensajeTexto: 'reiniciar'
    });

    const respOcupada = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telPrueba,
      mensajeTexto: 'Hola soy Luis Perez cedula 8-999-1234 quiero cita de medicina general mañana a las 5'
    });

    assert.equal(respOcupada.citaCreada, null);
    assert.match(respOcupada.respuestaBot, /ocupad[ao]|llena|alternativas|elige/i);

    const respResumen = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telPrueba,
      mensajeTexto: '1'
    });

    assert.equal(respResumen.citaCreada, null);
    assert.match(respResumen.respuestaBot, /confirme y agende|Confirmo/i);

    const respConfirmada = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telPrueba,
      mensajeTexto: 'Sí'
    });

    assert.ok(respConfirmada.citaCreada, 'Debe crear cita al confirmar el resumen');
    assert.equal(respConfirmada.citaCreada?.estado, 'PENDIENTE');
    assert.equal(respConfirmada.citaCreada?.pacienteDocumento, '8-999-1234');
  });

  it('sostiene conversación natural: consulta médicos/horarios, recopila pasos, permite cambiar hora y pide confirmación previa', async () => {
    const telConv = '+507 6555-8822';
    ChatbotService.reiniciarConversacion(telConv);

    // 1. Pregunta qué médicos hay
    const rMed = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telConv,
      mensajeTexto: '¿Qué médicos y especialidades tienen disponibles?'
    });
    assert.equal(rMed.citaCreada, null);
    assert.match(rMed.respuestaBot, /Roberto Mendoza/i);
    assert.match(rMed.respuestaBot, /Cardiología/i);

    // 2. Consulta disponibilidad de Cardiología
    const rDisp = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telConv,
      mensajeTexto: 'Soy Angel Broce cedula 8-1020-1119 y quiero una cita para cardiología cuales tiene'
    });
    assert.equal(rDisp.citaCreada, null);
    assert.equal(rDisp.conversacion.especialidadSugeridaId, 2);
    assert.match(rDisp.respuestaBot, /Cardiología/i);
    assert.match(rDisp.respuestaBot, /Próximos días con cupos libres/i);

    // 3. Elige fecha sin hora -> pregunta hora con opciones numeradas
    const rFecha = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telConv,
      mensajeTexto: 'para mañana'
    });
    assert.equal(rFecha.citaCreada, null);
    assert.match(rFecha.respuestaBot, /A qué hora te gustaría/i);

    // 4. Elige opción numérica de hora -> muestra resumen y pide confirmación (sin guardar aún)
    const rHora = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telConv,
      mensajeTexto: '2'
    });
    assert.equal(rHora.citaCreada, null);
    assert.match(rHora.respuestaBot, /Ya tengo todos los datos de tu cita/i);
    assert.match(rHora.respuestaBot, /Angel Broce/i);

    // 5. Cambia la hora antes de confirmar -> actualiza resumen a 2:00 PM
    const rCambio = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telConv,
      mensajeTexto: 'Mejor a las 2 pm'
    });
    assert.equal(rCambio.citaCreada, null);
    assert.match(rCambio.respuestaBot, /2:00 PM \(14:00\)/i);

    // 6. Confirma explícitamente -> agenda en Cardiología a las 14:00 con Google Calendar + .ics
    const rFinal = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telConv,
      mensajeTexto: 'Sí, confírmala'
    });

    assert.ok(rFinal.citaCreada, 'Debe crear la cita tras confirmación explícita');
    assert.equal(rFinal.citaCreada?.especialidadId, 2);
    assert.match(rFinal.citaCreada?.fechaHoraInicio || '', /T14:00:00/);
    assert.match(rFinal.respuestaBot, /Cardiología/i);
    assert.match(rFinal.respuestaBot, /https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);

    const ics = GoogleCalendarService.generarArchivoICS({
      summary: 'Cita MedPulse',
      description: 'Prueba',
      startDateTime: rFinal.citaCreada!.fechaHoraInicio,
      endDateTime: rFinal.citaCreada!.fechaHoraFin,
      location: 'Consultorio 201'
    });
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /TRIGGER:-PT30M/);
  });
});
