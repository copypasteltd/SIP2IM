import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { expect, it } from 'vitest';
import { verifyPassword } from '../src/auth/service.js';
import { sipHa1 } from '../src/access/credentials.js';
import { AccessError, AccessRepository } from '../src/access/repo.js';
import { migrate } from '../src/db/migrate.js';
import { ApiCallRecords } from '../src/access/records.js';
import { ApiSmsRepository } from '../src/access/api-sms.js';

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
    expect(smpp.password).toHaveLength(8);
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

    const records = new ApiCallRecords(pool);
    for (let i = 0; i < 3; i++) await records.write({ protocol: 'smpp', operation: 'submit_sm', direction: 'in', result: i ? 'ok' : 'error', resultCode: i ? null : '0x00000058', peerNumber: '+861380000000' + i, accountName: 'erp' });
    const page1 = await records.list({ limit: 2, protocol: 'smpp' });
    expect(page1.data).toHaveLength(2);
    const page2 = await records.list({ limit: 2, protocol: 'smpp', cursor: page1.nextCursor! });
    expect(page2.data.length).toBeGreaterThanOrEqual(1);
    expect((await records.list({ limit: 50, result: 'error' })).data.every(r => r.result === 'error')).toBe(true);
    expect(await records.purge(1)).toBe(0);

    // API SMS tasks need a device and a ready SIM.
    const dev = 'dev_01M8Q00000000000000000DEV1', sim = 'sim_01M8Q00000000000000000SIM1';
    await pool.query("INSERT INTO device(id,name,enabled) VALUES($1,'Phone',true)", [dev]).catch(async () => {
      const cols = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='device' AND is_nullable='NO' AND column_default IS NULL");
      throw new Error('device columns: ' + cols.rows.map(r => r.column_name).join(','));
    });
    await pool.query("INSERT INTO sim(id,device_id,slot,state) VALUES($1,$2,0,'ready')", [sim, dev]);
    const acc = await repo.create({ name: 'sms-' + Date.now(), permissions: { smsSend: true } });
    const sms = new ApiSmsRepository(pool);
    const first = await sms.submit({ accountId: acc.id, key: 'k1', simId: sim, to: '+8613800000000', body: 'hi', deliveryReport: true, queueLimit: 1 });
    expect('task' in first && first.created).toBe(true);
    const again = await sms.submit({ accountId: acc.id, key: 'k1', simId: sim, to: '+8613800000000', body: 'hi', deliveryReport: true, queueLimit: 1 });
    expect('task' in again && !again.created).toBe(true);
    expect(await sms.submit({ accountId: acc.id, key: 'k1', simId: sim, to: '+8613800000000', body: 'other', deliveryReport: true, queueLimit: 1 })).toEqual({ refused: 'IDEMPOTENCY_CONFLICT' });
    expect(await sms.submit({ accountId: acc.id, key: 'k2', simId: sim, to: '+8613800000001', body: 'x', deliveryReport: false, queueLimit: 1 })).toEqual({ refused: 'QUEUE_FULL' });
    const later = await sms.submit({ accountId: acc.id, key: 'k3', simId: sim, to: '+8613800000002', body: 'later', deliveryReport: false, queueLimit: 1, dueAt: Date.now() + 3_600_000 });
    expect('task' in later && later.task.scheduled).toBe(true);
    const laterId = 'task' in later ? later.task.id : '';
    expect(await sms.dueScheduledDevices()).toEqual([]);
    expect(await sms.replace(laterId, acc.id, 'changed')).toBe('replaced');
    expect((await sms.get(laterId))?.body).toBe('changed');
    expect(await sms.cancel(laterId, 'acc_other')).toBe('not_found');
    expect(await sms.cancel(laterId, acc.id)).toBe('cancelled');
    expect(await sms.cancel(laterId, acc.id)).toBe('too_late');
    expect((await sms.get(laterId))?.errorCode).toBe('CANCELLED');
  } finally { await pool.end(); }
});
