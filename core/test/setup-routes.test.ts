import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { verifyPassword } from '../src/auth/service.js';
import { configSchema } from '../src/config/load.js';
import { createSetupServer, registerSetupRoutes, inspectSetupState, setupStatePaths, SetupError, type SetupDatabase, type SetupDatabaseSession, type SetupFiles, type SetupOptions } from '../src/setup/index.js';

const token = 'synthetic-setup-token-0123456789-ABCDEFG';
const headers = { host: '127.0.0.1:47860', origin: 'http://127.0.0.1:47860', 'x-sip2im-setup-token': token };
const input = () => ({
  database: { host: '127.0.0.1', port: 5432, database: 'sip2im', user: 'sip2im', password: 'DB synthetic "\
密碼', sslMode: 'verify-full' as const },
  admin: { username: ' 管理员 ', password: '  密碼😀é完整十二字元🔑  ', passwordConfirm: '  密碼😀é完整十二字元🔑  ' },
  server: { publicHost: 'sip2im.example.test', bindHost: '127.0.0.1', port: 47860 },
});
class MemoryFiles implements SetupFiles {
  data = new Map<string, string>();
  beforePublish?: (path: string, text: string) => void;
  checkDirectory = vi.fn(async () => {});
  readPrivate = vi.fn(async (path: string) => this.data.get(resolve(path)) ?? null);
  publishPrivate = vi.fn(async (path: string, text: string) => {
    this.beforePublish?.(path, text);
    const name = resolve(path);
    if (this.data.has(name)) throw new Error('EEXIST synthetic');
    this.data.set(name, text);
  });
  acquireLock = vi.fn(async (path: string, installationId: string) => {
    const name = resolve(path); if (this.data.has(name)) throw new SetupError('SETUP_BUSY', 'lock');
    const text = JSON.stringify({ installationId, phase: 'installing' }); this.data.set(name, text);
    let active = true;
    const assertHeld = async () => { if (!active || this.data.get(name) !== text) throw new SetupError('SETUP_BLOCKED', 'state'); };
    return { assertHeld, release: async () => { await assertHeld(); active = false; this.data.delete(name); }, abandon: async () => { active = false; } };
  });
}
const apps: FastifyInstance[] = [];
let sequence = 0;
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
async function fixture(extra: Partial<SetupOptions> = {}) {
  const files = new MemoryFiles();
  const session: SetupDatabaseSession = { migrate: vi.fn(async () => {}), createAdmin: vi.fn(async () => 'adm_synthetic'),
    verify: vi.fn(async () => {}), markComplete: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const database: SetupDatabase = { test: vi.fn(async () => {}), claim: vi.fn(async () => session) };
  const dataDir = resolve('test-private-setup-' + ++sequence);
  const options: SetupOptions = { dataDir, configPath: join(dataDir, 'config.toml'), migrationsDir: 'migrations',
    webDir: 'web-dist', assetsDir: 'assets', setupToken: token, stateGate: async () => 'uninstalled',
    onInstalled: vi.fn(async () => {}), database, files, now: () => 123456789, ...extra };
  const app = createSetupServer(options); apps.push(app);
  return { app, files, session, database, options, paths: setupStatePaths(options) };
}
const post = (app: FastifyInstance, payload = input(), custom: Record<string, string> = headers) => app.inject({ method: 'POST', url: '/api/setup/install', headers: custom, payload });

describe('guarded first-install routes', () => {
  it('publishes only non-sensitive no-store public status without opening a database', async () => {
    const f = await fixture();
    const response = await f.app.inject('/api/setup/status');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: { required: true, phase: 'ready', tokenRequired: true } });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain(token); expect(response.body).not.toContain(f.options.configPath);
    expect(f.database.claim).not.toHaveBeenCalled(); expect(f.database.test).not.toHaveBeenCalled();
  });
  it('returns the actual custom listener on ready and complete status', async () => {
    const f = await fixture({ listenPort: 58123, listenHost: '0.0.0.0' });
    const expected = { serverPort: 58123, bindHost: '0.0.0.0' };
    expect((await f.app.inject('/api/setup/status')).json().data).toEqual({ required: true, phase: 'ready', tokenRequired: true, ...expected });
    const payload = input(); payload.server.port = 58123; payload.server.bindHost = '0.0.0.0';
    expect((await post(f.app, payload)).statusCode).toBe(200);
    expect((await f.app.inject('/api/setup/status')).json().data).toEqual({ required: false, phase: 'complete', tokenRequired: true, ...expected });
    expect((parse(f.files.data.get(f.paths.config)!) as { server: unknown }).server).toMatchObject({ host: '0.0.0.0', port: 58123 });
  });
  it.each(['port', 'bindHost'] as const)('rejects listener %s mismatch before gate or writes and allows corrected install', async field => {
    const stateGate = vi.fn(async () => 'uninstalled' as const);
    const f = await fixture({ listenPort: 47860, listenHost: '127.0.0.1', stateGate });
    const payload = input();
    if (field === 'port') payload.server.port = 58123; else payload.server.bindHost = '0.0.0.0';
    const response = await post(f.app, payload);
    expect(response.statusCode).toBe(400); expect(response.json().error.code).toBe('SETUP_INVALID');
    expect(stateGate).not.toHaveBeenCalled(); expect(f.files.acquireLock).not.toHaveBeenCalled();
    expect(f.files.publishPrivate).not.toHaveBeenCalled(); expect(f.database.claim).not.toHaveBeenCalled(); expect(f.files.data.size).toBe(0);
    expect((await post(f.app, input())).statusCode).toBe(200);
    expect(f.database.claim).toHaveBeenCalledOnce();
  });
  it.each([
    { listenPort: 0 }, { listenPort: 65536 }, { listenPort: 5432.5 }, { listenPort: NaN }, { listenPort: Infinity },
    { listenPort: '47860' as unknown as number }, { listenHost: 'localhost' }, { listenHost: '::' },
    { listenHost: 'http://127.0.0.1' }, { listenHost: '127.0.0.1:47860' },
  ])('rejects invalid injected listener options %j without registering setup', async options => {
    const f = await fixture();
    expect(() => registerSetupRoutes(f.app, { ...f.options, ...options })).toThrow(SetupError);
    expect(f.files.data.size).toBe(0); expect(f.database.claim).not.toHaveBeenCalled();
  });
  it('includes safe listener fields when the external gate is blocked', async () => {
    const f = await fixture({ listenPort: 58123, listenHost: '::1', stateGate: async () => 'blocked' });
    expect((await f.app.inject('/api/setup/status')).json().data).toEqual({ required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED', serverPort: 58123, bindHost: '::1' });
  });
  it.each(['installed', 'blocked'] as const)('requires an explicit external uninstalled gate (%s)', async state => {
    const f = await fixture({ stateGate: async () => state });
    expect((await post(f.app)).json().error.code).toBe('SETUP_BLOCKED');
    expect(f.database.claim).not.toHaveBeenCalled(); expect(f.files.publishPrivate).not.toHaveBeenCalled();
  });
  it('rejects absent, invalid and duplicated credentials on both mutation routes', async () => {
    const f = await fixture();
    for (const url of ['/api/setup/install', '/api/setup/database/test']) for (const credential of [undefined, 'incorrect', token + ',' + token]) {
      const response = await f.app.inject({ method: 'POST', url, headers: { host: headers.host, origin: headers.origin, ...(credential ? { 'x-sip2im-setup-token': credential } : {}) }, payload: input() });
      expect(response.statusCode).toBe(401); expect(response.json().error.code).toBe('SETUP_UNAUTHORIZED');
      expect(response.body).not.toContain(credential ?? token);
    }
    expect(f.database.claim).not.toHaveBeenCalled(); expect(f.database.test).not.toHaveBeenCalled();
  });
  it.each([undefined, 'null', 'https://127.0.0.1:47860', 'http://evil.example', 'http://127.0.0.1:47861',
    'http://127.0.0.1:47860/', 'http://user@127.0.0.1:47860', 'http://127.0.0.1:47860?password=secret'])('rejects cross-origin or malformed Origin %s', async origin => {
    const f = await fixture();
    const { origin: _ignored, ...rest } = headers;
    const response = await post(f.app, input(), { ...rest, ...(origin ? { origin } : {}) });
    expect(response.statusCode).toBe(403); expect(response.json().error.code).toBe('SETUP_ORIGIN');
    expect(f.database.claim).not.toHaveBeenCalled();
  });
  it('ignores forwarded authority and rejects cross-site metadata', async () => {
    const f = await fixture();
    for (const custom of [{ ...headers, origin: 'http://evil.example', 'x-forwarded-host': 'evil.example' }, { ...headers, 'sec-fetch-site': 'cross-site' }])
      expect((await post(f.app, input(), custom)).json().error.code).toBe('SETUP_ORIGIN');
  });
  it('strictly validates nested fields without echoing values or starting installation', async () => {
    const f = await fixture();
    const invalid: unknown[] = [null, {}, { ...input(), extra: token }, { ...input(), database: { ...input().database, extra: token } },
      { ...input(), admin: { ...input().admin, password: '😀'.repeat(11), passwordConfirm: '😀'.repeat(11) } },
      { ...input(), admin: { ...input().admin, passwordConfirm: 'does not match' } },
      { ...input(), server: { ...input().server, port: '47860' } }];
    for (const host of ['postgres://user:secret@db', '/tmp/postgres', 'db:5432', 'host/path', 'a'.repeat(64), '127.0.0.1?sslmode=disable'])
      invalid.push({ ...input(), database: { ...input().database, host } });
    for (const payload of invalid) {
      const response = await f.app.inject({ method: 'POST', url: '/api/setup/install', headers, payload: payload as object });
      expect(response.statusCode).toBe(400); expect(response.json().error.code).toBe('SETUP_INVALID');
      expect(response.body).not.toContain(token); expect(response.body).not.toContain(input().admin.password);
    }
    expect(f.database.claim).not.toHaveBeenCalled(); expect(f.files.acquireLock).not.toHaveBeenCalled();
  });
  it('supports connection tests with exactly a database envelope and fixed errors', async () => {
    const f = await fixture();
    const request = () => f.app.inject({ method: 'POST', url: '/api/setup/database/test', headers, payload: { database: input().database } });
    expect((await request()).json()).toEqual({ data: { ok: true } });
    vi.mocked(f.database.test).mockRejectedValueOnce(new Error('connect ' + input().database.password + token));
    const failure = await request();
    expect(failure.statusCode).toBe(503); expect(failure.json()).toEqual({ error: { code: 'DATABASE_UNREACHABLE', message: 'DATABASE_UNREACHABLE', details: { stage: 'connect' } } });
    expect(failure.body).not.toContain(token); expect(failure.body).not.toContain(input().database.password);
    expect((await request()).statusCode).toBe(200);
    expect((await f.app.inject({ method: 'POST', url: '/api/setup/database/test', headers, payload: input() })).statusCode).toBe(400);
    expect(f.files.publishPrivate).not.toHaveBeenCalled();
  });
  it('installs once, hashes unmodified Unicode passwords, renders runtime config and activates after response', async () => {
    const f = await fixture(); const payload = input();
    const response = await post(f.app, payload);
    expect(response.statusCode).toBe(200); expect(response.json()).toEqual({ data: { phase: 'complete' } });
    expect(f.options.onInstalled).not.toHaveBeenCalled();
    const [username, encoded] = vi.mocked(f.session.createAdmin).mock.calls[0]!;
    expect(username).toBe(payload.admin.username); expect(encoded).not.toBe(payload.admin.password);
    expect(await verifyPassword(encoded, payload.admin.password)).toBe(true);
    expect(f.session.verify).toHaveBeenCalledTimes(2); expect(f.session.close).toHaveBeenCalledOnce();
    const text = f.files.data.get(f.paths.config)!; const parsed = parse(text) as Record<string, unknown>;
    expect(configSchema.safeParse(parsed).success).toBe(true);
    expect(parsed.database).toEqual(payload.database);
    expect(parsed.test).toEqual({ probe_api: false, probe_answer_inbound: false });
    expect(parsed.access).toMatchObject({ sip_enabled: false, smpp_enabled: false });
    expect(parsed.adapters).toMatchObject({ qq: { enabled: false }, telegram: { enabled: false, text_enabled: false } });
    expect(parsed.paths).toEqual({ assets: resolve(f.options.assetsDir), web: resolve(f.options.webDir), run: join(f.options.dataDir, 'run') });
    expect(f.files.data.has(f.paths.lock)).toBe(false);
    for (const name of [f.paths.started, f.paths.completed]) { const marker = f.files.data.get(name)!;
      expect(marker).not.toContain(token); expect(marker).not.toContain(payload.database.password); expect(marker).not.toContain(payload.admin.password); }
    expect(JSON.parse(f.files.data.get(f.paths.started)!).installationId).toBe(JSON.parse(f.files.data.get(f.paths.completed)!).installationId);
    expect((await f.app.inject('/api/setup/status')).json()).toEqual({ data: { required: false, phase: 'complete', tokenRequired: true } });
    expect((await post(f.app)).json().error.code).toBe('SETUP_COMPLETE');
    await new Promise<void>(done => setImmediate(done));
    expect(f.options.onInstalled).toHaveBeenCalledExactlyOnceWith(f.paths.config);
  });
  it('shares a process latch across separate app registrations', async () => {
    const f = await fixture(); let unblock!: () => void; let entered!: () => void;
    const inside = new Promise<void>(done => { entered = done; });
    vi.mocked(f.database.claim).mockImplementationOnce(async () => { entered(); await new Promise<void>(done => { unblock = done; }); return f.session; });
    const other = createSetupServer(f.options); apps.push(other);
    const pending = post(f.app); void pending.then(() => {}); await inside;
    expect((await f.app.inject('/api/setup/status')).json().data.phase).toBe('installing');
    expect((await post(other)).json().error.code).toBe('SETUP_BUSY');
    unblock(); expect((await pending).statusCode).toBe(200); expect(f.database.claim).toHaveBeenCalledOnce();
  });
  it.each(['config', 'completed', 'started', 'failed', 'lock'] as const)('never adopts or overwrites existing %s state', async name => {
    const f = await fixture(); f.files.data.set(f.paths[name], 'existing synthetic record');
    const before = new Map(f.files.data);
    expect((await post(f.app)).json().error.code).toBe('SETUP_BLOCKED');
    expect(f.files.data).toEqual(before); expect(f.database.claim).not.toHaveBeenCalled();
  });
  it('does not adopt an existing platform overlay', async () => {
    const f = await fixture(); f.files.data.set(join(f.options.dataDir, 'platforms.toml'), '[adapters.qq]\nenabled=true');
    expect((await post(f.app)).json().error.code).toBe('SETUP_BLOCKED'); expect(f.database.claim).not.toHaveBeenCalled();
  });
  it.each(['claim', 'migrate', 'createAdmin', 'verify', 'markComplete', 'close'] as const)('blocks all retry and restart after %s fails in-flight', async where => {
    const f = await fixture(); const secretError = new Error('ambiguous ' + token + input().admin.password);
    if (where === 'claim') vi.mocked(f.database.claim).mockRejectedValueOnce(secretError);
    else vi.mocked(f.session[where]).mockRejectedValueOnce(secretError);
    const failure = await post(f.app); expect(failure.statusCode).toBe(500); expect(failure.body).not.toContain(token);
    expect((await f.app.inject('/api/setup/status')).json().data.phase).toBe('blocked');
    expect((await post(f.app)).json().error.code).toBe('SETUP_BLOCKED');
    expect((await inspectSetupState(f.options, f.files)).phase).toBe('blocked');
    const restart = createSetupServer(f.options); apps.push(restart);
    expect((await post(restart)).json().error.code).toBe('SETUP_BLOCKED');
    expect(f.files.data.has(f.paths.started)).toBe(true); expect(f.files.data.has(f.paths.lock)).toBe(true);
    for (const path of [f.paths.started, f.paths.failed]) expect(f.files.data.get(path)).not.toContain(token);
  });
  it('rechecks config and gate after database work before publishing a config', async () => {
    const f = await fixture();
    vi.mocked(f.session.migrate).mockImplementationOnce(async () => { f.files.data.set(f.paths.config, 'concurrent config'); });
    expect((await post(f.app)).json().error.code).toBe('SETUP_BLOCKED');
    expect(f.files.data.get(f.paths.config)).toBe('concurrent config'); expect(f.session.createAdmin).not.toHaveBeenCalled();
    expect(f.session.close).toHaveBeenCalledOnce();
  });
  it('uses atomic no-clobber even when completion appears during the final publish', async () => {
    const f = await fixture(); f.files.beforePublish = path => { if (path === f.paths.completed) f.files.data.set(path, 'other completion'); };
    expect((await post(f.app)).statusCode).toBe(500);
    expect(f.files.data.get(f.paths.completed)).toBe('other completion'); expect((await inspectSetupState(f.options, f.files)).phase).toBe('blocked');
    expect(f.options.onInstalled).not.toHaveBeenCalled();
  });
  it('does not log request secrets even with an injected Fastify logger', async () => {
    const logs: string[] = []; const f = await fixture();
    const app = Fastify({ logger: { level: 'trace', stream: { write: (text: string) => { logs.push(text); } }, serializers: { req: req => ({ headers: req.headers, body: req.body }) } } }); apps.push(app);
    await registerSetupRoutes(app, f.options);
    const response = await post(app, input(), { ...headers, 'x-sip2im-setup-token': token + 'wrong' }); expect(response.statusCode).toBe(401);
    expect(logs.join('')).not.toContain(token); expect(logs.join('')).not.toContain(input().admin.password);
  });
});
