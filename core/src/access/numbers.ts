import { parsePhoneNumberFromString } from 'libphonenumber-js';
import type pg from 'pg';
import type { AccessAccount } from './repo.js';

const EMERGENCY = /^(110|112|119|120|122|911|999|000|08)$/;
export const isEmergency = (digits: string) => EMERGENCY.test(digits);

/**
 * Normalizes a destination for external access (D19: any destination). Returns E.164, or a
 * 3–8 digit short code. Emergency numbers are never accepted (N2). ton 1 means international.
 */
export function normalizeDestination(raw: string, ton = 0): { number: string; kind: 'e164' | 'short' } | null {
  let s = raw.replace(/[\s()（）\-－.]/g, '');
  if (!/^\+?\d{3,20}$/.test(s)) return null;
  const digits = s.replace(/^\+/, '');
  if (isEmergency(digits)) return null;
  if (!s.startsWith('+') && /^\d{3,8}$/.test(s) && ton !== 1) return { number: s, kind: 'short' };
  if (s.startsWith('00')) s = '+' + s.slice(2);
  const national = s.startsWith('+') ? undefined : parsePhoneNumberFromString(s, 'CN');
  const international = s.startsWith('+') ? parsePhoneNumberFromString(s) : ton === 1 ? parsePhoneNumberFromString('+' + s) : undefined;
  // Prefer a valid reading; clients often mark national mainland numbers as international (TON 1).
  const parsed = [international, national].find(p => p?.isValid()) ?? [international, national].find(p => p?.isPossible());
  return parsed ? { number: parsed.number, kind: 'e164' } : null;
}

export interface SimChoice { simId: string; deviceId: string; number: string | null; slot: number }
export type SimRefusal = 'NO_SIM' | 'SOURCE_NOT_ALLOWED';

/** SIMs the account may use, with their numbers. */
export async function allowedSims(pool: Pick<pg.Pool, 'query'>, account: AccessAccount): Promise<SimChoice[]> {
  const r = await pool.query<{ id: string; device_id: string; number: string | null; slot: number }>(
    `SELECT s.id,s.device_id,coalesce(n.number,s.reported_number) AS number,s.slot FROM sim s
       JOIN device d ON d.id=s.device_id AND d.enabled AND d.revoked_at IS NULL LEFT JOIN sim_number n ON n.sim_id=s.id
      WHERE s.retired_at IS NULL AND s.state='ready' AND ($1::boolean OR s.id=ANY($2::text[])) ORDER BY d.created_at,s.slot`,
    [account.allSims, account.simIds]);
  return r.rows.map(x => ({ simId: x.id, deviceId: x.device_id, number: x.number, slot: x.slot }));
}

/**
 * Picks the sending SIM: a source matching an allowed SIM number; otherwise (empty or
 * alphanumeric source) the account default, then the system default device's default SIM.
 */
export async function selectSim(pool: Pick<pg.Pool, 'query'>, account: AccessAccount, source: string | null, slotHint?: number): Promise<SimChoice | SimRefusal> {
  const sims = await allowedSims(pool, account);
  if (sims.length === 0) return 'NO_SIM';
  if (slotHint !== undefined) {
    const def = await defaultDeviceId(pool);
    const hit = sims.find(s => s.slot === slotHint && s.deviceId === def) ?? sims.find(s => s.slot === slotHint);
    return hit ?? 'SOURCE_NOT_ALLOWED';
  }
  const src = source?.trim() ?? '';
  if (src && /^\+?[\d\s()-]{3,}$/.test(src)) {
    const n = normalizeDestination(src);
    const hit = n && sims.find(s => s.number && (s.number === n.number || s.number.replace(/^\+86/, '') === n.number.replace(/^\+86/, '')));
    return hit || 'SOURCE_NOT_ALLOWED';
  }
  const preferred = account.defaultSimId && sims.find(s => s.simId === account.defaultSimId);
  if (preferred) return preferred;
  const sys = await pool.query<{ id: string }>(`SELECT d.default_sim_id AS id FROM setting x JOIN device d ON d.id=x.value #>> '{}'
    WHERE x.key='default_device_id' AND d.default_sim_id IS NOT NULL`);
  return sims.find(s => s.simId === sys.rows[0]?.id) ?? sims[0]!;
}

async function defaultDeviceId(pool: Pick<pg.Pool, 'query'>): Promise<string | null> {
  const r = await pool.query<{ id: string }>("SELECT value #>> '{}' AS id FROM setting WHERE key='default_device_id'");
  return r.rows[0]?.id ?? null;
}
