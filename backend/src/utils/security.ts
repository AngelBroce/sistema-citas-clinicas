import crypto from 'node:crypto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Genera un hash seguro de contraseña usando scrypt nativo de Node.js.
 */
export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Verifica una contraseña en texto plano contra un hash almacenado en formato scrypt$salt$hash.
 */
export function verifyPassword(plain: string, stored: string): boolean {
  if (!plain || !stored || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex) return false;

  try {
    const derived = crypto.scryptSync(plain, salt, 64);
    const storedBuf = Buffer.from(hashHex, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derived, storedBuf);
  } catch {
    return false;
  }
}

/**
 * Valida si una cadena tiene formato UUID estándar.
 */
export function isUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

/**
 * Limpia y acota cadenas de texto provenientes del cliente.
 */
export function sanitizeText(val: unknown, maxLen = 500): string {
  return String(val ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

const PERSON_NAME_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{2,80}$/;
const SPECIALTY_NAME_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{2,80}$/;
const ROOM_NAME_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ0-9\s-]{2,60}$/;
const SEDE_NAME_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{2,60}$/;
const FLOOR_REGEX = /^(Planta Baja|Piso\s([1-9]|1[0-9]|20)|Sótano\s[1-5])$/i;
const COLEGIATURA_REGEX = /^[A-Za-z0-9-]{3,20}$/;
const PHONE_REGEX = /^\+?[\d\s-]{7,16}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CEDULA_PANAMA_REGEX = /^(\d{1,2}|E|N|PE|PI|\d{1,2}AV|\d{1,2}PI)-\d{1,4}-\d{1,6}$/i;
const PASAPORTE_REGEX = /^[A-Za-z0-9-]{5,20}$/;
const EMERGENCY_NAME_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s()]{2,80}$/;
const BLOCK_REASON_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ0-9\s.,-]{3,120}$/;

export function isValidPersonName(val: string): boolean {
  return PERSON_NAME_REGEX.test(val.trim());
}

export function isValidSpecialtyName(val: string): boolean {
  return SPECIALTY_NAME_REGEX.test(val.trim());
}

export function isValidRoomName(val: string): boolean {
  return ROOM_NAME_REGEX.test(val.trim());
}

export function isValidSedeName(val: string): boolean {
  return SEDE_NAME_REGEX.test(val.trim());
}

export function isValidFloor(val: string): boolean {
  return FLOOR_REGEX.test(val.trim());
}

export function isValidColegiatura(val: string): boolean {
  return COLEGIATURA_REGEX.test(val.trim());
}

export function isValidPhone(val: string): boolean {
  const trimmed = val.trim();
  if (!PHONE_REGEX.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

export function isValidEmail(val: string): boolean {
  return EMAIL_REGEX.test(val.trim());
}

export function isValidPanamaDocument(tipo: string, numero: string): boolean {
  const clean = numero.trim().toUpperCase();
  if (tipo.toUpperCase() === 'PASAPORTE') {
    return PASAPORTE_REGEX.test(clean);
  }
  return CEDULA_PANAMA_REGEX.test(clean);
}

export function isValidEmergencyName(val: string): boolean {
  const trimmed = val.trim();
  return trimmed === '' || EMERGENCY_NAME_REGEX.test(trimmed);
}

export function isValidBlockReason(val: string): boolean {
  const trimmed = val.trim();
  return BLOCK_REASON_REGEX.test(trimmed) && /[a-zA-ZáéíóúÁÉÍÓÚñÑ]{3,}/.test(trimmed);
}

export function isValidBirthDate(val: string): boolean {
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const year = Number(trimmed.slice(0, 4));
  if (year < 1900) return false;
  const d = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' }).format(new Date());
  return trimmed <= todayIso;
}
