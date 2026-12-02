import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { parse } from 'smol-toml';
import { configSchema } from '../config/load.js';
import { platformConfigPath } from '../config/platforms.js';
import { NativeSetupFiles } from './files.js';
import { SetupError, type SetupFiles, type SetupStatus } from './types.js';

export const SETUP_FILES = { lock: 'setup.lock', started: 'setup.started.json', failed: 'setup.failed.json', completed: 'setup.completed' } as const;
export const configDigest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const common = { installationId: z.string().uuid(), at: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) };
export const startedSchema = z.object({ ...common, phase: z.literal('installing') }).strict();
export const completedSchema = z.object({ ...common, phase: z.literal('complete'), configSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export type StatePaths = { configPath: string; dataDir: string };
export const setupStatePaths = (paths: StatePaths) => ({
  config: resolve(paths.configPath), lock: join(resolve(paths.dataDir), SETUP_FILES.lock),
  started: join(resolve(paths.dataDir), SETUP_FILES.started), failed: join(resolve(paths.dataDir), SETUP_FILES.failed),
  completed: join(resolve(paths.dataDir), SETUP_FILES.completed),
});
export async function readSetupSnapshot(paths: StatePaths, files: SetupFiles) {
  const names = setupStatePaths(paths);
  await files.checkDirectory(resolve(paths.dataDir), false);
  await files.checkDirectory(dirname(names.config), false);
  // Read every relevant name again after asynchronous work before writing; these
  // observations never authorize replacement of an existing destination.
  const config = await files.readPrivate(names.config);
  const started = await files.readPrivate(names.started);
  const failed = await files.readPrivate(names.failed);
  const completed = await files.readPrivate(names.completed);
  const lock = await files.readPrivate(names.lock);
  // A pre-existing overlay could silently re-enable adapters after loading the
  // generated config. First installation never adopts platform credentials.
  const overlay = await files.readPrivate(platformConfigPath(names.config));
  return { config, started, failed, completed, lock, overlay };
}

/** Read-only. A missing config is evidence of absence only, never authorization. */
export async function inspectSetupState(paths: StatePaths, files: SetupFiles = new NativeSetupFiles()): Promise<SetupStatus> {
  try {
    const state = await readSetupSnapshot(paths, files);
    if (state.failed !== null) return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' };
    if (state.completed !== null) {
      const complete = completedSchema.safeParse(JSON.parse(state.completed));
      const start = state.started === null ? null : startedSchema.safeParse(JSON.parse(state.started));
      if (complete.success && start?.success && start.data.installationId === complete.data.installationId &&
          state.config !== null && complete.data.configSha256 === configDigest(state.config) && state.lock === null)
        return { required: false, phase: 'complete', tokenRequired: true };
      return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' };
    }
    if (state.config !== null || state.started !== null || state.lock !== null || state.overlay !== null)
      return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' };
    return { required: true, phase: 'ready', tokenRequired: true };
  } catch { return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' }; }
}

/**
 * Startup-only inspection for an already completed installation. Normal operator
 * edits to a valid private config are supported; this is NEVER an authorization
 * source for setup writes or an answer to the wizard's ambiguous install request.
 * The caller still runs loadConfig(), including its optional platform overlay.
 */
export async function inspectInstalledState(paths: StatePaths, files: SetupFiles = new NativeSetupFiles()): Promise<SetupStatus> {
  try {
    const state = await readSetupSnapshot(paths, files);
    if (state.failed !== null || state.lock !== null || state.started === null || state.completed === null || state.config === null)
      return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' };
    const start = startedSchema.safeParse(JSON.parse(state.started));
    const complete = completedSchema.safeParse(JSON.parse(state.completed));
    if (start.success && complete.success && start.data.installationId === complete.data.installationId && configSchema.safeParse(parse(state.config)).success)
      return { required: false, phase: 'complete', tokenRequired: true };
  } catch { /* Malformed, unsafe and partial state all require local recovery. */ }
  return { required: true, phase: 'blocked', tokenRequired: true, reason: 'SETUP_BLOCKED' };
}

export function assertStatePathsDistinct(paths: StatePaths): void {
  const names = Object.values(setupStatePaths(paths));
  const keys = names.map(name => process.platform === 'win32' ? name.toLowerCase() : name);
  if (new Set(keys).size !== keys.length) throw new SetupError('SETUP_INVALID', 'state');
}
