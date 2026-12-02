import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm, lstat, chmod, symlink, link, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeSetupFiles, inspectSetupState, inspectInstalledState, setupStatePaths, renderSetupConfig } from '../src/setup/index.js';
import { configDigest } from '../src/setup/state.js';

const roots: string[] = [];
const id = 'db3ba590-4dcc-4511-b790-c2354d484c9e';
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'sip2im-setup-security-')); roots.push(root);
  const dataDir = join(root, 'private');
  return { root, dataDir, configPath: join(dataDir, 'config.toml'), files: new NativeSetupFiles() };
}
describe('native private setup storage', () => {
  it('publishes complete contents atomically and never replaces an existing config or completed marker', async () => {
    const f = await fixture();
    await f.files.publishPrivate(f.configPath, 'synthetic original');
    await expect(f.files.publishPrivate(f.configPath, 'synthetic replacement')).rejects.toBeDefined();
    expect(await readFile(f.configPath, 'utf8')).toBe('synthetic original');
    const completed = join(f.dataDir, 'setup.completed');
    await f.files.publishPrivate(completed, 'synthetic complete');
    await expect(f.files.publishPrivate(completed, 'replacement')).rejects.toBeDefined();
    expect(await readFile(completed, 'utf8')).toBe('synthetic complete');
    expect((await readdir(f.dataDir)).sort()).toEqual(['config.toml', 'setup.completed']);
    if (process.platform !== 'win32') {
      expect((await lstat(f.dataDir)).mode & 0o777).toBe(0o700);
      expect((await lstat(f.configPath)).mode & 0o777).toBe(0o600);
    }
  });
  it('allows only one exclusive file lock and preserves abandoned locks across new instances', async () => {
    const f = await fixture(); const name = join(f.dataDir, 'setup.lock');
    const lock = await f.files.acquireLock(name, id); await lock.assertHeld();
    await expect(new NativeSetupFiles().acquireLock(name, id)).rejects.toMatchObject({ code: 'SETUP_BUSY' });
    await lock.abandon();
    await expect(lock.assertHeld()).rejects.toBeDefined();
    await expect(new NativeSetupFiles().acquireLock(name, id)).rejects.toMatchObject({ code: 'SETUP_BUSY' });
    expect(JSON.parse(await readFile(name, 'utf8'))).toEqual({ installationId: id, phase: 'installing' });
  });
  it('releases only its own unchanged lock and detects identity replacement', async () => {
    const f = await fixture(); const name = join(f.dataDir, 'setup.lock');
    const lock = await f.files.acquireLock(name, id); await lock.release(); await lock.release();
    expect(await f.files.readPrivate(name)).toBeNull();
    const second = await f.files.acquireLock(name, id);
    await writeFile(name, 'different lock', { mode: 0o600 });
    await expect(second.release()).rejects.toBeDefined();
    expect(await readFile(name, 'utf8')).toBe('different lock');
  });
  it('rejects a linked directory without traversing it and rejects linked or non-file destinations', async () => {
    const f = await fixture(); const real = join(f.root, 'real'); await mkdir(real, { mode: 0o700 });
    // Directory junctions work on native Windows without Developer Mode.
    await symlink(real, f.dataDir, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(f.files.publishPrivate(f.configPath, 'never written')).rejects.toBeDefined();
    expect(await readdir(real)).toEqual([]);
    expect((await inspectSetupState(f)).phase).toBe('blocked');
  });
  it('rejects hard-linked and directory state files without overwriting them', async () => {
    const f = await fixture(); await mkdir(f.dataDir, { mode: 0o700 });
    const source = join(f.dataDir, 'source'); await writeFile(source, 'original', { mode: 0o600 });
    await link(source, f.configPath);
    await expect(f.files.readPrivate(f.configPath)).rejects.toBeDefined();
    await expect(f.files.publishPrivate(f.configPath, 'replacement')).rejects.toBeDefined();
    expect(await readFile(source, 'utf8')).toBe('original');
    await mkdir(join(f.dataDir, 'setup.completed'));
    expect((await inspectSetupState(f)).phase).toBe('blocked');
  });
  it.skipIf(process.platform === 'win32')('rejects unsafe existing POSIX leaves and shared writable ancestors', async () => {
    const f = await fixture(); await mkdir(f.dataDir, { mode: 0o755 });
    await expect(f.files.publishPrivate(f.configPath, 'never written')).rejects.toBeDefined();
    await chmod(f.dataDir, 0o700); await writeFile(f.configPath, 'public synthetic', { mode: 0o644 });
    await expect(f.files.readPrivate(f.configPath)).rejects.toBeDefined();
    await chmod(f.configPath, 0o600); await chmod(f.root, 0o777);
    await expect(f.files.readPrivate(f.configPath)).rejects.toBeDefined();
  });
  it('supports valid private config edits only in startup inspection while setup remains blocked', async () => {
    const f = await fixture(); const names = setupStatePaths(f);
    const payload = { database: { host: 'localhost', port: 5432, database: 'synthetic', user: 'synthetic', password: 'synthetic', sslMode: 'disable' as const },
      admin: { username: 'synthetic', password: 'synthetic-password', passwordConfirm: 'synthetic-password' },
      server: { publicHost: 'localhost', bindHost: '127.0.0.1', port: 47860 } };
    const config = renderSetupConfig(payload, { ...f, webDir: 'web', assetsDir: 'assets', migrationsDir: 'migrations' });
    await f.files.publishPrivate(names.started, JSON.stringify({ installationId: id, phase: 'installing', at: 100 }));
    await f.files.publishPrivate(names.config, config);
    await f.files.publishPrivate(names.completed, JSON.stringify({ installationId: id, phase: 'complete', configSha256: configDigest(config), at: 101 }));
    const edited = renderSetupConfig({ ...payload, server: { ...payload.server, publicHost: 'edited.example.test' } }, { ...f, webDir: 'web', assetsDir: 'assets', migrationsDir: 'migrations' });
    await writeFile(names.config, edited, { mode: 0o600 });
    expect((await inspectInstalledState(f)).phase).toBe('complete');
    expect((await inspectSetupState(f)).phase).toBe('blocked');
    await writeFile(names.config, 'invalid config', { mode: 0o600 });
    expect((await inspectInstalledState(f)).phase).toBe('blocked');
    await writeFile(names.config, edited, { mode: 0o600 });
    await f.files.publishPrivate(names.failed, JSON.stringify({ phase: 'blocked' }));
    expect((await inspectInstalledState(f)).phase).toBe('blocked');
  });
  it('recognizes completion only when both markers and exact private config agree', async () => {
    const f = await fixture(); const names = setupStatePaths(f);
    expect((await inspectSetupState(f)).phase).toBe('ready');
    await f.files.publishPrivate(names.started, JSON.stringify({ installationId: id, phase: 'installing', at: 100 }));
    expect((await inspectSetupState(f)).phase).toBe('blocked');
    const config = 'synthetic private config'; await f.files.publishPrivate(names.config, config);
    await f.files.publishPrivate(names.completed, JSON.stringify({ installationId: id, phase: 'complete', configSha256: configDigest(config), at: 101 }));
    expect(await inspectSetupState(f)).toEqual({ required: false, phase: 'complete', tokenRequired: true });
    await writeFile(names.config, 'changed config', { mode: 0o600 });
    expect((await inspectSetupState(f)).phase).toBe('blocked');
  });
});
