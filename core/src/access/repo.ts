import type pg from 'pg';
import { ulid } from 'ulid';
import { z } from 'zod';
import { hashPassword } from '../auth/service.js';
import { transaction } from '../db/pool.js';
import {
  normalizeCidr, randomLogin, randomSecret, SIP_LOGIN, SIP_PASSWORD_LENGTH, sipHa1, SMPP_LOGIN, SMPP_PASSWORD_LENGTH,
} from './credentials.js';

export type CredentialKind = 'smpp' | 'sip';
export interface Permissions { smsSend: boolean; smsReceive: boolean; callOut: boolean; callIn: boolean; sipMessage: boolean }
export interface AccessAccount {
  id: string; name: string; enabled: boolean; expiresAt: number | null; note: string | null;
  permissions: Permissions; allSims: boolean; simIds: string[]; ipAllow: string[];
  defaultSimId: string | null; longSmsMode: 'udh' | 'payload';
  credentials: { smpp: { login: string; createdAt: number } | null; sip: { login: string; realm: string; createdAt: number } | null };
  createdAt: number; updatedAt: number;
}
export interface AccessSettings { smsQueueLimit: number; recordRetentionDays: number; recordingEnabled: boolean }
export interface SimRoute { simId: string; deviceId: string; deviceName: string; slot: number; number: string | null; callTargetAccountId: string | null }

export class AccessError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'NAME_TAKEN' | 'LOGIN_TAKEN' | 'BAD_REQUEST') { super(code); this.name = 'AccessError'; }
}

const simId = z.string().regex(/^sim_[0-9A-HJKMNP-TV-Z]{26}$/);
const permissions = z.object({ smsSend: z.boolean(), smsReceive: z.boolean(), callOut: z.boolean(), callIn: z.boolean(), sipMessage: z.boolean() }).strict();
const fields = {
  name: z.string().trim().min(1).max(64),
  enabled: z.boolean(),
  expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  note: z.string().max(500).nullable(),
  permissions: permissions.partial(),
  allSims: z.boolean(),
  simIds: z.array(simId).max(64),
  ipAllow: z.array(z.string().max(64)).max(64),
  defaultSimId: simId.nullable(),
  longSmsMode: z.enum(['udh', 'payload']),
};
export const accountCreateSchema = z.object(fields).partial().required({ name: true }).strict();
export const accountPatchSchema = z.object(fields).partial().strict().refine(v => Object.keys(v).length > 0);
export const settingsPatchSchema = z.object({
  smsQueueLimit: z.number().int().min(1).max(10000),
  recordRetentionDays: z.number().int().min(1).max(3650),
  recordingEnabled: z.boolean(),
}).partial().strict().refine(v => Object.keys(v).length > 0);
export type AccountCreate = z.infer<typeof accountCreateSchema>;
export type AccountPatch = z.infer<typeof accountPatchSchema>;

const ms = (v: unknown) => v === null || v === undefined ? null : Math.floor(new Date(v as string).getTime());
const isUnique = (e: unknown, constraint: string) => (e as { code?: string; constraint?: string })?.code === '23505' && (e as { constraint?: string }).constraint === constraint;
const isForeignKey = (e: unknown) => (e as { code?: string })?.code === '23503';

/** True while the account may authenticate: enabled and not expired. */
export function accountUsable(account: Pick<AccessAccount, 'enabled' | 'expiresAt'>, now = Date.now()): boolean {
  return account.enabled && (account.expiresAt === null || account.expiresAt > now);
}

