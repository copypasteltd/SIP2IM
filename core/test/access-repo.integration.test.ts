import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { expect, it } from 'vitest';
import { verifyPassword } from '../src/auth/service.js';
import { sipHa1 } from '../src/access/credentials.js';
import { AccessError, AccessRepository } from '../src/access/repo.js';
import { migrate } from '../src/db/migrate.js';

// Opt in with an empty, dedicated loopback database (same rules as postgres-isolated).
const databaseUrl = process.env.VOIPGW_TEST_DATABASE_URL;
it.skipIf(!databaseUrl)('stores access accounts, credentials, routes and settings in PostgreSQL', async () => {
  const url = new URL(databaseUrl!);
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !/^\/voipgw_test_[a-z0-9_]+$/.test(url.pathname)) throw new Error('Use a loopback voipgw_test_* database');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  try {
    const dir = resolve('migrations');
    expect((await readdir(dir)).some(f => f.startsWith('0033_'))).toBe(true);
    await migrate(pool, dir);
    const repo = new AccessRepository(pool);
    const created = await repo.create({ name: 'erp-' + Date.now(), permissions: { smsSend: true, callOut: true }, ipAllow: ['10.0.0.0/8', '203.0.113.7'] });
    expect(created.permissions).toEqual({ smsSend: true, smsReceive: false, callOut: true, callIn: false, sipMessage: false });
    expect(created.ipAllow).toEqual(['10.0.0.0/8', '203.0.113.7/32']);
    await expect(repo.create({ name: created.name })).rejects.toEqual(new AccessError('NAME_TAKEN'));
    await expect(repo.update(created.id, { ipAllow: ['bad'] })).rejects.toEqual(new AccessError('BAD_REQUEST'));

    const smpp = await repo.resetCredential(created.id, 'smpp', 'realm.test');
    expect(smpp.password).toHaveLength(9);
    const found = await repo.findCredential('smpp', smpp.login);
    expect(found?.account.id).toBe(created.id);
    expect(await verifyPassword(found!.secretHash!, smpp.password)).toBe(true);
    const sip = await repo.resetCredential(created.id, 'sip', 'realm.test', '1001x');
    expect(sip.password).toHaveLength(24);
    expect((await repo.findCredential('sip', '1001x'))?.ha1).toBe(sipHa1('1001x', 'realm.test', sip.password));
    const other = await repo.create({ name: created.name + '-2' });
    await expect(repo.resetCredential(other.id, 'sip', 'realm.test', '1001x')).rejects.toEqual(new AccessError('LOGIN_TAKEN'));
    await expect(repo.resetCredential(other.id, 'smpp', 'realm.test', 'too-long-for-system-id')).rejects.toEqual(new AccessError('BAD_REQUEST'));
    expect((await repo.sipCredentials()).find(c => c.login === '1001x')?.usable).toBe(true);
    await repo.update(created.id, { expiresAt: Date.now() - 1000 });
    expect((await repo.sipCredentials()).find(c => c.login === '1001x')?.usable).toBe(false);

    expect(await repo.updateSettings({ smsQueueLimit: 25 })).toEqual({ smsQueueLimit: 25, recordRetentionDays: 90, recordingEnabled: false });
    expect(await repo.revokeCredential(created.id, 'smpp')).toBe(true);
    expect(await repo.remove(created.id)).toBe(true);
    expect(await repo.findCredential('sip', '1001x')).toBeNull();
    await repo.remove(other.id);
    await repo.updateSettings({ smsQueueLimit: 10 });
  } finally { await pool.end(); }
});
