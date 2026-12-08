import { v4 as uuidv4 } from 'uuid';
import { TriajeInputDTO, TriajeResultadoDTO, NivelTriaje } from '../types/index.js';

function normalizarTextoClinico(texto: string): string {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function extraerTemperaturaDesdeTexto(textoNorm: string): number | undefined {
  const m = textoNorm.match(/(?:fiebre\s*(?:de)?|temperatura\s*(?:de)?|temp(?:eratura)?\.?\s*[:=]?\s*)?\b(3[5-9](?:[.,]\d)?|4[0-2](?:[.,]\d)?)\s*(?:°\s*c|°|grados?)?\b/i);
  if (m && m[1]) {
    const val = Number(m[1].replace(',', '.'));
    if (Number.isFinite(val) && val >= 35 && val <= 43) {
      return val;
    }
  }
  if (/\b(?:fiebre alta|mucha fiebre|fiebre fuerte)\b/.test(textoNorm)) {
    return 38.8;
  }
  return undefined;
}

function extraerDuracionDiasDesdeTexto(textoNorm: string): number | undefined {
  const mDias = textoNorm.match(/\b(?:desde\s+hace|hace|llevo|con|por|durante)\s+(\d{1,2})\s+dias?\b/);
  if (mDias && mDias[1]) {
    return Number(mDias[1]);
  }
  const mSem = textoNorm.match(/\b(?:desde\s+hace|hace|llevo|con|por)\s+(\d{1,2})\s+semanas?\b/);
  if (mSem && mSem[1]) {
    return Number(mSem[1]) * 7;
  }
  return undefined;
}

export class TriajeService {
  /**
   * Evalúa la sintomatología del paciente y genera una clasificación clínica
   * con nivel de urgencia y sugerencia de especialidad médica.
   */
  public static async evaluarPaciente(input: TriajeInputDTO): Promise<TriajeResultadoDTO> {
    const rawCombinado = `${(input.sintomas || []).join(' ')} ${input.motivoPrincipal || ''}`;
    const sintomasNorm = normalizarTextoClinico(rawCombinado);

    const tempDetectada = input.temperatura ?? extraerTemperaturaDesdeTexto(sintomasNorm);
    const diasDetectados = input.duracionDias ?? extraerDuracionDiasDesdeTexto(sintomasNorm);

    let nivel: NivelTriaje = 'LEVE';
    let color: 'verde' | 'amarillo' | 'rojo' = 'verde';
    let prioridad = 'Consulta ambulatoria estándar (Prioridad 3)';
    let especialidadId = 1; // Medicina General por defecto
    let especialidadNombre = 'Medicina General';
    let requiereInmediata = false;
    const recomendaciones: string[] = [];

    const esCardio =
      /\b(palpitacion(?:es)?|hipertension|presion alta|taquicardia|arritmia|corazon|pecho)\b/.test(sintomasNorm);
    const esPediatrico =
      /\b(bebe|nino|nina|lactante|infante|pediatr|mi hijo|mi hija)\b/.test(sintomasNorm);
    const esTrauma =
      /\b(fractura|esguince|golpe fuerte|rodilla|tobillo|hueso|columna|luxacion)\b/.test(sintomasNorm);
    const esGineco =
      /\b(embarazo|embarazada|ginecolog|menstruacion)\b/.test(sintomasNorm);
    const esDermatologico =
      /\b(erupcion|mancha|picazon|piel|sarpullido|roncha|acne|dermatolog)\b/.test(sintomasNorm);
    const esOftalmo =
      /\b(vision borrosa|ojo rojo|oftalmolog|conjuntivitis|vista)\b/.test(sintomasNorm);

    const detectarEspecialidadBase = () => {
      if (esCardio) return { id: 2, nombre: 'Cardiología' };
      if (esPediatrico) return { id: 3, nombre: 'Pediatría' };
      if (esDermatologico) return { id: 6, nombre: 'Dermatología' };
      if (esTrauma) return { id: 4, nombre: 'Traumatología y Ortopedia' };
      if (esGineco) return { id: 5, nombre: 'Ginecología y Obstetricia' };
      if (esOftalmo) return { id: 7, nombre: 'Oftalmología' };
      return { id: 1, nombre: 'Medicina General' };
    };

    // 1. Evaluación de signos de alarma roja (Urgente / Emergencia)
    const tieneAlarmaRojaTexto =
      /\b(dolor de pecho|me duele el pecho|opresion en el pecho|dolor toracico|falta de aire|no puedo respirar|me ahogo|dificultad para respirar|dificultad respiratoria|desmayo|perdi el conocimiento|perdida de conocimiento|convulsion|hemorragia|sangrado abundante)\b/.test(
        sintomasNorm
      );

    const signosRojos = [
      Boolean(input.tieneDolorPecho),
      Boolean(input.dificultadRespiratoria),
      Boolean(input.perdidaConocimiento),
      tieneAlarmaRojaTexto
    ];

    if (signosRojos.some(Boolean)) {
      nivel = 'URGENTE';
      color = 'rojo';
      prioridad = 'Atención Inmediata o Urgencias Hospitalarias (Prioridad 1)';
      requiereInmediata = true;
      recomendaciones.push('Debe acudir inmediatamente a la sala de emergencias más cercana o llamar al 911.');
      recomendaciones.push('Evite realizar esfuerzos físicos y manténgase en reposo con compañía.');

      if (sintomasNorm.includes('pecho') || input.tieneDolorPecho) {
        especialidadId = 2;
        especialidadNombre = 'Cardiología de Urgencia';
      }
    } else {
      // 2. Evaluación de signos moderados (Prioridad 2)
      const temperaturaAlta = tempDetectada !== undefined && tempDetectada >= 38.5;
      const duracionProlongada = diasDetectados !== undefined && diasDetectados >= 5;
      const espSugerida = detectarEspecialidadBase();

      if (temperaturaAlta || duracionProlongada || esCardio) {
        nivel = 'MODERADO';
        color = 'amarillo';
        prioridad = 'Consulta Prioritaria en menos de 24-48 horas (Prioridad 2)';
        recomendaciones.push('Agendar cita prioritaria para evaluación presencial.');
        recomendaciones.push('Monitorear signos vitales y mantener adecuada hidratación.');
        especialidadId = espSugerida.id;
        especialidadNombre = espSugerida.nombre;
      } else {
        // 3. Nivel Leve (Prioridad 3)
        nivel = 'LEVE';
        color = 'verde';
        prioridad = 'Consulta Médica General Programada (Prioridad 3)';
        recomendaciones.push('Puede agendar cita regular según disponibilidad en el calendario.');
        recomendaciones.push('Si los síntomas empeoran o presenta fiebre superior a 38.5°C, acuda a urgencias.');
        especialidadId = espSugerida.id;
        especialidadNombre = espSugerida.nombre;
      }
    }

    const resumen = `Paciente evaluado con motivo principal: "${input.motivoPrincipal}". Clasificación clínica: ${nivel}. Especialidad orientada: ${especialidadNombre}.`;

    return {
      triajeId: uuidv4(),
      nivelTriaje: nivel,
      colorAlerta: color,
      prioridadAtencion: prioridad,
      resumenClinico: resumen,
      especialidadSugeridaId: especialidadId,
      especialidadNombre,
      requiereAtencionInmediata: requiereInmediata,
      recomendaciones,
      fechaEvaluacion: new Date().toISOString()
    };
  }
}
