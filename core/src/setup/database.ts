import pg from 'pg';
import { ulid } from 'ulid';
import { migrate as runMigrations } from '../db/migrate.js';
import { acquireCoreOwnership, type OwnershipClient, type OwnershipGuard } from '../db/ownership.js';
import { transaction } from '../db/pool.js';
import { SetupError, type SetupDatabase, type SetupDatabaseSession } from './types.js';
import type { SetupDatabaseInput } from './validation.js';

const OWNER_TABLE = 'sip2im_setup_owner';
const INVENTORY_SQL = `SELECT 'relation' AS kind, n.nspname AS schema, c.relname AS name
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p','v','m','S','f')
  UNION ALL SELECT 'schema', nspname, nspname FROM pg_catalog.pg_namespace
    WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema')
  UNION ALL SELECT 'routine', n.nspname, p.proname FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  UNION ALL SELECT 'type', n.nspname, t.typname FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND t.typtype IN ('e','d','r')
  UNION ALL SELECT 'extension', 'public', extname FROM pg_catalog.pg_extension WHERE extname <> 'plpgsql'
  UNION ALL SELECT 'large-object', 'public', oid::text FROM pg_catalog.pg_largeobject_metadata`;

/** Host and credentials are discrete fields; never accept a pg URL or socket path. */
export function setupPgOptions(database: SetupDatabaseInput): pg.PoolConfig {
  const { sslMode, ...credentials } = database;
  return { ...credentials, ssl: sslMode === 'disable' ? false : { rejectUnauthorized: sslMode === 'verify-full' },
    max: 2, connectionTimeoutMillis: 5000, query_timeout: 10000, statement_timeout: 10000, keepAlive: true,
    options: '-c search_path=public,pg_catalog -c lock_timeout=5000 -c idle_in_transaction_session_timeout=15000',
    application_name: 'sip2im-setup' };
}
export interface PgSetupDependencies {
  createPool?: (options: pg.PoolConfig) => pg.Pool;
  createOwnershipClient?: (options: pg.ClientConfig) => OwnershipClient;
  migrate?: typeof runMigrations;
}
const fixed = (stage: 'connect' | 'database' | 'migrations' | 'admin' | 'verify' | 'complete' | 'cleanup', error: unknown) =>
  error instanceof SetupError ? error : new SetupError(stage === 'connect' ? 'DATABASE_UNREACHABLE' : 'SETUP_UNKNOWN', stage);
async function boundedClose(close: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([Promise.resolve().then(close), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SetupError('SETUP_UNKNOWN', 'cleanup')), 10000); })]); }
  finally { clearTimeout(timer); }
}

