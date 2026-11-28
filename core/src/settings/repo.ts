import type pg from 'pg';
import {ulid} from 'ulid';
import { transaction } from '../db/pool.js';
import { settingsExpectedSchema, settingsPatchSchema, settingsSchema, type Settings, type SettingsPatch } from './schema.js';

const snake = (key: string): string => key.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
const camel = (key: string): string => key.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
// Reserved for cooperative Core settings writers; distinct from migration and ownership keys.
export const SETTINGS_LOCK_KEY = [198247303, 1] as const;
const parseRows = (rows: { key: string; value: unknown }[]): Settings =>
  settingsSchema.parse(Object.fromEntries(rows.map(({ key, value }) => [camel(key), value])));

export interface SettingsWriteAudit {
  action:'settings.update'|'channel.inbound.update';
  actor:string;
  tokenHash:Buffer;
  ip:string;
}
export class SettingsSessionChanged extends Error {}

export class SettingsConflict extends Error {
  constructor() { super('SETTINGS_CONFLICT'); this.name = 'SettingsConflict'; }
}

export class SettingsRepository {
  constructor(private readonly pool: pg.Pool) {}
  async get(): Promise<Settings> {
    const result = await this.pool.query('SELECT key,value FROM setting');
    return parseRows(result.rows);
  }
  async update(input: SettingsPatch, expectedInput?: SettingsPatch, audit?: SettingsWriteAudit, admit?: () => void): Promise<{ before: Settings; after: Settings }> {
    const patch = settingsPatchSchema.parse(input);
    const expected = expectedInput === undefined ? undefined : settingsExpectedSchema.parse(expectedInput);
    if (expected && (Object.keys(patch).length !== Object.keys(expected).length || Object.keys(patch).some(key => !Object.prototype.hasOwnProperty.call(expected, key) || patch[key as keyof Settings] === undefined || expected[key as keyof Settings] === undefined))) throw new Error('BAD_REQUEST');
    return transaction(this.pool, async client => {
      if (typeof patch.defaultDeviceId === 'string') {
        // Device revocation holds the same row first and may then change the default setting.
        const target = await client.query('SELECT id FROM device WHERE id=$1 AND revoked_at IS NULL FOR SHARE', [patch.defaultDeviceId]);
        if (target.rowCount !== 1) throw new Error('BAD_REQUEST');
      }
      await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [...SETTINGS_LOCK_KEY]);
      if (audit) {
        const session=await client.query(
          'SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 FOR SHARE',
          [audit.tokenHash,audit.actor]);
        if (session.rowCount===0) throw new SettingsSessionChanged('Administrator session no longer authorizes the write');
        if (session.rowCount!==1) throw new Error('Could not identify the settings write session');
        // Waiting for the row lock can consume the remaining lifetime of this same session.
        const live=await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 AND expires_at>clock_timestamp()',
          [audit.tokenHash,audit.actor]);
        if (live.rowCount===0) throw new SettingsSessionChanged('Administrator session expired while waiting');
        if (live.rowCount!==1) throw new Error('Could not confirm settings write authority');
      }
      const before = parseRows((await client.query('SELECT key,value FROM setting')).rows);
      if (expected && (Object.keys(expected) as (keyof Settings)[]).some(key => before[key] !== expected[key])) throw new SettingsConflict();
      const merged = settingsSchema.parse({ ...before, ...patch });
      if (merged.offlineAfterSec <= merged.heartbeatSec) throw new Error('BAD_REQUEST');
      await client.query(
        'INSERT INTO setting (key,value,updated_at) SELECT key,value,now() FROM jsonb_each($1::jsonb) WHERE true ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()',
        [JSON.stringify(Object.fromEntries(Object.entries(patch).map(([key, value]) => [snake(key), value])))],
      );
      const after = parseRows((await client.query('SELECT key,value FROM setting')).rows);
      if (after.offlineAfterSec <= after.heartbeatSec) throw new Error('BAD_REQUEST');
      if (audit) {
        // Keep only authenticated actor, operation and validated field names. Never record before/after values or a token.
        const saved=await client.query(`INSERT INTO audit_log(id,action,target_type,target_id,detail,ip)
          VALUES($1,$2,$3,$4,jsonb_build_object('actor',$5::text,'fields',to_jsonb($6::text[])),$7)`, [
          'aud_'+ulid(),audit.action,audit.action==='channel.inbound.update'?'channel':'settings',
          audit.action==='channel.inbound.update'?after.inboundPlatform:null,
          audit.actor,Object.keys(patch).sort(),audit.ip,
        ]);
        if(saved.rowCount!==1) throw new Error('Settings write audit was not recorded');
      }
      return { before, after };
    }, admit);
  }
}
