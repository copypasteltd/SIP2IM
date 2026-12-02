import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, link, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SetupError, type SetupFiles, type SetupLock } from './types.js';

const blocked = () => new SetupError('SETUP_BLOCKED', 'state');
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const sameFile = (a: { dev: number; ino: number }, b: { dev: number; ino: number }) => a.dev === b.dev && a.ino === b.ino;
const noFollow = constants.O_NOFOLLOW ?? 0;
const privateFile = (value: Stats) => {
  if (!value.isFile() || value.isSymbolicLink() || value.nlink !== 1) throw blocked();
  if (process.platform !== 'win32' && ((value.mode & 0o077) !== 0 || (process.getuid && value.uid !== process.getuid()))) throw blocked();
};

/**
 * POSIX: owner-only directories/files and fsync before atomic hard-link publication.
 * Windows: chmod is not an ACL proof; the parent must provision an owner-only ACL.
 * Reparse/symbolic links, non-files, hard-linked state and unsafe POSIX directories
 * are rejected. Node has no openat directory fence, so an OS user able to rename
 * trusted ancestors remains outside this local-process boundary.
 */
export class NativeSetupFiles implements SetupFiles {
  private async ancestors(path: string, create: boolean): Promise<void> {
    const absolute = resolve(path);
    if (process.platform === 'win32' && (absolute.startsWith('\\\\') || /[<>|?*]/.test(absolute) || absolute.slice(2).includes(':'))) throw blocked();
    const root = parse(absolute).root;
    let current = root;
    for (const part of relative(root, absolute).split(sep).filter(Boolean)) {
      current = join(current, part);
      let value;
      try { value = await lstat(current); } catch (error) {
        if (!absent(error)) throw blocked();
        if (!create) return;
        try { await mkdir(current, { mode: 0o700 }); } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw blocked();
        }
        value = await lstat(current);
      }
      if (!value.isDirectory() || value.isSymbolicLink()) throw blocked();
      // A sticky system temp ancestor is acceptable, never the private leaf.
      if (process.platform !== 'win32' && (value.mode & 0o022) !== 0 && (value.mode & 0o1000) === 0) throw blocked();
    }
  }
  async checkDirectory(path: string, create: boolean): Promise<void> {
    await this.ancestors(path, create);
    let value;
    try { value = await lstat(resolve(path)); } catch (error) { if (absent(error) && !create) return; throw blocked(); }
    if (!value.isDirectory() || value.isSymbolicLink()) throw blocked();
    if (process.platform !== 'win32' && ((value.mode & 0o077) !== 0 || (process.getuid && value.uid !== process.getuid()))) throw blocked();
  }
  private async syncDirectory(path: string): Promise<void> {
    // Opening/syncing a directory is unavailable on Windows; do not claim durable
    // directory metadata there. Existing markers still conservatively block.
    if (process.platform === 'win32') return;
    const directory = await open(path, constants.O_RDONLY | noFollow);
    try { await directory.sync(); } finally { await directory.close(); }
  }
  async readPrivate(path: string): Promise<string | null> {
    await this.checkDirectory(dirname(path), false);
    let before;
    try { before = await lstat(path); } catch (error) { if (absent(error)) return null; throw blocked(); }
    privateFile(before);
    const handle = await open(path, constants.O_RDONLY | noFollow);
    try {
      const current = await handle.stat(); privateFile(current);
      if (!sameFile(before, current) || current.size > 65536) throw blocked();
      const text = await handle.readFile('utf8');
      const after = await lstat(path); privateFile(after);
      if (!sameFile(current, after) || current.size !== after.size) throw blocked();
      return text;
    } finally { await handle.close(); }
  }
  async publishPrivate(path: string, text: string): Promise<void> {
    await this.checkDirectory(dirname(path), true);
    const temporary = join(dirname(path), '.setup-' + randomUUID() + '.tmp');
    let handle: FileHandle | undefined;
    try {
      handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
      await handle.chmod(0o600);
      await handle.writeFile(text, 'utf8');
      await handle.sync();
      await this.checkDirectory(dirname(path), false);
      // link() is atomic and fails if any destination (including a symlink) exists.
      // rename() is intentionally not used: it can clobber a concurrent writer.
      await link(temporary, path);
      await unlink(temporary);
      await this.syncDirectory(dirname(path));
      if (await this.readPrivate(path) !== text) throw blocked();
    } finally {
      await handle?.close();
      try { await unlink(temporary); } catch (error) { if (!absent(error)) throw blocked(); }
    }
  }
  async acquireLock(path: string, installationId: string): Promise<SetupLock> {
    await this.checkDirectory(dirname(path), true);
    let handle: FileHandle;
    try { handle = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new SetupError('SETUP_BUSY', 'lock'); throw blocked(); }
    let closed = false;
    const text = JSON.stringify({ installationId, phase: 'installing' });
    // Once created, an uncertain lock write stays on disk; never auto-reclaim it.
    try { await handle.chmod(0o600); await handle.writeFile(text, 'utf8'); await handle.sync(); await this.syncDirectory(dirname(path)); }
    catch { await handle.close(); throw new SetupError('SETUP_UNKNOWN', 'lock'); }
    const original = await handle.stat();
    const assertHeld = async () => {
      if (closed) throw blocked();
      await this.checkDirectory(dirname(path), false);
      const observed = await lstat(path); privateFile(observed);
      if (!sameFile(original, observed) || await this.readPrivate(path) !== text) throw blocked();
    };
    return {
      assertHeld,
      abandon: async () => { if (!closed) { closed = true; await handle.close(); } },
      release: async () => {
        if (closed) return;
        try { await assertHeld(); await unlink(path); await this.syncDirectory(dirname(path)); }
        finally { closed = true; await handle.close(); }
      },
    };
  }
}
