/* Display helpers. Money is integer minor units (paisa) everywhere in the API. */

export const CURRENCY = import.meta.env.VITE_CURRENCY_SYMBOL ?? 'Rs';
const numberFmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat('en-IN');

export const money = (minor: number | null | undefined) => `${CURRENCY} ${numberFmt.format((minor ?? 0) / 100)}`;
/** Compact money for chart axes: Rs 12.5k */
export const moneyShort = (minor: number) => {
  const v = minor / 100;
  if (Math.abs(v) >= 100000) return `${CURRENCY} ${(v / 100000).toFixed(1)}L`;
  if (Math.abs(v) >= 1000) return `${CURRENCY} ${(v / 1000).toFixed(1)}k`;
  return `${CURRENCY} ${Math.round(v)}`;
};
export const int = (n: number | null | undefined) => intFmt.format(n ?? 0);

/** Parses a rupee amount typed by a person ("1,250.5") into paisa. Returns NaN if invalid. */
export function toMinor(input: string | number): number {
  const s = String(input).replace(/,/g, '').trim();
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}
export const fromMinor = (minor: number) => (minor / 100).toFixed(2);

const UNIT: Record<string, string> = { PCS: 'pcs', GRAM: 'g', ML: 'ml' };
export function qty(n: number, unit = 'PCS') {
  if (unit === 'GRAM' && Math.abs(n) >= 1000) return `${(n / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg`;
  if (unit === 'ML' && Math.abs(n) >= 1000) return `${(n / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} L`;
  return `${int(n)} ${UNIT[unit] ?? ''}`.trim();
}

export const dateTime = (iso: string | Date | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
export const date = (iso: string | Date | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
export const time = (iso: string | Date) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** "1 bill", "3 bills" */
export const plural = (n: number, word: string) => `${int(n)} ${word}${n === 1 ? '' : 's'}`;

export const titleCase = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

type Tone = 'good' | 'warning' | 'critical' | 'info' | 'brand' | '';
export const statusTone: Record<string, Tone> = {
  COMPLETED: 'good',
  VOIDED: 'critical',
  RECEIVED: 'good',
  DISPATCHED: 'info',
  PARTIALLY_RECEIVED: 'warning',
  REQUESTED: 'brand',
  DRAFT: '',
  CANCELLED: '',
  CLOSED_SHORT: 'critical',
  PLACED: 'brand',
  IN_PRODUCTION: 'info',
  READY: 'warning',
  DELIVERED: 'good',
  OK: 'good',
  LOW: 'warning',
  OUT: 'critical',
  INFO: 'info',
  WARNING: 'warning',
  CRITICAL: 'critical',
};
