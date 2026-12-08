import { Request, Response } from 'express';
import { pool } from '../config/db.js';
import {
  hashPassword,
  isUuid,
  isValidColegiatura,
  isValidEmail,
  isValidFloor,
  isValidPersonName,
  isValidPhone,
  isValidRoomName,
  isValidSedeName,
  isValidSpecialtyName,
  sanitizeText
} from '../utils/security.js';
import { CitasController } from './citas.controller.js';

function toMinutes(hhmm: string): number {
  const parts = String(hhmm || '').split(':');
  if (parts.length < 2) return NaN;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return NaN;
  return h * 60 + m;
}

function parseBool(val: unknown, fallback = true): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === 'true' || low === '1' || low === 'si' || low === 'sí') return true;
    if (low === 'false' || low === '0' || low === 'no') return false;
  }
  return fallback;
}

function slugifyEmailPart(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 28) || 'especialista';
}

/**
 * Desactiva automáticamente especialidades que quedaron sin médicos activos asignados.
 */
async function desactivarEspecialidadesHuerfanas(clientOrPool: typeof pool | any): Promise<void> {
  await clientOrPool.query(`
    UPDATE public.especialidades e
    SET esta_activa = FALSE
    WHERE e.esta_activa = TRUE
      AND NOT EXISTS (
        SELECT 1
        FROM public.medicos_especialidades me
        INNER JOIN public.medicos m ON m.id = me.medico_id AND m.esta_activo = TRUE
        WHERE me.especialidad_id = e.id
      )
  `);
}

export class CatalogosController {
  public static async listar(req: Request, res: Response) {
    return CitasController.getCatalogos(req, res);
  }

