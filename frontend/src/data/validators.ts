/**
 * Utilidades centralizadas de sanitización en vivo, validación clínica y formatos horarios AM/PM.
 */

export const PISO_OPTIONS = [
  'Planta Baja',
  'Piso 1',
  'Piso 2',
  'Piso 3',
  'Piso 4',
  'Piso 5',
  'Piso 6',
  'Piso 7',
  'Piso 8',
  'Piso 9',
  'Piso 10',
  'Sótano 1'
];

export const cleanPersonName = (v: string, maxLen = 60): string =>
  v
    .replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]/g, '')
    .replace(/\s{2,}/g, ' ')
    .slice(0, maxLen);

export const cleanSpecialtyName = (v: string, maxLen = 80): string =>
  cleanPersonName(v, maxLen);

export const cleanRoomName = (v: string, maxLen = 60): string =>
  v
    .replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑüÜ0-9\s-]/g, '')
    .replace(/\s{2,}/g, ' ')
    .slice(0, maxLen);

export const cleanSedeName = (v: string, maxLen = 60): string =>
  cleanPersonName(v, maxLen);

export const cleanColegiatura = (v: string, maxLen = 20): string =>
  v
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, maxLen);

export const cleanPhone = (v: string, maxLen = 16): string => {
  const trimmedStart = v.replace(/^\s+/, '');
  const hasPlus = trimmedStart.startsWith('+');
  const body = trimmedStart.replace(/[^0-9\s-]/g, '').replace(/\s{2,}/g, ' ');
  return `${hasPlus ? '+' : ''}${body}`.slice(0, maxLen);
};

export const cleanCurrency = (v: string, maxVal = 9999.99): string => {
  const sanitized = v.replace(/[^0-9.]/g, '');
  const parts = sanitized.split('.');
  const intPart = (parts[0] || '').slice(0, 4);
  const decPart = parts.length > 1 ? `.${parts.slice(1).join('').slice(0, 2)}` : '';
  const combined = `${intPart}${decPart}`;
  if (!combined) return '';
  const num = Number(combined);
  if (Number.isFinite(num) && num > maxVal) {
    return String(maxVal);
  }
  return combined;
};

export const cleanDuration = (v: string): string =>
  v.replace(/\D/g, '').slice(0, 3);

export const cleanDocumentNumber = (v: string, tipo: string): string => {
  const upper = v.toUpperCase();
  if (String(tipo).toUpperCase() === 'PASAPORTE') {
    return upper.replace(/[^A-Z0-9-]/g, '').slice(0, 20);
  }
  return upper.replace(/[^0-9ENPIAV-]/g, '').slice(0, 15);
};

export const cleanEmergencyName = (v: string, maxLen = 80): string =>
  v
    .replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s()]/g, '')
    .replace(/\s{2,}/g, ' ')
    .slice(0, maxLen);

export const cleanBlockReason = (v: string, maxLen = 120): string =>
  v
    .replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑüÜ0-9\s.,-]/g, '')
    .replace(/\s{2,}/g, ' ')
    .slice(0, maxLen);

export function bindLiveSanitizer(
  el: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  sanitizer: (val: string) => string
): void {
  if (!el || (el as any).__medpulseSanitizerBound) return;
  (el as any).__medpulseSanitizerBound = true;
  el.addEventListener('input', () => {
    const start = el.selectionStart;
    const prev = el.value;
    const next = sanitizer(prev);
    if (next !== prev) {
      el.value = next;
      if (typeof start === 'number') {
        const diff = prev.length - next.length;
        const pos = Math.max(0, start - Math.max(0, diff));
        try {
          el.setSelectionRange(pos, pos);
        } catch {}
      }
    }
  });
}

export function blockNumericNonDigits(
  el: HTMLInputElement | null | undefined,
  allowDecimal = false
): void {
  if (!el || (el as any).__medpulseKeyGuardBound) return;
  (el as any).__medpulseKeyGuardBound = true;
  el.addEventListener('keydown', (e: KeyboardEvent) => {
    const blocked = allowDecimal ? ['e', 'E', '+', '-'] : ['e', 'E', '+', '-', '.'];
    if (blocked.includes(e.key)) {
      e.preventDefault();
    }
  });
}

