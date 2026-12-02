import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { hashPassword } from '../auth/service.js';
import { NativeSetupFiles } from './files.js';
import { createPgSetupDatabase } from './database.js';
import { assertStatePathsDistinct, completedSchema, configDigest, inspectSetupState, readSetupSnapshot, setupStatePaths, startedSchema } from './state.js';
import { renderSetupConfig, setupDatabaseTestSchema, setupInstallSchema } from './validation.js';
import { SetupError, type SetupController, type SetupDatabaseSession, type SetupLock, type SetupOptions, type SetupStage, type SetupStatus } from './types.js';
export * from './types.js';
export * from './validation.js';
export { NativeSetupFiles } from './files.js';
export { createPgSetupDatabase, setupPgOptions, type PgSetupDependencies } from './database.js';
export { SETUP_FILES, inspectSetupState, inspectInstalledState, setupStatePaths } from './state.js';

// Shared by every route registration in this process, including separate apps.
const busyPaths = new Set<string>();
const keyFor = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
const digestToken = (token: string) => createHash('sha256').update(token, 'utf8').digest();
const errorBody = (cause: SetupError) => ({ error: { code: cause.code, message: cause.code, details: { stage: cause.stage } } });

/** Strict HTTP(S) origin equality, using the actual transport and raw Host only. */
export function setupOriginAllowed(request: Pick<FastifyRequest, 'headers' | 'raw'>): boolean {
  const origin = request.headers.origin;
  const host = request.headers.host;
  if (typeof origin !== 'string' || typeof host !== 'string' || /[\s\/@?#%\\]/.test(host)) return false;
  if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') return false;
  try {
    const protocol = (request.raw.socket as { encrypted?: boolean }).encrypted ? 'https:' : 'http:';
    const actual = new URL(protocol + '//' + host);
    const supplied = new URL(origin);
    return actual.host.length > 0 && supplied.origin === actual.origin && supplied.protocol === protocol &&
      supplied.username === '' && supplied.password === '' && supplied.pathname === '/' && supplied.search === '' && supplied.hash === '' &&
      origin === supplied.origin;
  } catch { return false; }
}

/** Registers routes only; the caller owns listening, static files and activation. */
export function registerSetupRoutes(app: FastifyInstance, options: SetupOptions): SetupController {
  assertStatePathsDistinct(options);
  const { listenPort, listenHost } = options;
  if ((listenPort !== undefined && (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535)) ||
      (listenHost !== undefined && !['127.0.0.1', '0.0.0.0', '::1'].includes(listenHost)))
    throw new SetupError('SETUP_INVALID', 'state');
  const listenerStatus = { ...(listenPort !== undefined ? { serverPort: listenPort } : {}),
    ...(listenHost !== undefined ? { bindHost: listenHost } : {}) };
  if (typeof options.stateGate !== 'function' || typeof options.onInstalled !== 'function' ||
      typeof options.setupToken !== 'string' || Buffer.byteLength(options.setupToken) < 32 || Buffer.byteLength(options.setupToken) > 512 ||
      !/^[\x21-\x7e]+$/.test(options.setupToken)) throw new SetupError('SETUP_INVALID', 'state');
  const files = options.files ?? new NativeSetupFiles();
  const database = options.database ?? createPgSetupDatabase();
  const now = options.now ?? Date.now;
  const paths = setupStatePaths(options);
  const keys = [keyFor(paths.config), keyFor(resolve(options.dataDir))];
  const expectedToken = digestToken(options.setupToken);
  let phase: 'idle' | 'installing' | 'blocked' = 'idle';
  let notify = false;
  const responses = new WeakSet<FastifyRequest>();
  const operations = new Set<Promise<unknown>>();
  const timestamp = () => { const at = now(); if (!Number.isSafeInteger(at) || at < 0) throw new SetupError('SETUP_UNKNOWN', 'journal'); return at; };
  const gate = async () => {
    try { return await options.stateGate() === 'uninstalled'; } catch { return false; }
  };
  const baseStatus = async (): Promise<SetupStatus> => {
    if (phase === 'blocked') return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' };
    if (phase === 'installing') return { required: true, phase: 'installing', tokenRequired: true };
    const state = await inspectSetupState(options, files);
    if (state.phase === 'complete') return state;
    if (!await gate()) return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' };
    return state;
  };
  const status = async (): Promise<SetupStatus> => ({ ...await baseStatus(), ...listenerStatus });
  const requireReady = async () => {
    if (keys.some(key => busyPaths.has(key))) throw new SetupError('SETUP_BUSY', 'state');
    const current = await status();
    if (current.phase !== 'ready') throw new SetupError(current.phase === 'complete' ? 'SETUP_COMPLETE' : current.phase === 'installing' ? 'SETUP_BUSY' : 'SETUP_BLOCKED', 'state');
  };
  const reserve = () => {
    if (keys.some(key => busyPaths.has(key))) throw new SetupError('SETUP_BUSY', 'lock');
    keys.forEach(key => busyPaths.add(key));
    return () => keys.forEach(key => busyPaths.delete(key));
  };
  const run = async <T>(task: () => Promise<T>): Promise<T> => {
    const pending = task(); operations.add(pending);
    try { return await pending; } finally { operations.delete(pending); }
  };
  const recordFailure = async (installationId: string, stage: SetupStage) => {
    try { await files.publishPrivate(paths.failed, JSON.stringify({ installationId, phase: 'blocked', stage, at: timestamp() })); } catch { /* Existing started/lock records already fail closed. */ }
  };
  const install = async (input: import('./validation.js').SetupInstallInput) => {
    await requireReady();
    const release = reserve();
    const installationId = randomUUID();
    let stage: SetupStage = 'lock';
    let lock: SetupLock | undefined;
    let session: SetupDatabaseSession | undefined;
    let journal: string | null = null;
    let expectedConfig: string | null = null;
    let expectedComplete: string | null = null;
    let began = false;
    const assertAllowed = async () => {
      await lock?.assertHeld();
      if (!await gate()) throw new SetupError('SETUP_BLOCKED', 'state');
      const state = await readSetupSnapshot(options, files);
      if (state.config !== expectedConfig || state.completed !== expectedComplete || state.started !== journal || state.failed !== null || state.overlay !== null)
        throw new SetupError('SETUP_BLOCKED', 'state');
      await lock?.assertHeld();
    };
    try {
      phase = 'installing';
      // Rendering/validation never creates state or touches a database.
      const config = renderSetupConfig(input, options);
      await files.checkDirectory(resolve(options.dataDir), true);
      await files.checkDirectory(dirname(paths.config), true);
      lock = await files.acquireLock(paths.lock, installationId);
      await assertAllowed();
      stage = 'journal';
      // If publication is ambiguous, the process must not admit another attempt.
      began = true;
      journal = JSON.stringify(startedSchema.parse({ installationId, phase: 'installing', at: timestamp() }));
      await files.publishPrivate(paths.started, journal);
      await assertAllowed();
      stage = 'connect';
      session = await database.claim(input.database, installationId, assertAllowed);
      await assertAllowed();
      stage = 'migrations';
      await session.migrate(resolve(options.migrationsDir));
      await assertAllowed();
      stage = 'admin';
      const encoded = await hashPassword(input.admin.password);
      await assertAllowed();
      const adminId = await session.createAdmin(input.admin.username, encoded);
      stage = 'verify';
      await session.verify(adminId, input.admin.username, encoded);
      await assertAllowed();
      stage = 'config';
      await files.publishPrivate(paths.config, config);
      expectedConfig = config;
      await assertAllowed();
      await session.verify(adminId, input.admin.username, encoded);
      stage = 'complete';
      await session.markComplete();
      await assertAllowed();
      stage = 'cleanup';
      await session.close(); session = undefined;
      await assertAllowed();
      stage = 'complete';
      expectedComplete = JSON.stringify(completedSchema.parse({ installationId, phase: 'complete', configSha256: configDigest(config), at: timestamp() }));
      await files.publishPrivate(paths.completed, expectedComplete);
      await assertAllowed();
      stage = 'cleanup';
      await lock.release(); lock = undefined;
      const final = await inspectSetupState(options, files);
      if (final.phase !== 'complete' || final.required) throw new SetupError('SETUP_UNKNOWN', 'verify');
      phase = 'idle';
    } catch (error) {
      phase = 'blocked';
      if (session) { try { await session.close(); } catch { stage = 'cleanup'; } }
      if (began) await recordFailure(installationId, stage);
      if (lock) { try { await lock.abandon(); } catch { stage = 'cleanup'; } }
      // A failed attempt retains lock + started as evidence. Never unlink stale
      // locks, delete a configuration, undo an admin or retry an uncertain write.
      throw error instanceof SetupError ? error : new SetupError(began ? 'SETUP_UNKNOWN' : 'SETUP_BLOCKED', stage);
    } finally { release(); }
  };
  const sendError = (reply: FastifyReply, cause: SetupError) => {
    const code = cause.code === 'SETUP_UNAUTHORIZED' ? 401 : cause.code === 'SETUP_ORIGIN' ? 403 : cause.code === 'SETUP_INVALID' ? 400 :
      cause.code === 'DATABASE_UNREACHABLE' ? 503 : ['SETUP_FAILED', 'SETUP_UNKNOWN'].includes(cause.code) ? 500 : 409;
    return reply.code(code).send(errorBody(cause));
  };
  app.register(async scoped => {
    // A scoped silent logger protects an injected logger too. No raw driver errors
    // reach Fastify's error handler or serialized responses.
    scoped.setErrorHandler((_error, _request, reply) => { void sendError(reply, new SetupError('SETUP_INVALID', 'state')); });
    scoped.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer');
      reply.removeHeader('Access-Control-Allow-Origin');
      if (request.method !== 'POST') return;
      const supplied = request.headers['x-sip2im-setup-token'];
      if (typeof supplied !== 'string' || Buffer.byteLength(supplied) > 512 || !timingSafeEqual(expectedToken, digestToken(supplied)))
        return sendError(reply, new SetupError('SETUP_UNAUTHORIZED', 'state'));
      if (!setupOriginAllowed(request)) return sendError(reply, new SetupError('SETUP_ORIGIN', 'state'));
    });
    scoped.addHook('onResponse', async request => {
      if (!responses.has(request) || notify) return;
      notify = true;
      setImmediate(() => { void Promise.resolve().then(() => options.onInstalled(paths.config)).catch(async () => { phase = 'blocked';
        const state = await files.readPrivate(paths.started).catch(() => null);
        if (state) { try { await recordFailure(startedSchema.parse(JSON.parse(state)).installationId, 'activate'); } catch { /* Fail closed in memory. */ } }
      }); });
    });
    scoped.get('/api/setup/status', { logLevel: 'silent' }, async () => ({ data: await status() }));
    scoped.post('/api/setup/database/test', { bodyLimit: 32768, logLevel: 'silent' }, async (request, reply) => {
      const parsed = setupDatabaseTestSchema.safeParse(request.body);
      if (!parsed.success) return sendError(reply, new SetupError('SETUP_INVALID', 'state'));
      return run(async () => {
        let release: (() => void) | undefined;
        try { await requireReady(); release = reserve(); await database.test(parsed.data.database);
          const current = await status(); if (current.phase !== 'ready') throw new SetupError('SETUP_BLOCKED', 'state');
          return { data: { ok: true } };
        } catch (error) { return sendError(reply, error instanceof SetupError ? error : new SetupError('DATABASE_UNREACHABLE', 'connect')); }
        finally { release?.(); }
      });
    });
    scoped.post('/api/setup/install', { bodyLimit: 32768, logLevel: 'silent' }, async (request, reply) => {
      const parsed = setupInstallSchema.safeParse(request.body);
      if (!parsed.success) return sendError(reply, new SetupError('SETUP_INVALID', 'state'));
      if ((listenPort !== undefined && parsed.data.server.port !== listenPort) ||
          (listenHost !== undefined && parsed.data.server.bindHost !== listenHost))
        return sendError(reply, new SetupError('SETUP_INVALID', 'state'));
      return run(async () => {
        try { await install(parsed.data); responses.add(request); return { data: { phase: 'complete' } }; }
        catch (error) { return sendError(reply, error instanceof SetupError ? error : new SetupError('SETUP_UNKNOWN', 'state')); }
      });
    });
  }, { logLevel: 'silent' });
  app.addHook('onClose', async () => { await Promise.allSettled([...operations]); });
  return { status };
}

export function createSetupServer(options: SetupOptions): FastifyInstance {
  const app = Fastify({ logger: false, disableRequestLogging: true, requestIdHeader: false, bodyLimit: 32768 });
  registerSetupRoutes(app, options);
  return app;
}
