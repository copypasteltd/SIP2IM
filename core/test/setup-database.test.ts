import { EventEmitter } from 'node:events';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createPgSetupDatabase, setupPgOptions, SetupError } from '../src/setup/index.js';
import { CORE_OWNERSHIP_LOCK_KEY, type OwnershipClient } from '../src/db/ownership.js';

const id = '756df66e-7b75-42b0-a574-ae59375fc3d3';
const database = { host: 'localhost', port: 5432, database: 'test-db', user: 'test-user', password: 'synthetic secret', sslMode: 'require' as const };
class OwnerClient extends EventEmitter {
  connect = vi.fn(async () => {});
  query = vi.fn(async (_sql: string, _values: number[]) => ({ rows: [{ acquired: true }] }));
  end = vi.fn(async () => {});
}
function harness() {
  let inventory: Array<{ kind: string; schema: string; name: string }> = [];
  let owner: { installation_id: string; phase: string } | undefined;
  let admins: Array<{ id: string; username: string; password_hash: string }> = [];
  let fail: ((sql: string) => boolean) | undefined;
  const trace: Array<{ sql: string; values: unknown[] }> = [];
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    trace.push({ sql, values });
    if (fail?.(sql)) throw new Error('driver raw ' + database.password);
    const result = (rows: unknown[], command = 'SELECT') => ({ rows, rowCount: rows.length, command });
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return result([], sql);
    if (sql.includes('FROM pg_catalog.pg_class')) return result(inventory);
    if (sql.startsWith('CREATE TABLE public.sip2im_setup_owner')) { inventory.push({ kind: 'relation', schema: 'public', name: 'sip2im_setup_owner' }); return result([], 'CREATE'); }
    if (sql.startsWith('INSERT INTO public.sip2im_setup_owner')) { owner = { installation_id: String(values[0]), phase: String(values[1]) }; return result([], 'INSERT'); }
    if (sql.startsWith('SELECT installation_id,phase')) return result(owner ? [owner] : []);
    if (sql.startsWith('SELECT 1 FROM public.admin')) return result(admins.slice(0, 1));
    if (sql.startsWith('INSERT INTO public.admin(')) { admins.push({ id: String(values[0]), username: String(values[1]), password_hash: String(values[2]) }); return result([], 'INSERT'); }
    if (sql === 'SELECT id,username,password_hash FROM public.admin') return result(admins);
    if (sql.startsWith('UPDATE public.sip2im_setup_owner')) {
      if (!owner || owner.installation_id !== values[1] || owner.phase !== values[2]) return result([], 'UPDATE');
      owner.phase = String(values[0]); return result([{ installation_id: owner.installation_id }], 'UPDATE');
    }
    return result([], 'SELECT');
  });
  const release = vi.fn();
  const pool = { on: vi.fn(), query, connect: vi.fn(async () => ({ query, release })), end: vi.fn(async () => {}) };
  const ownership = new OwnerClient();
  const createPool = vi.fn((_options: pg.PoolConfig) => pool as unknown as pg.Pool);
  const createOwnershipClient = vi.fn((_options: pg.ClientConfig) => ownership as OwnershipClient);
  const migrate = vi.fn(async (_pool: pg.Pool, _directory: string, assertHeld: () => void = () => {}) => { assertHeld(); });
  const backend = createPgSetupDatabase({ createPool, createOwnershipClient, migrate });
  const allowed = vi.fn(async () => {});
  return { backend, allowed, pool, query, trace, release, ownership, createPool, createOwnershipClient, migrate,
    setInventory: (items: typeof inventory) => { inventory = items; }, setOwner: (value: typeof owner) => { owner = value; },
    setAdmins: (value: typeof admins) => { admins = value; }, setFailure: (value: typeof fail) => { fail = value; }, getAdmins: () => admins };
}
describe('PostgreSQL first-install backend with synthetic driver', () => {
  it.each(['disable', 'require', 'verify-full'] as const)('maps %s explicitly and bounds connection/query/statement/locks', async sslMode => {
    const options = setupPgOptions({ ...database, sslMode });
    expect(options.ssl).toEqual(sslMode === 'disable' ? false : { rejectUnauthorized: sslMode === 'verify-full' });
    expect(options).not.toHaveProperty('sslMode');
    expect(options.connectionTimeoutMillis).toBe(5000); expect(options.query_timeout).toBe(10000); expect(options.statement_timeout).toBe(10000);
    expect(options.options).toContain('lock_timeout=5000'); expect(options.options).toContain('idle_in_transaction_session_timeout=15000');
  });
  it('connection tests issue only a read and always end the pool with sanitized failure', async () => {
    const h = harness(); await h.backend.test(database);
    expect(h.trace).toEqual([{ sql: 'SELECT 1 AS ok', values: [] }]); expect(h.pool.end).toHaveBeenCalledOnce();
    expect(h.createOwnershipClient).not.toHaveBeenCalled();
    h.setFailure(() => true);
    const failure = await h.backend.test(database).catch(error => error);
    expect(failure).toMatchObject({ code: 'DATABASE_UNREACHABLE', stage: 'connect' });
    expect(String(failure)).not.toContain(database.password); expect(failure.cause).toBeUndefined();
  });
  it.each([
    [{ kind: 'relation', schema: 'public', name: 'admin' }],
    [{ kind: 'relation', schema: 'other', name: 'business_data' }],
    [{ kind: 'schema', schema: 'custom', name: 'custom' }],
    [{ kind: 'routine', schema: 'public', name: 'unsafe_function' }],
    [{ kind: 'extension', schema: 'public', name: 'nonstandard' }],
  ])('rejects a pre-existing object inventory before any DDL', async inventory => {
    const h = harness(); h.setInventory([inventory]);
    await expect(h.backend.claim(database, id, h.allowed)).rejects.toMatchObject({ code: 'DATABASE_NOT_EMPTY' });
    expect(h.trace.some(row => row.sql.startsWith('CREATE') || row.sql.startsWith('INSERT'))).toBe(false);
    expect(h.migrate).not.toHaveBeenCalled(); expect(h.ownership.end).toHaveBeenCalledOnce(); expect(h.pool.end).toHaveBeenCalledOnce();
  });
  it.each([undefined, { installation_id: 'somebody-else', phase: 'installing' }, { installation_id: id, phase: 'complete' }])('rejects missing, foreign or completed schema ownership', async owner => {
    const h = harness(); h.setInventory([{ kind: 'relation', schema: 'public', name: 'sip2im_setup_owner' }]); h.setOwner(owner);
    await expect(h.backend.claim(database, id, h.allowed)).rejects.toMatchObject({ code: 'DATABASE_NOT_EMPTY' });
    expect(h.trace.some(row => row.sql.startsWith('CREATE'))).toBe(false);
  });
  it('claims an empty database under runtime ownership, reuses migrations and transaction-locks the first admin', async () => {
    const h = harness(); const session = await h.backend.claim(database, id, h.allowed);
    expect(h.ownership.query.mock.calls[0]).toEqual(['SELECT pg_try_advisory_lock($1) AS acquired', [CORE_OWNERSHIP_LOCK_KEY]]);
    const username = "管理員'); DROP TABLE admin; --"; const hash = 'synthetic hash';
    await session.migrate('synthetic-migrations');
    expect(h.migrate).toHaveBeenCalledExactlyOnceWith(h.pool, 'synthetic-migrations', expect.any(Function));
    const adminId = await session.createAdmin(username, hash);
    const insert = h.trace.find(row => row.sql.startsWith('INSERT INTO public.admin('))!;
    expect(insert.sql).not.toContain(username); expect(insert.values).toEqual([adminId, username, hash]);
    const index = h.trace.indexOf(insert);
    expect(h.trace.slice(0, index).map(row => row.sql)).toContain('LOCK TABLE public.admin IN EXCLUSIVE MODE');
    expect(h.trace[index + 1]?.sql).toBe('COMMIT');
    await session.verify(adminId, username, hash); await session.markComplete(); await session.close();
    expect(h.pool.end).toHaveBeenCalledOnce(); expect(h.ownership.end).toHaveBeenCalledOnce(); expect(h.allowed.mock.calls.length).toBeGreaterThan(4);
    const claim = h.trace.find(row => row.sql.startsWith('INSERT INTO public.sip2im_setup_owner'))!;
    expect(claim.values).toEqual([id, 'installing']);
  });
  it('rejects a previously created administrator under the admin table lock', async () => {
    const h = harness(); const session = await h.backend.claim(database, id, h.allowed);
    h.setAdmins([{ id: 'adm_existing', username: 'existing', password_hash: 'existing synthetic' }]);
    await expect(session.createAdmin('new', 'hash')).rejects.toMatchObject({ code: 'DATABASE_NOT_EMPTY', stage: 'admin' });
    expect(h.trace.some(row => row.sql.startsWith('INSERT INTO public.admin('))).toBe(false);
    await session.close();
  });
  it('checks the exact persisted administrator and never trusts insert acknowledgement alone', async () => {
    const h = harness(); const session = await h.backend.claim(database, id, h.allowed);
    const adminId = await session.createAdmin('original', 'hash'); h.getAdmins()[0]!.username = 'changed';
    await expect(session.verify(adminId, 'original', 'hash')).rejects.toMatchObject({ code: 'SETUP_UNKNOWN', stage: 'verify' });
    await session.close();
  });
  it('fences migrations and new admin writes immediately on lost runtime ownership', async () => {
    const h = harness(); const session = await h.backend.claim(database, id, h.allowed);
    h.ownership.emit('error', new Error('synthetic session lost'));
    await expect(session.migrate('migrations')).rejects.toMatchObject({ code: 'SETUP_UNKNOWN' });
    await expect(session.createAdmin('name', 'hash')).rejects.toMatchObject({ code: 'SETUP_UNKNOWN' });
    expect(h.migrate).not.toHaveBeenCalled(); expect(h.trace.some(row => row.sql.startsWith('INSERT INTO public.admin('))).toBe(false);
    await session.close();
  });
  it('keeps COMMIT uncertainty distinct and destroys the database client', async () => {
    const h = harness(); const session = await h.backend.claim(database, id, h.allowed);
    h.setFailure(sql => sql === 'COMMIT');
    await expect(session.createAdmin('name', 'hash')).rejects.toMatchObject({ code: 'SETUP_UNKNOWN', stage: 'admin' });
    expect(h.release).toHaveBeenLastCalledWith(true); await session.close();
  });
  it('allows same-installation empty schemas but refuses existing admins before migration', async () => {
    const h = harness(); h.setOwner({ installation_id: id, phase: 'installing' });
    h.setInventory([{ kind: 'relation', schema: 'public', name: 'sip2im_setup_owner' }, { kind: 'relation', schema: 'public', name: 'admin' }]);
    h.setAdmins([{ id: 'adm_old', username: 'old', password_hash: 'old hash' }]);
    await expect(h.backend.claim(database, id, h.allowed)).rejects.toMatchObject({ code: 'DATABASE_NOT_EMPTY', stage: 'database' });
    expect(h.migrate).not.toHaveBeenCalled();
    const fresh = harness(); fresh.setOwner({ installation_id: id, phase: 'installing' });
    fresh.setInventory([{ kind: 'relation', schema: 'public', name: 'sip2im_setup_owner' }]);
    const session = await fresh.backend.claim(database, id, fresh.allowed); await session.close();
    expect(fresh.trace.some(row => row.sql.startsWith('CREATE'))).toBe(false);
  });
  it('fences subsequent work when a pooled idle connection emits an error', async () => {
    const h = harness(); const session = await h.backend.claim(database, id, h.allowed);
    const callback = h.pool.on.mock.calls[0]?.[1] as (() => void) | undefined;
    expect(callback).toBeTypeOf('function'); callback!();
    await expect(session.createAdmin('name', 'hash')).rejects.toMatchObject({ code: 'SETUP_UNKNOWN' });
    await session.close();
  });
  it('rejects unavailable Core ownership without touching migrations or schema', async () => {
    const h = harness(); h.ownership.query.mockResolvedValueOnce({ rows: [{ acquired: false }] });
    await expect(h.backend.claim(database, id, h.allowed)).rejects.toMatchObject({ code: 'DATABASE_UNREACHABLE' });
    expect(h.createPool).not.toHaveBeenCalled(); expect(h.ownership.end).toHaveBeenCalledOnce();
  });
});
