import type pg from 'pg';
import { ulid } from 'ulid';
import { transaction } from '../db/pool.js';
import { SETTINGS_LOCK_KEY } from '../settings/repo.js';

export interface DeviceRevokeAuthority { actor: string; tokenHash: Buffer; ip: string }
export type DeviceRevocation = 'revoked' | 'already-revoked' | 'missing';
export class DeviceRevokeSessionChanged extends Error {}

export async function lockDevice(client: pg.PoolClient, id: string) {
  const result = await client.query<{ revoked_at: Date | null }>(
    'SELECT revoked_at FROM device WHERE id=$1 FOR UPDATE', [id],
  );
  return result.rows[0];
}

async function lockCredentials(client: pg.PoolClient, id: string): Promise<void> {
  await client.query('SELECT token_hash FROM device_credential WHERE device_id=$1 ORDER BY token_hash FOR UPDATE', [id]);
}

async function updateRevokedDevice(client: pg.PoolClient, id: string): Promise<boolean> {
  const result = await client.query(
    'UPDATE device SET revoked_at=now(),online=false,default_sim_id=NULL,updated_at=now() WHERE id=$1 AND revoked_at IS NULL', [id],
  );
  await client.query('UPDATE device_credential SET revoked_at=now() WHERE device_id=$1 AND revoked_at IS NULL', [id]);
  return result.rowCount === 1;
}

async function lockDefaultSetting(client: pg.PoolClient): Promise<void> {
  // Match the settings writer: device row, settings advisory lock, then administrator session.
  await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [...SETTINGS_LOCK_KEY]);
}

async function clearDefaultDevice(client: pg.PoolClient, id: string): Promise<void> {
  await client.query(
    "UPDATE setting SET value='null'::jsonb,updated_at=now() WHERE key='default_device_id' AND value=to_jsonb($1::text)", [id],
  );
}

/** Binding-code cancellation supplies its own transaction with the code and device locked. */
export async function revokeLockedDevice(client: pg.PoolClient, id: string): Promise<boolean> {
  await lockCredentials(client, id);
  if (!await updateRevokedDevice(client, id)) return false;
  await lockDefaultSetting(client);
  await clearDefaultDevice(client, id);
  return true;
}

async function linkedCodes(client: pg.PoolClient, id: string): Promise<Buffer[]> {
  const result = await client.query<{ code_hash: Buffer }>(
    'SELECT code_hash FROM binding_code WHERE used_by_device=$1 ORDER BY code_hash', [id],
  );
  return result.rows.map(row => row.code_hash);
}

async function requireRevokeSession(client: pg.PoolClient, authority: DeviceRevokeAuthority): Promise<void> {
  const identity = [authority.tokenHash, authority.actor];
  const locked = await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 FOR SHARE', identity);
  if (locked.rowCount === 0) throw new DeviceRevokeSessionChanged('Administrator session no longer authorizes device revocation');
  if (locked.rowCount !== 1) throw new Error('Could not identify the device revocation session');
  const live = await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 AND expires_at>clock_timestamp()', identity);
  if (live.rowCount === 0) throw new DeviceRevokeSessionChanged('Administrator session expired while waiting');
  if (live.rowCount !== 1) throw new Error('Could not confirm device revocation authority');
}

async function recordRevokeAudit(client: pg.PoolClient, id: string, authority: DeviceRevokeAuthority): Promise<void> {
  const saved = await client.query(
    "INSERT INTO audit_log(id,action,target_type,target_id,detail,ip) VALUES($1,'device.revoke','device',$2,jsonb_build_object('actor',$3::text),$4)",
    ['aud_' + ulid(), id, authority.actor, authority.ip],
  );
  if (saved.rowCount !== 1) throw new Error('Device revocation audit was not recorded');
}

class BindingAssociationChanged extends Error {}

/** Admin DELETE: revoke and audit once, under the same confirmed transaction. */
export async function revokeBoundDevice(pool: pg.Pool, id: string, authority: DeviceRevokeAuthority,
  assertAdmission: () => void = () => {}): Promise<DeviceRevocation> {
  for (let attempt = 0; ; attempt++) {
    assertAdmission();
    try {
      return await transaction<DeviceRevocation>(pool, async client => {
        await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await client.query('SET LOCAL synchronous_commit = on');
        const codes = await linkedCodes(client, id);
        for (const code of codes) {
          await client.query('SELECT code_hash FROM binding_code WHERE code_hash=$1 FOR UPDATE', [code]);
        }
        const device = await lockDevice(client, id);
        const current = await linkedCodes(client, id);
        if (current.length !== codes.length || current.some((code, index) => !code.equals(codes[index]!))) {
          throw new BindingAssociationChanged();
        }
        if (device?.revoked_at === null) {
          await lockCredentials(client, id);
          await lockDefaultSetting(client);
        }
        await requireRevokeSession(client, authority);
        if (!device) return 'missing';
        if (device.revoked_at !== null) return 'already-revoked';
        if (!await updateRevokedDevice(client, id)) throw new Error('The locked device was not revoked');
        await clearDefaultDevice(client, id);
        await recordRevokeAudit(client, id, authority);
        return 'revoked';
      }, assertAdmission);
    } catch (error) {
      // A confirmed pre-write rollback can redo association lookup. No uncertain write is replayed.
      if (!(error instanceof BindingAssociationChanged) || attempt >= 2) throw error;
    }
  }
}