export function formatTimeAmPm(hhmm: string): string {
  const [hStr, mStr] = String(hhmm || '08:00').slice(0, 5).split(':');
  const h = Number(hStr);
  const m = Number(mStr || 0);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const suffix = h >= 12 ? 'p.m.' : 'a.m.';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function buildQuarterHourOptions(selectedValue = '08:00'): string {
  const normalizedSel = String(selectedValue || '08:00').slice(0, 5);
  const values: string[] = [];
  for (let mins = 6 * 60; mins <= 22 * 60; mins += 15) {
    const hh = String(Math.floor(mins / 60)).padStart(2, '0');
    const mm = String(mins % 60).padStart(2, '0');
    values.push(`${hh}:${mm}`);
  }
  if (/^\d{2}:\d{2}$/.test(normalizedSel) && !values.includes(normalizedSel)) {
    values.push(normalizedSel);
    values.sort();
  }
  return values
    .map(
      (v) =>
        `<option value="${v}" ${v === normalizedSel ? 'selected' : ''}>${formatTimeAmPm(v)}</option>`
    )
    .join('');
}

export function buildPisoOptions(selectedValue = 'Piso 1'): string {
  const trimmed = String(selectedValue || 'Piso 1').trim();
  const list = [...PISO_OPTIONS];
  if (trimmed && !list.some((p) => p.toLowerCase() === trimmed.toLowerCase())) {
    list.push(trimmed);
  }
  return list
    .map(
      (p) =>
        `<option value="${p}" ${p.toLowerCase() === trimmed.toLowerCase() ? 'selected' : ''}>${p}</option>`
    )
    .join('');
}

export const isValidPersonName = (val: string): boolean =>
  /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{2,80}$/.test(val.trim());

export const isValidSpecialtyName = (val: string): boolean =>
  /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{2,80}$/.test(val.trim());

export const isValidRoomName = (val: string): boolean =>
  /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ0-9\s-]{2,60}$/.test(val.trim());

export const isValidSedeName = (val: string): boolean =>
  /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{2,60}$/.test(val.trim());

export const isValidColegiatura = (val: string): boolean =>
  /^[A-Za-z0-9-]{3,20}$/.test(val.trim());

export const isValidPhone = (val: string): boolean => {
  const trimmed = val.trim();
  if (!/^\+?[\d\s-]{7,16}$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
};

export const isValidEmail = (val: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val.trim());

export const isValidPanamaDoc = (tipo: string, numero: string): boolean => {
  const clean = numero.trim().toUpperCase();
  if (String(tipo).toUpperCase() === 'PASAPORTE') {
    return /^[A-Za-z0-9-]{5,20}$/.test(clean);
  }
  return /^(\d{1,2}|E|N|PE|PI|\d{1,2}AV|\d{1,2}PI)-\d{1,4}-\d{1,6}$/i.test(clean);
};

export const isValidDuration = (val: number | string): boolean => {
  const n = Number(val);
  return Number.isInteger(n) && n >= 10 && n <= 180;
};

export const isValidFee = (val: number | string): boolean => {
  const n = Number(val);
  return Number.isFinite(n) && n >= 1 && n <= 9999.99;
};

export const isValidEmergencyName = (val: string): boolean => {
  const trimmed = val.trim();
  return trimmed === '' || /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s()]{2,80}$/.test(trimmed);
};

export const isValidBlockReason = (val: string): boolean => {
  const trimmed = val.trim();
  return (
    /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ0-9\s.,-]{3,120}$/.test(trimmed) &&
    /[a-zA-ZáéíóúÁÉÍÓÚñÑ]{3,}/.test(trimmed)
  );
};

export const getTodayPanamaIso = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Panama' }).format(new Date());