export function createPgSetupDatabase(dependencies: PgSetupDependencies = {}): SetupDatabase {
  const poolFor = dependencies.createPool ?? (options => new pg.Pool(options));
  const ownerFor = dependencies.createOwnershipClient ?? (options => new pg.Client(options));
  const migrate = dependencies.migrate ?? runMigrations;
  return {
    async test(database) {
      let pool: pg.Pool | undefined;
      let failure: unknown;
      try {
        pool = poolFor(setupPgOptions(database));
        pool.on('error', () => { failure = new SetupError('DATABASE_UNREACHABLE', 'connect'); });
        // No schema changes or ownership claims in the connection test.
        await pool.query('SELECT 1 AS ok');
      } catch (error) { failure = fixed('connect', error); }
      try { if (pool) await boundedClose(() => pool!.end()); } catch { failure = new SetupError('DATABASE_UNREACHABLE', 'cleanup'); }
      if (failure) throw failure;
    },
    async claim(database, installationId, assertAllowed) {
      let pool: pg.Pool | undefined;
      let ownership: OwnershipGuard | undefined;
      let ownershipLost = false;
      let closed = false;
      const assertHeld = () => {
        if (closed || ownershipLost || !ownership) throw new SetupError('SETUP_UNKNOWN', 'database');
        ownership.assertHeld();
      };
      const beforeWrite = async () => { assertHeld(); await assertAllowed(); assertHeld(); };
      const close = async () => {
        if (closed) return;
        closed = true;
        let failed = false;
        try { if (pool) await boundedClose(() => pool!.end()); } catch { failed = true; }
        try { if (ownership) await ownership.close(); } catch { failed = true; }
        if (failed) throw new SetupError('SETUP_UNKNOWN', 'cleanup');
      };
      try {
        await assertAllowed();
        ownership = await acquireCoreOwnership(database, () => { ownershipLost = true; },
          () => ownerFor(setupPgOptions(database)), 5000, 2000);
        await beforeWrite();
        pool = poolFor(setupPgOptions(database));
        pool.on('error', () => { ownershipLost = true; });
        await transaction(pool, async client => {
          await beforeWrite();
          const objects = await client.query<{kind: string; schema: string; name: string}>(INVENTORY_SQL);
          const hasOwner = objects.rows.some(row => row.kind === 'relation' && row.schema === 'public' && row.name === OWNER_TABLE);
          if (hasOwner) {
            const owner = await client.query('SELECT installation_id,phase FROM public.sip2im_setup_owner FOR UPDATE');
            if (owner.rows.length !== 1 || owner.rows[0]?.installation_id !== installationId || owner.rows[0]?.phase !== 'installing')
              throw new SetupError('DATABASE_NOT_EMPTY', 'database');
          } else {
            if (objects.rows.length) throw new SetupError('DATABASE_NOT_EMPTY', 'database');
            await beforeWrite();
            // All object names and DDL are fixed source text. User values are bound.
            await client.query(
              'CREATE TABLE public.sip2im_setup_owner (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), installation_id text NOT NULL, phase text NOT NULL CHECK(phase IN (\'installing\',\'complete\')))');
            await client.query('INSERT INTO public.sip2im_setup_owner(singleton,installation_id,phase) VALUES (true,$1,$2)', [installationId, 'installing']);
          }
          // Even a matching installation marker never authorizes modifying an
          // already provisioned administrator database. Inspect before migrations.
          if (objects.rows.some(row => row.kind === 'relation' && row.schema === 'public' && row.name === 'admin')) {
            const existing = await client.query('SELECT 1 FROM public.admin LIMIT 1');
            if (existing.rowCount !== 0) throw new SetupError('DATABASE_NOT_EMPTY', 'database');
          }
          await beforeWrite();
        }, assertHeld);
        const activePool = pool;
        const ownerMatches = async (phase: 'installing' | 'complete' = 'installing') => {
          assertHeld();
          const result = await activePool.query('SELECT installation_id,phase FROM public.sip2im_setup_owner');
          if (result.rows.length !== 1 || result.rows[0]?.installation_id !== installationId || result.rows[0]?.phase !== phase)
            throw new SetupError('DATABASE_NOT_EMPTY', 'verify');
          assertHeld();
        };
        const session: SetupDatabaseSession = {
          async migrate(directory) {
            try { await beforeWrite(); await ownerMatches(); await migrate(activePool, directory, assertHeld); await ownerMatches(); }
            catch (error) { throw fixed('migrations', error); }
          },
          async createAdmin(username, passwordHash) {
            try {
              const id = 'adm_' + ulid();
              await beforeWrite();
              await transaction(activePool, async client => {
                await client.query('LOCK TABLE public.admin IN EXCLUSIVE MODE');
                await beforeWrite();
                const existing = await client.query('SELECT 1 FROM public.admin LIMIT 1');
                if (existing.rowCount !== 0) throw new SetupError('DATABASE_NOT_EMPTY', 'admin');
                const owner = await client.query('SELECT installation_id,phase FROM public.sip2im_setup_owner FOR UPDATE');
                if (owner.rows.length !== 1 || owner.rows[0]?.installation_id !== installationId || owner.rows[0]?.phase !== 'installing')
                  throw new SetupError('DATABASE_NOT_EMPTY', 'admin');
                await beforeWrite();
                await client.query('INSERT INTO public.admin(id,username,password_hash) VALUES ($1,$2,$3)', [id, username, passwordHash]);
                await beforeWrite();
              }, assertHeld);
              return id;
            } catch (error) { throw fixed('admin', error); }
          },
          async verify(adminId, username, passwordHash) {
            try {
              await beforeWrite(); await ownerMatches();
              const result = await activePool.query('SELECT id,username,password_hash FROM public.admin');
              if (result.rows.length !== 1 || result.rows[0]?.id !== adminId || result.rows[0]?.username !== username || result.rows[0]?.password_hash !== passwordHash)
                throw new SetupError('SETUP_UNKNOWN', 'verify');
              assertHeld();
            } catch (error) { throw fixed('verify', error); }
          },
          async markComplete() {
            try {
              await beforeWrite();
              const result = await activePool.query('UPDATE public.sip2im_setup_owner SET phase=$1 WHERE installation_id=$2 AND phase=$3 RETURNING installation_id', ['complete', installationId, 'installing']);
              if (result.rows.length !== 1 || result.rows[0]?.installation_id !== installationId) throw new SetupError('SETUP_UNKNOWN', 'complete');
              await ownerMatches('complete');
            } catch (error) { throw fixed('complete', error); }
          },
          close,
        };
        return session;
      } catch (error) {
        let failure = fixed(ownership ? 'database' : 'connect', error);
        try { await close(); } catch { failure = new SetupError('SETUP_UNKNOWN', 'cleanup'); }
        throw failure;
      }
    },
  };
}
