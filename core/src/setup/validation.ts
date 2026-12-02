import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { stringify } from 'smol-toml';
import { z } from 'zod';
import { configSchema } from '../config/load.js';

const scalarText = (value: string) => !/[\uD800-\uDFFF]/u.test(value);
export const validSetupHost = (value: string): boolean => {
  if (!value || value.length > 253 || /[\s\/@?#%\\]/u.test(value)) return false;
  if (isIP(value)) return true;
  const hostname = value.endsWith('.') ? value.slice(0, -1) : value;
  return hostname.split('.').every(label => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
};
const host = z.string().max(253).refine(validSetupHost);
const port = z.number().int().min(1).max(65535);
const identifier = z.string().min(1).max(63).refine(value => scalarText(value) && Buffer.byteLength(value, 'utf8') <= 63 && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value));
const secret = z.string().min(1).max(4096).refine(value => scalarText(value) && !value.includes('\0'));
const password = secret.refine(value => [...value].length >= 12 && [...value].length <= 1024);

export const setupDatabaseSchema = z.object({
  host, port, database: identifier, user: identifier, password: secret,
  sslMode: z.enum(['disable', 'require', 'verify-full']),
}).strict();
export const setupDatabaseTestSchema = z.object({ database: setupDatabaseSchema }).strict();
export const setupInstallSchema = z.object({
  database: setupDatabaseSchema,
  admin: z.object({
    username: z.string().min(1).max(128).refine(value => scalarText(value) && [...value].length <= 64 && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value)),
    password, passwordConfirm: secret,
  }).strict().refine(value => value.password === value.passwordConfirm),
  server: z.object({ publicHost: host, bindHost: host, port }).strict(),
}).strict();
export type SetupDatabaseInput = z.infer<typeof setupDatabaseSchema>;
export type SetupInstallInput = z.infer<typeof setupInstallSchema>;
export interface SetupPaths { configPath: string; dataDir: string; migrationsDir: string; webDir: string; assetsDir: string }

/** smol-toml escapes quotes, backslashes, controls and Unicode without changing credentials. */
export function renderSetupConfig(input: SetupInstallInput, paths: SetupPaths): string {
  const run = join(resolve(paths.dataDir), 'run');
  const document = {
    server: { host: input.server.bindHost, port: input.server.port, public_host: input.server.publicHost },
    database: { ...input.database },
    paths: { assets: resolve(paths.assetsDir), web: resolve(paths.webDir), run },
    adapters: {
      qq: { enabled: false, socket: join(run, 'qq.sock') },
      telegram: { enabled: false, socket: join(run, 'telegram.sock'), api_id: 0, api_hash: '',
        text_enabled: false, sms_commands_enabled: false, sms_forward_enabled: false, alert_push_enabled: false, session_mode: 'memory' },
    },
    test: { probe_api: false, probe_answer_inbound: false },
    access: { host: input.server.publicHost, sip_enabled: false, smpp_enabled: false },
  };
  // Validate the actual runtime shape; serialize the original so a schema version
  // cannot silently strip the explicit sslMode requested for the new installation.
  configSchema.parse(document);
  return '# SIP2IM first installation. Contains credentials; owner access only.\n' + stringify(document);
}
