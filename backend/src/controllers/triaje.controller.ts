import { Request, Response } from 'express';
import { TriajeService } from '../services/triaje.service.js';
import { TriajeInputDTO } from '../types/index.js';
import { sanitizeText } from '../utils/security.js';

export class TriajeController {
  public static async evaluar(req: Request, res: Response) {
    try {
      const {
        pacienteId,
        motivoPrincipal,
        sintomas,
        duracionDias,
        temperatura,
        presionArterial,
        tieneDolorPecho,
        dificultadRespiratoria,
        perdidaConocimiento,
        alergiasConocidas
      } = req.body || {};

      const motivoClean = sanitizeText(motivoPrincipal, 500);
      if (!motivoClean || !/[a-zA-ZáéíóúÁÉÍÓÚñÑ]{3,}/.test(motivoClean)) {
        return res.status(400).json({
          ok: false,
          error: 'El campo "motivoPrincipal" es obligatorio y debe describir síntomas con texto válido.'
        });
      }

      let tempVal: number | undefined;
      if (temperatura !== undefined && temperatura !== '' && temperatura !== null) {
        tempVal = Number(temperatura);
        if (!Number.isFinite(tempVal) || tempVal < 34 || tempVal > 43) {
          return res.status(400).json({
            ok: false,
            error: 'La temperatura corporal debe estar entre 34.0°C y 43.0°C.'
          });
        }
      }

      let diasVal: number | undefined;
      if (duracionDias !== undefined && duracionDias !== '' && duracionDias !== null) {
        diasVal = Number(duracionDias);
        if (!Number.isFinite(diasVal) || diasVal < 0 || diasVal > 365) {
          return res.status(400).json({
            ok: false,
            error: 'La duración en días debe estar entre 0 y 365.'
          });
        }
      }

      const sintomasClean = Array.isArray(sintomas)
        ? sintomas.map((s) => sanitizeText(s, 120)).filter(Boolean)
        : (sintomas ? [sanitizeText(sintomas, 120)].filter(Boolean) : []);

      const input: TriajeInputDTO = {
        pacienteId,
        motivoPrincipal: motivoClean,
        sintomas: sintomasClean,
        duracionDias: diasVal,
        temperatura: tempVal,
        presionArterial: presionArterial ? sanitizeText(presionArterial, 20) : undefined,
        tieneDolorPecho: Boolean(tieneDolorPecho),
        dificultadRespiratoria: Boolean(dificultadRespiratoria),
        perdidaConocimiento: Boolean(perdidaConocimiento),
        alergiasConocidas: alergiasConocidas ? sanitizeText(alergiasConocidas, 250) : undefined
      };

      const resultado = await TriajeService.evaluarPaciente(input);

      return res.status(200).json({
        ok: true,
        message: 'Triaje clínico completado exitosamente.',
        data: resultado
      });
    } catch (error: any) {
      return res.status(500).json({
        ok: false,
        error: error.message || 'Error al procesar el triaje del paciente.'
      });
    }
  }
}
