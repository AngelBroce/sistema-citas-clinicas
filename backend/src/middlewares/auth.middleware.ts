import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { pool } from '../config/db.js';
import { config } from '../config/env.js';
import { RolId } from '../types/index.js';
import { isUuid } from '../utils/security.js';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  rol: RolId;
  sid?: string;
  iat: number;
  exp: number;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthTokenPayload;
    }
  }
}

const DEFAULT_TTL_SECONDS = 60 * 60 * 12; // 12 horas
const SESSION_REPLACED_MSG =
  'Tu sesión fue cerrada porque se inició sesión con esta cuenta en otro dispositivo o navegador.';

const SESIONES_ACTIVAS_MEMORIA = new Map<string, { sid: string; updatedAt: number }>();
const SESIONES_REVOCADAS_MEMORIA = new Set<string>();

function isDbEnabled(): boolean {
  return process.env.DISABLE_DB !== 'true' && process.env.NODE_ENV !== 'test' && Boolean(config.databaseUrl);
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

/**
 * Registra la única sesión activa permitida para un usuario, invalidando sesiones anteriores.
 */
export async function registrarSesionActiva(userId: string, sid: string): Promise<{ reemplazoAnterior: boolean }> {
  const prevMem = SESIONES_ACTIVAS_MEMORIA.get(userId);
  let reemplazoAnterior = Boolean(prevMem && prevMem.sid !== sid && Date.now() - prevMem.updatedAt < DEFAULT_TTL_SECONDS * 1000);
  if (prevMem && prevMem.sid !== sid) {
    SESIONES_REVOCADAS_MEMORIA.add(prevMem.sid);
  }
  SESIONES_ACTIVAS_MEMORIA.set(userId, { sid, updatedAt: Date.now() });

  if (isDbEnabled() && isUuid(userId)) {
    try {
      const existing = await pool.query(
        'SELECT sesion_activa_id, sesion_actualizada_en FROM public.usuarios WHERE id = $1 LIMIT 1',
        [userId]
      );
      if (existing.rows.length > 0) {
        const prevDbSid = existing.rows[0].sesion_activa_id as string | null;
        const prevUpdatedAt = existing.rows[0].sesion_actualizada_en
          ? new Date(existing.rows[0].sesion_actualizada_en).getTime()
          : 0;
        if (prevDbSid && prevDbSid !== sid && prevUpdatedAt && Date.now() - prevUpdatedAt < DEFAULT_TTL_SECONDS * 1000) {
          reemplazoAnterior = true;
        }
        if (prevDbSid && prevDbSid !== sid) {
          SESIONES_REVOCADAS_MEMORIA.add(prevDbSid);
        }
      }
      await pool.query(
        'UPDATE public.usuarios SET sesion_activa_id = $1, sesion_actualizada_en = CURRENT_TIMESTAMP WHERE id = $2',
        [sid, userId]
      );
    } catch (err: any) {
      console.warn('No se pudo persistir sesion_activa_id en Supabase:', err.message);
    }
  }

  return { reemplazoAnterior };
}

/**
 * Revoca la sesión activa de un usuario (al cerrar sesión, desactivar cuenta o cambiar rol).
 */
export async function revocarSesionActiva(userId: string, sid?: string): Promise<void> {
  const prevMem = SESIONES_ACTIVAS_MEMORIA.get(userId);
  if (prevMem && (!sid || prevMem.sid === sid)) {
    SESIONES_REVOCADAS_MEMORIA.add(prevMem.sid);
    SESIONES_ACTIVAS_MEMORIA.delete(userId);
  }
  if (sid) {
    SESIONES_REVOCADAS_MEMORIA.add(sid);
  }

  if (isDbEnabled() && isUuid(userId)) {
    try {
      await pool.query(
        `UPDATE public.usuarios
         SET sesion_activa_id = NULL, sesion_actualizada_en = CURRENT_TIMESTAMP
         WHERE id = $1 AND ($2::text IS NULL OR sesion_activa_id = $2)`,
        [userId, sid ?? null]
      );
    } catch (err: any) {
      console.warn('No se pudo revocar sesion_activa_id en Supabase:', err.message);
    }
  }
}

/**
 * Verifica que el token corresponda exactamente a la única sesión activa del usuario.
 */
export async function validarSesionActiva(
  payload: AuthTokenPayload
): Promise<{ valida: boolean; codigo?: string; motivo?: string }> {
  if (payload.sid && SESIONES_REVOCADAS_MEMORIA.has(payload.sid)) {
    return { valida: false, codigo: 'SESSION_REPLACED', motivo: SESSION_REPLACED_MSG };
  }

  if (isDbEnabled() && isUuid(payload.sub)) {
    try {
      const resDb = await pool.query(
        'SELECT sesion_activa_id, esta_activo FROM public.usuarios WHERE id = $1 LIMIT 1',
        [payload.sub]
      );
      if (resDb.rows.length > 0) {
        const row = resDb.rows[0];
        if (!row.esta_activo) {
          return {
            valida: false,
            codigo: 'ACCOUNT_DISABLED',
            motivo: 'Esta cuenta se encuentra suspendida o desactivada.'
          };
        }
        if (!payload.sid || !row.sesion_activa_id || row.sesion_activa_id !== payload.sid) {
          return { valida: false, codigo: 'SESSION_REPLACED', motivo: SESSION_REPLACED_MSG };
        }
        return { valida: true };
      }
    } catch (err: any) {
      console.warn('Error verificando sesion_activa_id en Supabase:', err.message);
    }
  }

  const memEntry = SESIONES_ACTIVAS_MEMORIA.get(payload.sub);
  if (memEntry && (!payload.sid || memEntry.sid !== payload.sid)) {
    return { valida: false, codigo: 'SESSION_REPLACED', motivo: SESSION_REPLACED_MSG };
  }

  return { valida: true };
}

/**
 * Firma un token estilo JWT usando HMAC-SHA256 nativo sin dependencias externas.
 */
export function firmarToken(
  usuario: { id: string; email: string; rol: RolId },
  ttlSeconds = DEFAULT_TTL_SECONDS,
  sid = crypto.randomUUID()
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload: AuthTokenPayload = {
    sub: usuario.id,
    email: usuario.email,
    rol: usuario.rol,
    sid,
    iat: now,
    exp: now + ttlSeconds
  };
  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const signature = crypto
    .createHmac('sha256', config.jwtSecret)
    .update(`${header}.${encodedPayload}`)
    .digest();

  return `${header}.${encodedPayload}.${toBase64Url(signature)}`;
}

/**
 * Verifica firma HMAC-SHA256 y expiración de un token emitido por MedPulse.
 */
export function verificarToken(token: string): AuthTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [header, payloadB64, signatureB64] = parts;
    const expectedSig = toBase64Url(
      crypto
        .createHmac('sha256', config.jwtSecret)
        .update(`${header}.${payloadB64}`)
        .digest()
    );

    const a = Buffer.from(signatureB64, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const parsed = JSON.parse(fromBase64Url(payloadB64)) as AuthTokenPayload;
    if (!parsed.sub || !parsed.rol || !parsed.exp) return null;

    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) return null;

    return parsed;
  } catch {
    return null;
  }
}

function extraerBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

/**
 * Adjunta `req.authUser` cuando el cliente envía un token Bearer válido y vigente sin bloquear peticiones públicas.
 */
export async function autenticacionOpcional(req: Request, _res: Response, next: NextFunction) {
  const token = extraerBearerToken(req);
  if (token) {
    const payload = verificarToken(token);
    if (payload) {
      const check = await validarSesionActiva(payload);
      if (check.valida) {
        req.authUser = payload;
      }
    }
  }
  return next();
}

/**
 * Exige un token Bearer válido y correspondiente a la sesión única activa.
 */
export async function requerirAutenticacion(req: Request, res: Response, next: NextFunction) {
  const token = extraerBearerToken(req);
  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'Autenticación requerida. Inicia sesión para obtener un token válido.'
    });
  }

  const payload = verificarToken(token);
  if (!payload) {
    return res.status(401).json({
      ok: false,
      error: 'Token inválido o expirado.'
    });
  }

  const check = await validarSesionActiva(payload);
  if (!check.valida) {
    return res.status(401).json({
      ok: false,
      code: check.codigo || 'SESSION_REPLACED',
      error: check.motivo || SESSION_REPLACED_MSG
    });
  }

  req.authUser = payload;
  return next();
}

export interface RoleGuardOptions {
  /** En modo demo (`AUTH_STRICT=false`), permite peticiones sin Authorization pero siempre valida si se envía token. */
  permitirSinTokenEnDemo?: boolean;
}

/**
 * Control de acceso basado en roles (RBAC) con verificación de sesión única activa.
 */
export function requerirRoles(rolesPermitidos: RolId[], options: RoleGuardOptions = {}) {
  const permitirDemo = options.permitirSinTokenEnDemo !== false;

  return async (req: Request, res: Response, next: NextFunction) => {
    const token = extraerBearerToken(req);

    if (!token) {
      const strictEnv = process.env.AUTH_STRICT === 'true' || config.authStrict;
      if (strictEnv || !permitirDemo) {
        return res.status(401).json({
          ok: false,
          error: 'Autenticación requerida para ejecutar esta operación.'
        });
      }
      return next();
    }

    const payload = verificarToken(token);
    if (!payload) {
      return res.status(401).json({
        ok: false,
        error: 'Token de sesión inválido o expirado.'
      });
    }

    const check = await validarSesionActiva(payload);
    if (!check.valida) {
      return res.status(401).json({
        ok: false,
        code: check.codigo || 'SESSION_REPLACED',
        error: check.motivo || SESSION_REPLACED_MSG
      });
    }

    req.authUser = payload;
    if (!rolesPermitidos.includes(payload.rol)) {
      return res.status(403).json({
        ok: false,
        error: `Acceso denegado para el rol ${payload.rol}. Se requiere: ${rolesPermitidos.join(', ')}.`
      });
    }

    return next();
  };
}