  // ==================== HORARIOS MÉDICOS ====================
  public static async crearHorario(req: Request, res: Response) {
    try {
      const medicoId = sanitizeText(req.body?.medico_id, 60);
      const consultorioId = req.body?.consultorio_id ? Number(req.body.consultorio_id) : null;
      const diaSemana = Number(req.body?.dia_semana);
      const horaInicio = sanitizeText(req.body?.hora_inicio, 8).slice(0, 5);
      const horaFin = sanitizeText(req.body?.hora_fin, 8).slice(0, 5);
      const duracionMin = Number(req.body?.duracion_cita_min ?? 30);
      const estaActivo = parseBool(req.body?.esta_activo, true);

      if (!isUuid(medicoId)) {
        return res.status(400).json({ ok: false, error: 'medico_id inválido.' });
      }
      if (!Number.isInteger(diaSemana) || diaSemana < 0 || diaSemana > 6) {
        return res.status(400).json({ ok: false, error: 'dia_semana debe estar entre 0 (Domingo) y 6 (Sábado).' });
      }
      const mIni = toMinutes(horaInicio);
      const mFin = toMinutes(horaFin);
      if (Number.isNaN(mIni) || Number.isNaN(mFin) || mFin <= mIni) {
        return res.status(400).json({ ok: false, error: 'La hora de fin debe ser posterior a la hora de inicio.' });
      }
      if (!Number.isFinite(duracionMin) || duracionMin < 10 || duracionMin > 180) {
        return res.status(400).json({ ok: false, error: 'La duración de consulta debe estar entre 10 y 180 minutos.' });
      }

      const result = await pool.query(
        `INSERT INTO public.horarios_medicos (medico_id, consultorio_id, dia_semana, hora_inicio, hora_fin, duracion_cita_min, esta_activo)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [medicoId, consultorioId, diaSemana, horaInicio, horaFin, Math.round(duracionMin), estaActivo]
      );

      return res.status(201).json({
        ok: true,
        message: 'Horario médico creado y sincronizado en Supabase.',
        data: result.rows[0]
      });
    } catch (error: any) {
      return res.status(500).json({ ok: false, error: error.message || 'Error al crear horario.' });
    }
  }

  public static async actualizarHorario(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: 'ID de horario inválido.' });
      }

      const existing = await pool.query('SELECT * FROM public.horarios_medicos WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ ok: false, error: 'Horario médico no encontrado.' });
      }
      const cur = existing.rows[0];

      const medicoId = req.body?.medico_id ? sanitizeText(req.body.medico_id, 60) : String(cur.medico_id);
      const consultorioId =
        req.body?.consultorio_id !== undefined && req.body?.consultorio_id !== ''
          ? Number(req.body.consultorio_id)
          : cur.consultorio_id;
      const diaSemana = req.body?.dia_semana !== undefined ? Number(req.body.dia_semana) : Number(cur.dia_semana);
      const horaInicio = req.body?.hora_inicio
        ? sanitizeText(req.body.hora_inicio, 8).slice(0, 5)
        : String(cur.hora_inicio).slice(0, 5);
      const horaFin = req.body?.hora_fin
        ? sanitizeText(req.body.hora_fin, 8).slice(0, 5)
        : String(cur.hora_fin).slice(0, 5);
      const duracionMin =
        req.body?.duracion_cita_min !== undefined
          ? Number(req.body.duracion_cita_min)
          : Number(cur.duracion_cita_min);
      const estaActivo =
        req.body?.esta_activo !== undefined ? parseBool(req.body.esta_activo, Boolean(cur.esta_activo)) : Boolean(cur.esta_activo);

      if (!isUuid(medicoId)) {
        return res.status(400).json({ ok: false, error: 'medico_id inválido.' });
      }
      if (!Number.isInteger(diaSemana) || diaSemana < 0 || diaSemana > 6) {
        return res.status(400).json({ ok: false, error: 'dia_semana inválido.' });
      }
      const mIni = toMinutes(horaInicio);
      const mFin = toMinutes(horaFin);
      if (Number.isNaN(mIni) || Number.isNaN(mFin) || mFin <= mIni) {
        return res.status(400).json({ ok: false, error: 'La hora de fin debe ser posterior a la hora de inicio.' });
      }
      if (!Number.isFinite(duracionMin) || duracionMin < 10 || duracionMin > 180) {
        return res.status(400).json({ ok: false, error: 'La duración debe estar entre 10 y 180 minutos.' });
      }

      const upd = await pool.query(
        `UPDATE public.horarios_medicos
         SET medico_id = $1, consultorio_id = $2, dia_semana = $3, hora_inicio = $4,
             hora_fin = $5, duracion_cita_min = $6, esta_activo = $7
         WHERE id = $8
         RETURNING *`,
        [medicoId, consultorioId, diaSemana, horaInicio, horaFin, Math.round(duracionMin), estaActivo, id]
      );

      return res.json({
        ok: true,
        message: `Horario #${id} actualizado (${Math.round(duracionMin)} min) en Supabase.`,
        data: upd.rows[0]
      });
    } catch (error: any) {
      return res.status(500).json({ ok: false, error: error.message || 'Error al actualizar horario.' });
    }
  }

  public static async eliminarHorario(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: 'ID de horario inválido.' });
      }
      const del = await pool.query('DELETE FROM public.horarios_medicos WHERE id = $1 RETURNING id', [id]);
      if (del.rowCount === 0) {
        return res.status(404).json({ ok: false, error: 'Horario médico no encontrado.' });
      }
      return res.json({ ok: true, message: 'Horario eliminado de Supabase.' });
    } catch (error: any) {
      return res.status(500).json({ ok: false, error: error.message || 'Error al eliminar horario.' });
    }
  }

  // ==================== ESPECIALIDADES ====================
  public static async crearEspecialidad(req: Request, res: Response) {
    try {
      const nombre = sanitizeText(req.body?.nombre, 100);
      const descripcion = sanitizeText(req.body?.descripcion, 600);
      const duracion = Number(req.body?.duracion_estimada_min ?? 30);
      const estaActiva = parseBool(req.body?.esta_activa, false);

      if (!nombre) {
        return res.status(400).json({ ok: false, error: 'El nombre de la especialidad es obligatorio.' });
      }
      if (!isValidSpecialtyName(nombre)) {
        return res.status(400).json({ ok: false, error: 'El nombre de la especialidad solo debe contener letras y espacios.' });
      }
      if (!Number.isInteger(duracion) || duracion < 10 || duracion > 180) {
        return res.status(400).json({ ok: false, error: 'La duración estimada debe ser un número entero entre 10 y 180 minutos.' });
      }
      if (estaActiva) {
        return res.status(400).json({
          ok: false,
          error: 'No puedes activar una especialidad nueva hasta agregar o asignar al menos un médico de la misma.'
        });
      }

      const ins = await pool.query(
        `INSERT INTO public.especialidades (nombre, descripcion, duracion_estimada_min, esta_activa)
         VALUES ($1, $2, $3, FALSE)
         RETURNING *, 0::int AS medicos_count`,
        [nombre, descripcion || null, Math.round(duracion)]
      );

      return res.status(201).json({
        ok: true,
        message: 'Especialidad creada como INACTIVA en Supabase (asigna un médico para poder activarla).',
        data: ins.rows[0]
      });
    } catch (error: any) {
      if (error?.code === '23505') {
        return res.status(409).json({ ok: false, error: 'Ya existe una especialidad con ese nombre.' });
      }
      return res.status(500).json({ ok: false, error: error.message || 'Error al crear especialidad.' });
    }
  }

  public static async actualizarEspecialidad(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: 'ID de especialidad inválido.' });
      }

      const existing = await pool.query('SELECT * FROM public.especialidades WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ ok: false, error: 'Especialidad no encontrada.' });
      }
      const cur = existing.rows[0];

      const nombre = req.body?.nombre !== undefined ? sanitizeText(req.body.nombre, 100) : String(cur.nombre);
      const descripcion =
        req.body?.descripcion !== undefined ? sanitizeText(req.body.descripcion, 600) : cur.descripcion;
      const duracion =
        req.body?.duracion_estimada_min !== undefined
          ? Number(req.body.duracion_estimada_min)
          : Number(cur.duracion_estimada_min);
      const nextActive =
        req.body?.esta_activa !== undefined ? parseBool(req.body.esta_activa, Boolean(cur.esta_activa)) : Boolean(cur.esta_activa);

      if (!nombre) {
        return res.status(400).json({ ok: false, error: 'El nombre de la especialidad es obligatorio.' });
      }
      if (!isValidSpecialtyName(nombre)) {
        return res.status(400).json({ ok: false, error: 'El nombre de la especialidad solo debe contener letras y espacios.' });
      }
      if (!Number.isInteger(duracion) || duracion < 10 || duracion > 180) {
        return res.status(400).json({ ok: false, error: 'La duración estimada debe ser un número entero entre 10 y 180 minutos.' });
      }

      const countRes = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM public.medicos_especialidades me
         INNER JOIN public.medicos m ON m.id = me.medico_id AND m.esta_activo = TRUE
         WHERE me.especialidad_id = $1`,
        [id]
      );
      const medicosCount = Number(countRes.rows[0]?.total || 0);

      if (nextActive && medicosCount === 0) {
        return res.status(400).json({
          ok: false,
          error: 'No se puede activar esta especialidad hasta que se agregue al menos un médico activo de la misma.'
        });
      }

      const durRounded = Math.round(duracion);
      const upd = await pool.query(
        `UPDATE public.especialidades
         SET nombre = $1, descripcion = $2, duracion_estimada_min = $3, esta_activa = $4
         WHERE id = $5
         RETURNING *`,
        [nombre, descripcion || null, durRounded, nextActive, id]
      );

      // Si cambió duración base, propagar a horarios de médicos cuya especialidad principal es esta
      if (req.body?.propagarDuracion !== false && durRounded !== Number(cur.duracion_estimada_min)) {
        await pool.query(
          `UPDATE public.horarios_medicos
           SET duracion_cita_min = $1
           WHERE medico_id IN (
             SELECT medico_id FROM public.medicos_especialidades
             WHERE especialidad_id = $2 AND es_principal = TRUE
           )`,
          [durRounded, id]
        );
      }

      return res.json({
        ok: true,
        message: 'Especialidad actualizada y sincronizada en Supabase.',
        data: { ...upd.rows[0], medicos_count: medicosCount }
      });
    } catch (error: any) {
      if (error?.code === '23505') {
        return res.status(409).json({ ok: false, error: 'Ya existe otra especialidad con ese nombre.' });
      }
      return res.status(500).json({ ok: false, error: error.message || 'Error al actualizar especialidad.' });
    }
  }

  // ==================== CONSULTORIOS ====================
  public static async crearConsultorio(req: Request, res: Response) {
    try {
      const nombre = sanitizeText(req.body?.nombre, 50);
      const piso = sanitizeText(req.body?.piso || '1', 20);
      const sede = sanitizeText(req.body?.sede || 'Sede Central', 100);
      const descripcion = sanitizeText(req.body?.descripcion, 400);
      const estaActivo = parseBool(req.body?.esta_activo, true);

      if (!nombre || !isValidRoomName(nombre)) {
        return res.status(400).json({ ok: false, error: 'El nombre del consultorio solo debe contener letras, números, espacios o guiones.' });
      }
      if (!isValidFloor(piso)) {
        return res.status(400).json({ ok: false, error: 'Selecciona un piso válido (Planta Baja, Piso 1..20 o Sótano 1..5).' });
      }
      if (!isValidSedeName(sede)) {
        return res.status(400).json({ ok: false, error: 'La sede clínica solo debe contener letras y espacios.' });
      }

      const ins = await pool.query(
        `INSERT INTO public.consultorios (nombre, piso, sede, descripcion, esta_activo)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [nombre, piso, sede, descripcion || null, estaActivo]
      );

      return res.status(201).json({
        ok: true,
        message: 'Consultorio registrado en Supabase.',
        data: ins.rows[0]
      });
    } catch (error: any) {
      if (error?.code === '23505') {
        return res.status(409).json({ ok: false, error: 'Ya existe un consultorio con ese nombre en esta sede.' });
      }
      return res.status(500).json({ ok: false, error: error.message || 'Error al crear consultorio.' });
    }
  }

  public static async actualizarConsultorio(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: 'ID de consultorio inválido.' });
      }

      const existing = await pool.query('SELECT * FROM public.consultorios WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ ok: false, error: 'Consultorio no encontrado.' });
      }
      const cur = existing.rows[0];

      const nombre = req.body?.nombre !== undefined ? sanitizeText(req.body.nombre, 50) : String(cur.nombre);
      const piso = req.body?.piso !== undefined ? sanitizeText(req.body.piso, 20) : String(cur.piso);
      const sede = req.body?.sede !== undefined ? sanitizeText(req.body.sede, 100) : String(cur.sede);
      const descripcion =
        req.body?.descripcion !== undefined ? sanitizeText(req.body.descripcion, 400) : cur.descripcion;
      const estaActivo =
        req.body?.esta_activo !== undefined ? parseBool(req.body.esta_activo, Boolean(cur.esta_activo)) : Boolean(cur.esta_activo);

      if (!nombre || !isValidRoomName(nombre)) {
        return res.status(400).json({ ok: false, error: 'El nombre del consultorio solo debe contener letras, números, espacios o guiones.' });
      }
      if (req.body?.piso !== undefined && !isValidFloor(piso)) {
        return res.status(400).json({ ok: false, error: 'Selecciona un piso válido (Planta Baja, Piso 1..20 o Sótano 1..5).' });
      }
      if (!isValidSedeName(sede)) {
        return res.status(400).json({ ok: false, error: 'La sede clínica solo debe contener letras y espacios.' });
      }

      const upd = await pool.query(
        `UPDATE public.consultorios
         SET nombre = $1, piso = $2, sede = $3, descripcion = $4, esta_activo = $5
         WHERE id = $6
         RETURNING *`,
        [nombre, piso, sede, descripcion || null, estaActivo, id]
      );

      return res.json({
        ok: true,
        message: 'Consultorio actualizado en Supabase.',
        data: upd.rows[0]
      });
    } catch (error: any) {
      if (error?.code === '23505') {
        return res.status(409).json({ ok: false, error: 'Ya existe otro consultorio con ese nombre en esa sede.' });
      }
      return res.status(500).json({ ok: false, error: error.message || 'Error al actualizar consultorio.' });
    }
  }

  // ==================== MÉDICOS ====================
  public static async crearMedico(req: Request, res: Response) {
    const nombres = sanitizeText(req.body?.nombres, 100);
    const apellidos = sanitizeText(req.body?.apellidos, 100);
    const cmp = sanitizeText(req.body?.numero_colegiatura, 50);
    const telefono = sanitizeText(req.body?.telefono || '+507 6300-2200', 25);
    const biografia = sanitizeText(
      req.body?.biografia || 'Especialista clínico acreditado en MedPulse Panamá.',
      600
    );
    const tarifa = Number(req.body?.tarifa_consulta ?? 100);
    const especialidadId = Number(req.body?.especialidad_id);
    const consultorioId = req.body?.consultorio_id ? Number(req.body.consultorio_id) : null;
    const rawEmail = sanitizeText(req.body?.email, 200).toLowerCase();
    const horaInicio = sanitizeText(req.body?.hora_inicio || '08:00', 8).slice(0, 5);
    const horaFin = sanitizeText(req.body?.hora_fin || '17:00', 8).slice(0, 5);
    const activarEspecialidad = parseBool(req.body?.activar_especialidad, true);

    if (!nombres || !apellidos || !cmp || !Number.isInteger(especialidadId) || especialidadId <= 0) {
      return res.status(400).json({
        ok: false,
        error: 'Campos requeridos: nombres, apellidos, numero_colegiatura y especialidad_id.'
      });
    }
    if (!isValidPersonName(nombres) || !isValidPersonName(apellidos)) {
      return res.status(400).json({ ok: false, error: 'Nombres y apellidos del médico solo deben contener letras y espacios.' });
    }
    if (!isValidColegiatura(cmp)) {
      return res.status(400).json({ ok: false, error: 'La colegiatura (CMP) solo acepta letras, números y guiones (ej. CMP-45892).' });
    }
    if (!isValidPhone(telefono)) {
      return res.status(400).json({ ok: false, error: 'El teléfono del médico debe contener solo números, espacios, guiones o + (7-15 dígitos).' });
    }
    if (!Number.isFinite(tarifa) || tarifa < 1 || tarifa > 9999.99) {
      return res.status(400).json({ ok: false, error: 'La tarifa de consulta debe estar entre $1 y $9,999.99.' });
    }
    if (rawEmail && !isValidEmail(rawEmail)) {
      return res.status(400).json({ ok: false, error: 'El correo electrónico de acceso del médico no tiene un formato válido.' });
    }

    const email =
      rawEmail && rawEmail.includes('@')
        ? rawEmail
        : `dr.${slugifyEmailPart(apellidos)}.${Date.now().toString().slice(-4)}@medpulse.clinic`;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const espCheck = await client.query(
        'SELECT id, duracion_estimada_min FROM public.especialidades WHERE id = $1 LIMIT 1',
        [especialidadId]
      );
      if (espCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: 'La especialidad seleccionada no existe.' });
      }

      const passwordHash = hashPassword('MedPulse2026!');
      const uRes = await client.query(
        `INSERT INTO public.usuarios (email, password_hash, rol_id, esta_activo)
         VALUES ($1, $2, 'MEDICO', TRUE)
         RETURNING id, email`,
        [email, passwordHash]
      );
      const medicoId = uRes.rows[0].id;

      const mRes = await client.query(
        `INSERT INTO public.medicos (id, numero_colegiatura, nombres, apellidos, telefono, biografia, tarifa_consulta, esta_activo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
         RETURNING *`,
        [medicoId, cmp, nombres, apellidos, telefono, biografia, tarifa]
      );

      await client.query(
        `INSERT INTO public.medicos_especialidades (medico_id, especialidad_id, es_principal)
         VALUES ($1, $2, TRUE)`,
        [medicoId, especialidadId]
      );

      if (activarEspecialidad) {
        await client.query('UPDATE public.especialidades SET esta_activa = TRUE WHERE id = $1', [especialidadId]);
      }

      let finalConsultorioId = consultorioId;
      if (!finalConsultorioId) {
        const roomRes = await client.query('SELECT id FROM public.consultorios WHERE esta_activo = TRUE ORDER BY id ASC LIMIT 1');
        finalConsultorioId = roomRes.rows[0]?.id ? Number(roomRes.rows[0].id) : null;
      }

      const durMin = req.body?.duracion_cita_min
        ? Math.max(10, Math.min(180, Math.round(Number(req.body.duracion_cita_min))))
        : Number(espCheck.rows[0].duracion_estimada_min || 30);

      for (const dia of [1, 2, 3, 4, 5]) {
        await client.query(
          `INSERT INTO public.horarios_medicos (medico_id, consultorio_id, dia_semana, hora_inicio, hora_fin, duracion_cita_min, esta_activo)
           VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
          [medicoId, finalConsultorioId, dia, horaInicio, horaFin, durMin]
        );
      }

      await client.query('COMMIT');

      return res.status(201).json({
        ok: true,
        message: `Dr(a). ${nombres} ${apellidos} registrado en Supabase con su horario base (${durMin} min).`,
        data: {
          ...mRes.rows[0],
          email: uRes.rows[0].email,
          especialidad_id: especialidadId,
          consultorio_id: finalConsultorioId
        }
      });
    } catch (error: any) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') {
        return res.status(409).json({
          ok: false,
          error: 'Ya existe un médico con ese correo electrónico o número de colegiatura.'
        });
      }
      return res.status(500).json({ ok: false, error: error.message || 'Error al registrar médico en Supabase.' });
    } finally {
      client.release();
    }
  }

  public static async actualizarMedico(req: Request, res: Response) {
    const id = sanitizeText(req.params.id, 60);
    if (!isUuid(id)) {
      return res.status(400).json({ ok: false, error: 'ID de médico inválido.' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await client.query('SELECT * FROM public.medicos WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ ok: false, error: 'Médico no encontrado.' });
      }
      const cur = existing.rows[0];

      const nombres = req.body?.nombres !== undefined ? sanitizeText(req.body.nombres, 100) : String(cur.nombres);
      const apellidos = req.body?.apellidos !== undefined ? sanitizeText(req.body.apellidos, 100) : String(cur.apellidos);
      const cmp =
        req.body?.numero_colegiatura !== undefined
          ? sanitizeText(req.body.numero_colegiatura, 50)
          : String(cur.numero_colegiatura);
      const telefono = req.body?.telefono !== undefined ? sanitizeText(req.body.telefono, 25) : cur.telefono;
      const biografia = req.body?.biografia !== undefined ? sanitizeText(req.body.biografia, 600) : cur.biografia;
      const tarifa =
        req.body?.tarifa_consulta !== undefined ? Number(req.body.tarifa_consulta) : Number(cur.tarifa_consulta);
      const estaActivo =
        req.body?.esta_activo !== undefined ? parseBool(req.body.esta_activo, Boolean(cur.esta_activo)) : Boolean(cur.esta_activo);

      if (!nombres || !apellidos || !cmp) {
        await client.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: 'Nombres, apellidos y colegiatura son obligatorios.' });
      }
      if (!isValidPersonName(nombres) || !isValidPersonName(apellidos)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: 'Nombres y apellidos solo deben contener letras y espacios.' });
      }
      if (!isValidColegiatura(cmp)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: 'La colegiatura (CMP) solo acepta letras, números y guiones.' });
      }
      if (telefono && !isValidPhone(telefono)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: 'Formato de teléfono inválido.' });
      }
      if (!Number.isFinite(tarifa) || tarifa < 1 || tarifa > 9999.99) {
        await client.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: 'La tarifa de consulta debe estar entre $1 y $9,999.99.' });
      }

      const upd = await client.query(
        `UPDATE public.medicos
         SET nombres = $1, apellidos = $2, numero_colegiatura = $3, telefono = $4,
             biografia = $5, tarifa_consulta = $6, esta_activo = $7
         WHERE id = $8
         RETURNING *`,
        [nombres, apellidos, cmp, telefono, biografia, tarifa, estaActivo, id]
      );

      if (req.body?.especialidad_id !== undefined && Number(req.body.especialidad_id) > 0) {
        const espId = Number(req.body.especialidad_id);
        await client.query('DELETE FROM public.medicos_especialidades WHERE medico_id = $1 AND es_principal = TRUE', [id]);
        await client.query(
          `INSERT INTO public.medicos_especialidades (medico_id, especialidad_id, es_principal)
           VALUES ($1, $2, TRUE)
           ON CONFLICT (medico_id, especialidad_id) DO UPDATE SET es_principal = TRUE`,
          [id, espId]
        );
        if (estaActivo && parseBool(req.body?.activar_especialidad, true)) {
          await client.query('UPDATE public.especialidades SET esta_activa = TRUE WHERE id = $1', [espId]);
        }
      }

      await desactivarEspecialidadesHuerfanas(client);

      if (req.body?.consultorio_id !== undefined && Number(req.body.consultorio_id) > 0) {
        const roomId = Number(req.body.consultorio_id);
        const hUpd = await client.query(
          'UPDATE public.horarios_medicos SET consultorio_id = $1 WHERE medico_id = $2',
          [roomId, id]
        );
        if ((hUpd.rowCount || 0) === 0) {
          for (const dia of [1, 2, 3, 4, 5]) {
            await client.query(
              `INSERT INTO public.horarios_medicos (medico_id, consultorio_id, dia_semana, hora_inicio, hora_fin, duracion_cita_min, esta_activo)
               VALUES ($1, $2, $3, '08:00', '17:00', 30, TRUE)`,
              [id, roomId, dia]
            );
          }
        }
      }

      await client.query('COMMIT');

      return res.json({
        ok: true,
        message: `Ficha del Dr(a). ${nombres} ${apellidos} actualizada en Supabase.`,
        data: upd.rows[0]
      });
    } catch (error: any) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') {
        return res.status(409).json({ ok: false, error: 'Número de colegiatura duplicado.' });
      }
      return res.status(500).json({ ok: false, error: error.message || 'Error al actualizar médico.' });
    } finally {
      client.release();
    }
  }
}