export class AccessRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list(): Promise<AccessAccount[]> { return this.load(null); }
  async get(id: string): Promise<AccessAccount | null> { return (await this.load(id))[0] ?? null; }

  private async load(id: string | null): Promise<AccessAccount[]> {
    const accounts = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM api_account WHERE ($1::text IS NULL OR id=$1) ORDER BY created_at, id', [id]);
    if (accounts.rowCount === 0) return [];
    const ids = accounts.rows.map(r => r.id as string);
    const [creds, sims, ips] = await Promise.all([
      this.pool.query<{ account_id: string; kind: CredentialKind; login: string; sip_realm: string | null; created_at: Date }>(
        'SELECT account_id,kind,login,sip_realm,created_at FROM api_credential WHERE account_id=ANY($1)', [ids]),
      this.pool.query<{ account_id: string; sim_id: string }>('SELECT account_id,sim_id FROM api_account_sim WHERE account_id=ANY($1) ORDER BY sim_id', [ids]),
      this.pool.query<{ account_id: string; cidr: string }>('SELECT account_id,cidr FROM api_ip_allow WHERE account_id=ANY($1) ORDER BY cidr', [ids]),
    ]);
    return accounts.rows.map(r => {
      const own = <T extends { account_id: string }>(rows: T[]) => rows.filter(x => x.account_id === r.id);
      const smpp = own(creds.rows).find(c => c.kind === 'smpp');
      const sip = own(creds.rows).find(c => c.kind === 'sip');
      return {
        id: r.id as string, name: r.name as string, enabled: r.enabled as boolean, expiresAt: ms(r.expires_at), note: (r.note as string | null) ?? null,
        permissions: { smsSend: r.perm_sms_send as boolean, smsReceive: r.perm_sms_receive as boolean, callOut: r.perm_call_out as boolean,
          callIn: r.perm_call_in as boolean, sipMessage: r.perm_sip_message as boolean },
        allSims: r.all_sims as boolean, simIds: own(sims.rows).map(x => x.sim_id), ipAllow: own(ips.rows).map(x => x.cidr),
        defaultSimId: (r.default_sim_id as string | null) ?? null, longSmsMode: r.long_sms_mode as 'udh' | 'payload',
        credentials: {
          smpp: smpp ? { login: smpp.login, createdAt: ms(smpp.created_at)! } : null,
          sip: sip ? { login: sip.login, realm: sip.sip_realm ?? '', createdAt: ms(sip.created_at)! } : null,
        },
        createdAt: ms(r.created_at)!, updatedAt: ms(r.updated_at)!,
      };
    });
  }

  async create(input: AccountCreate): Promise<AccessAccount> {
    const id = 'acc_' + ulid();
    await this.write(async client => {
      await client.query('INSERT INTO api_account(id,name) VALUES($1,$2)', [id, input.name]);
      await this.apply(client, id, input);
    });
    return (await this.get(id))!;
  }

  async update(id: string, patch: AccountPatch): Promise<AccessAccount> {
    await this.write(async client => {
      const found = await client.query('SELECT 1 FROM api_account WHERE id=$1 FOR UPDATE', [id]);
      if (found.rowCount !== 1) throw new AccessError('NOT_FOUND');
      await this.apply(client, id, patch);
    });
    return (await this.get(id))!;
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM api_account WHERE id=$1', [id]);
    return result.rowCount === 1;
  }

  private async write(fn: (client: pg.PoolClient) => Promise<void>): Promise<void> {
    try { await transaction(this.pool, fn); }
    catch (e) {
      if (isUnique(e, 'api_account_name_key')) throw new AccessError('NAME_TAKEN');
      if (isForeignKey(e)) throw new AccessError('BAD_REQUEST');
      throw e;
    }
  }

  private async apply(client: pg.PoolClient, id: string, input: AccountPatch | AccountCreate): Promise<void> {
    const columns: [string, unknown][] = [];
    if (input.name !== undefined) columns.push(['name', input.name]);
    if (input.enabled !== undefined) columns.push(['enabled', input.enabled]);
    if (input.expiresAt !== undefined) columns.push(['expires_at', input.expiresAt === null ? null : new Date(input.expiresAt)]);
    if (input.note !== undefined) columns.push(['note', input.note]);
    if (input.allSims !== undefined) columns.push(['all_sims', input.allSims]);
    if (input.defaultSimId !== undefined) columns.push(['default_sim_id', input.defaultSimId]);
    if (input.longSmsMode !== undefined) columns.push(['long_sms_mode', input.longSmsMode]);
    const p = input.permissions;
    if (p) for (const [key, column] of [['smsSend', 'perm_sms_send'], ['smsReceive', 'perm_sms_receive'], ['callOut', 'perm_call_out'], ['callIn', 'perm_call_in'], ['sipMessage', 'perm_sip_message']] as const) {
      if (p[key] !== undefined) columns.push([column, p[key]]);
    }
    if (columns.length) {
      await client.query('UPDATE api_account SET ' + columns.map(([c], i) => c + '=$' + (i + 2)).join(',') + ',updated_at=now() WHERE id=$1',
        [id, ...columns.map(([, v]) => v)]);
    }
    if (input.simIds !== undefined) {
      await client.query('DELETE FROM api_account_sim WHERE account_id=$1', [id]);
      for (const sim of new Set(input.simIds)) await client.query('INSERT INTO api_account_sim(account_id,sim_id) VALUES($1,$2)', [id, sim]);
    }
    if (input.ipAllow !== undefined) {
      const cidrs = input.ipAllow.map(normalizeCidr);
      if (cidrs.some(c => c === null)) throw new AccessError('BAD_REQUEST');
      await client.query('DELETE FROM api_ip_allow WHERE account_id=$1', [id]);
      for (const cidr of new Set(cidrs as string[])) await client.query('INSERT INTO api_ip_allow(account_id,cidr) VALUES($1,$2)', [id, cidr]);
    }
    if (columns.length === 0) await client.query('UPDATE api_account SET updated_at=now() WHERE id=$1', [id]);
  }

  /** Issues a new secret; the plaintext is returned once and never stored. */
  async resetCredential(id: string, kind: CredentialKind, realm: string, requestedLogin?: string): Promise<{ login: string; password: string }> {
    const pattern = kind === 'smpp' ? SMPP_LOGIN : SIP_LOGIN;
    if (requestedLogin !== undefined && !pattern.test(requestedLogin)) throw new AccessError('BAD_REQUEST');
    const existing = await this.pool.query<{ login: string }>('SELECT login FROM api_credential WHERE account_id=$1 AND kind=$2', [id, kind]);
    const login = requestedLogin ?? existing.rows[0]?.login ?? randomLogin(kind === 'smpp' ? 'sm' : 'sip');
    const password = randomSecret(kind === 'smpp' ? SMPP_PASSWORD_LENGTH : SIP_PASSWORD_LENGTH);
    const secretHash = kind === 'smpp' ? await hashPassword(password) : null;
    const ha1 = kind === 'sip' ? sipHa1(login, realm, password) : null;
    try {
      const result = await this.pool.query(
        `INSERT INTO api_credential(account_id,kind,login,secret_hash,sip_ha1,sip_realm)
           SELECT $1,$2,$3,$4,$5,$6 WHERE EXISTS (SELECT 1 FROM api_account WHERE id=$1)
         ON CONFLICT (account_id,kind) DO UPDATE SET login=EXCLUDED.login,secret_hash=EXCLUDED.secret_hash,
           sip_ha1=EXCLUDED.sip_ha1,sip_realm=EXCLUDED.sip_realm,created_at=now()`,
        [id, kind, login, secretHash, ha1, kind === 'sip' ? realm : null]);
      if (result.rowCount !== 1) throw new AccessError('NOT_FOUND');
    } catch (e) {
      if (isUnique(e, 'api_credential_kind_login_key')) throw new AccessError('LOGIN_TAKEN');
      throw e;
    }
    await this.pool.query('UPDATE api_account SET updated_at=now() WHERE id=$1', [id]);
    return { login, password };
  }

  async revokeCredential(id: string, kind: CredentialKind): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM api_credential WHERE account_id=$1 AND kind=$2', [id, kind]);
    return result.rowCount === 1;
  }

  /** Credential lookup for protocol authentication. */
  async findCredential(kind: CredentialKind, login: string): Promise<{ account: AccessAccount; secretHash: string | null; ha1: string | null; realm: string | null } | null> {
    const row = await this.pool.query<{ account_id: string; secret_hash: string | null; sip_ha1: string | null; sip_realm: string | null }>(
      'SELECT account_id,secret_hash,sip_ha1,sip_realm FROM api_credential WHERE kind=$1 AND login=$2', [kind, login]);
    const found = row.rows[0];
    if (!found) return null;
    const account = await this.get(found.account_id);
    return account ? { account, secretHash: found.secret_hash, ha1: found.sip_ha1, realm: found.sip_realm } : null;
  }

  /** Every SIP credential, for generating the Asterisk endpoint configuration. */
  async sipCredentials(): Promise<{ accountId: string; login: string; ha1: string; realm: string; usable: boolean }[]> {
    const rows = await this.pool.query<{ account_id: string; login: string; sip_ha1: string; sip_realm: string; enabled: boolean; expires_at: Date | null }>(
      `SELECT c.account_id,c.login,c.sip_ha1,c.sip_realm,a.enabled,a.expires_at FROM api_credential c
         JOIN api_account a ON a.id=c.account_id WHERE c.kind='sip' ORDER BY c.login`);
    return rows.rows.map(r => ({ accountId: r.account_id, login: r.login, ha1: r.sip_ha1, realm: r.sip_realm,
      usable: accountUsable({ enabled: r.enabled, expiresAt: ms(r.expires_at) }) }));
  }

  async routes(): Promise<SimRoute[]> {
    const rows = await this.pool.query<{ sim_id: string; device_id: string; device_name: string; slot: number; number: string | null; target: string | null }>(
      `SELECT s.id AS sim_id,s.device_id,d.name AS device_name,s.slot,coalesce(n.number,s.reported_number) AS number,r.call_target_account_id AS target
         FROM sim s JOIN device d ON d.id=s.device_id AND d.revoked_at IS NULL
         LEFT JOIN sim_number n ON n.sim_id=s.id LEFT JOIN api_route r ON r.sim_id=s.id
        WHERE s.retired_at IS NULL ORDER BY d.name,s.slot`);
    return rows.rows.map(r => ({ simId: r.sim_id, deviceId: r.device_id, deviceName: r.device_name, slot: r.slot, number: r.number, callTargetAccountId: r.target }));
  }

  async setRoute(sim: string, accountId: string | null): Promise<void> {
    try {
      await this.pool.query(`INSERT INTO api_route(sim_id,call_target_account_id) VALUES($1,$2)
        ON CONFLICT (sim_id) DO UPDATE SET call_target_account_id=EXCLUDED.call_target_account_id,updated_at=now()`, [sim, accountId]);
    } catch (e) { if (isForeignKey(e)) throw new AccessError('BAD_REQUEST'); throw e; }
  }

  async settings(): Promise<AccessSettings> {
    const rows = await this.pool.query<{ key: string; value: unknown }>('SELECT key,value FROM access_setting');
    const map = new Map(rows.rows.map(r => [r.key, r.value]));
    return {
      smsQueueLimit: Number(map.get('sms_queue_limit') ?? 10),
      recordRetentionDays: Number(map.get('record_retention_days') ?? 90),
      recordingEnabled: map.get('recording_enabled') === true,
    };
  }

  async updateSettings(patch: Partial<AccessSettings>): Promise<AccessSettings> {
    const keys: [string, unknown][] = [];
    if (patch.smsQueueLimit !== undefined) keys.push(['sms_queue_limit', patch.smsQueueLimit]);
    if (patch.recordRetentionDays !== undefined) keys.push(['record_retention_days', patch.recordRetentionDays]);
    if (patch.recordingEnabled !== undefined) keys.push(['recording_enabled', patch.recordingEnabled]);
    for (const [key, value] of keys) {
      await this.pool.query(`INSERT INTO access_setting(key,value) VALUES($1,$2::jsonb)
        ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`, [key, JSON.stringify(value)]);
    }
    return this.settings();
  }
}
