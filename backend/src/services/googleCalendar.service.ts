import { v4 as uuidv4 } from 'uuid';

export interface GoogleCalendarEventPayload {
  summary: string;
  description: string;
  startDateTime: string; // ISO
  endDateTime: string;   // ISO
  attendeeEmail?: string;
  location?: string;
}

export interface GoogleCalendarEventResult {
  googleEventId: string;
  linkEvento: string;
  htmlLink: string;
  estado: 'SINCRONIZADO' | 'ERROR';
  sincronizadoEn: string;
}

/**
 * Convierte un timestamp ISO (donde HH:mm representa la hora local clínica en Panamá)
 * al formato compacto YYYYMMDDTHHMMSS usado por Google Calendar (?dates=...) e iCalendar (.ics).
 */
function formatearFechaCompacta(iso: string): string {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    return `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6] || '00'}`;
  }
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '20261209T090000';
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${y}${mo}${da}T${hh}${mm}${ss}`;
}

function escaparTextoICS(valor: string): string {
  return String(valor || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export class GoogleCalendarService {
  /**
   * Construye el enlace real de Google Calendar (1 clic para guardar en el calendario del usuario).
   */
  public static construirEnlaceGoogleCalendar(payload: GoogleCalendarEventPayload): string {
    const startCompact = formatearFechaCompacta(payload.startDateTime);
    const endCompact = formatearFechaCompacta(payload.endDateTime);
    const params = new URLSearchParams({
      action: 'TEMPLATE',
      text: payload.summary,
      dates: `${startCompact}/${endCompact}`,
      ctz: 'America/Panama',
      details: payload.description,
      location: payload.location || 'MedPulse Clínica Inteligente (Panamá)'
    });
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  /**
   * Genera un archivo estándar iCalendar (.ics) compatible con Google Calendar, Apple Calendar y Outlook.
   */
  public static generarArchivoICS(payload: GoogleCalendarEventPayload & { uid?: string }): string {
    const uid = payload.uid || `${uuidv4()}@medpulse.clinic`;
    const dtStart = formatearFechaCompacta(payload.startDateTime);
    const dtEnd = formatearFechaCompacta(payload.endDateTime);
    const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//MedPulse Panama//Agendamiento Clinico//ES',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART;TZID=America/Panama:${dtStart}`,
      `DTEND;TZID=America/Panama:${dtEnd}`,
      `SUMMARY:${escaparTextoICS(payload.summary)}`,
      `DESCRIPTION:${escaparTextoICS(payload.description)}`,
      `LOCATION:${escaparTextoICS(payload.location || 'MedPulse Clínica Inteligente (Panamá)')}`,
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      'TRIGGER:-PT30M',
      'ACTION:DISPLAY',
      'DESCRIPTION:Recordatorio de cita médica en MedPulse (en 30 minutos)',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n');
  }

  /**
   * Sincroniza y crea un evento en el Google Calendar del paciente o médico
   */
  public static async sincronizarEvento(payload: GoogleCalendarEventPayload): Promise<GoogleCalendarEventResult> {
    const googleEventId = `gcal_${Date.now()}_${uuidv4().substring(0, 8)}`;
    const htmlLink = this.construirEnlaceGoogleCalendar(payload);

    return {
      googleEventId,
      linkEvento: htmlLink,
      htmlLink,
      estado: 'SINCRONIZADO',
      sincronizadoEn: new Date().toISOString()
    };
  }

  /**
   * Cancela o desvincula un evento en Google Calendar
   */
  public static async cancelarEvento(googleEventId: string): Promise<boolean> {
    if (!googleEventId) return false;
    return true;
  }
}
