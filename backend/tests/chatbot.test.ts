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
      mensajeTexto: 'Hola soy Luis Perez cedula 8-999-1234 quiero cita mañana a las 5'
    });

    assert.equal(respOcupada.citaCreada, null);
    assert.match(respOcupada.respuestaBot, /ocupado|llena|alternativas|elige/i);

    const respConfirmada = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telPrueba,
      mensajeTexto: '1'
    });

    assert.ok(respConfirmada.citaCreada, 'Debe crear cita al elegir una hora alternativa libre');
    assert.equal(respConfirmada.citaCreada?.estado, 'PENDIENTE');
    assert.equal(respConfirmada.citaCreada?.pacienteDocumento, '8-999-1234');
  });

  it('muestra días disponibles de Cardiología al consultar disponibilidad y agenda en Cardiología', async () => {
    const telCardio = '+507 6555-8822';
    ChatbotService.reiniciarConversacion(telCardio);

    const respDisp = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telCardio,
      mensajeTexto: 'Soy ange broce cedula 8-1011-2269 y quiero una cita para cardiología cuales tiene'
    });

    assert.equal(respDisp.citaCreada, null);
    assert.equal(respDisp.conversacion.especialidadSugeridaId, 2);
    assert.match(respDisp.respuestaBot, /Cardiología/i);
    assert.match(respDisp.respuestaBot, /Roberto Mendoza Valdivia/i);
    assert.match(respDisp.respuestaBot, /Próximos días con cupos libres/i);

    const respCita = await ChatbotService.procesarMensajeEntrante({
      telefonoRemitente: telCardio,
      mensajeTexto: 'Para mañana a las 10 am, soy Angel Broce, cédula 8-1020-1119'
    });

    assert.ok(respCita.citaCreada, 'Debe crear la cita en Cardiología');
    assert.equal(respCita.citaCreada?.especialidadId, 2);
    assert.match(respCita.respuestaBot, /Cardiología/i);
    assert.match(respCita.respuestaBot, /https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
    assert.match(respCita.respuestaBot, /ctz=America%2FPanama/);

    const ics = GoogleCalendarService.generarArchivoICS({
      summary: 'Cita MedPulse',
      description: 'Prueba',
      startDateTime: respCita.citaCreada!.fechaHoraInicio,
      endDateTime: respCita.citaCreada!.fechaHoraFin,
      location: 'Consultorio 201'
    });
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /BEGIN:VEVENT/);
    assert.match(ics, /TRIGGER:-PT30M/);
  });
});
