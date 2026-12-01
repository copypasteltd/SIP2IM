import { PduError, STATUS } from './pdu.js';

const two = (s: string, i: number) => Number(s.slice(i, i + 2));

/** Parses an SMPP time "YYMMDDhhmmsstnnp" (absolute, p = '+'/'-') or relative (p = 'R'); '' means none. */
export function parseSmppTime(value: string, now = Date.now(), status: number = STATUS.ESME_RINVSCHED): number | null {
  if (value === '') return null;
  if (!/^\d{12}\d\d{2}[+\-R]$/.test(value)) throw new PduError(status, 'Invalid SMPP time');
  const [yy, mo, dd, hh, mi, ss] = [0, 2, 4, 6, 8, 10].map(i => two(value, i)) as [number, number, number, number, number, number];
  const tenths = Number(value[12]), quarters = two(value, 13), p = value[15];
  if (p === 'R') {
    const d = new Date(now);
    d.setUTCFullYear(d.getUTCFullYear() + yy, d.getUTCMonth() + mo, d.getUTCDate() + dd);
    return d.getTime() + ((hh * 60 + mi) * 60 + ss) * 1000;
  }
  if (mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59 || quarters > 48) throw new PduError(status, 'Invalid SMPP time');
  const utc = Date.UTC(2000 + yy, mo - 1, dd, hh, mi, ss, tenths * 100);
  return utc - (p === '+' ? 1 : -1) * quarters * 15 * 60 * 1000;
}

/** Formats a time as "YYMMDDhhmm" in UTC, as delivery receipts expect. */
export function receiptTime(ms: number): string {
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, '0');
  return p(d.getUTCFullYear() % 100) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes());
}
