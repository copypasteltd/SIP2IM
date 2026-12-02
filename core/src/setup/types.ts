import type { SetupDatabaseInput, SetupPaths } from './validation.js';

export type SetupPhase = 'ready' | 'installing' | 'complete' | 'blocked';
export type SetupStage = 'state' | 'lock' | 'journal' | 'connect' | 'database' | 'migrations' | 'admin' | 'verify' | 'config' | 'complete' | 'cleanup' | 'activate';
export type SetupErrorCode = 'SETUP_UNAUTHORIZED' | 'SETUP_ORIGIN' | 'SETUP_INVALID' | 'SETUP_BUSY' | 'SETUP_COMPLETE' | 'DATABASE_UNREACHABLE' | 'DATABASE_NOT_EMPTY' | 'SETUP_BLOCKED' | 'SETUP_FAILED' | 'SETUP_UNKNOWN';

/** Deliberately contains no driver error, credential, path, query or request value. */
export class SetupError extends Error {
  constructor(readonly code: SetupErrorCode, readonly stage: SetupStage) { super(code); this.name = 'SetupError'; }
}
export interface SetupLock { assertHeld(): Promise<void>; release(): Promise<void>; abandon(): Promise<void> }
/** Injectable operations must preserve the native implementation's no-clobber and private-path guarantees. */
export interface SetupFiles {
  checkDirectory(path: string, create: boolean): Promise<void>;
  readPrivate(path: string): Promise<string | null>;
  publishPrivate(path: string, text: string): Promise<void>;
  acquireLock(path: string, installationId: string): Promise<SetupLock>;
}
export interface SetupDatabaseSession {
  migrate(directory: string): Promise<void>;
  createAdmin(username: string, passwordHash: string): Promise<string>;
  verify(adminId: string, username: string, passwordHash: string): Promise<void>;
  markComplete(): Promise<void>;
  close(): Promise<void>;
}
export interface SetupDatabase {
  test(database: SetupDatabaseInput): Promise<void>;
  claim(database: SetupDatabaseInput, installationId: string, assertAllowed: () => Promise<void>): Promise<SetupDatabaseSession>;
}
export interface SetupOptions extends SetupPaths {
  setupToken: string;
  /** Actual setup listener; when provided, the saved server must match it. */
  listenPort?: number;
  listenHost?: string;
  /** Only an externally established uninstalled state authorizes an attempt. */
  stateGate: () => Promise<'uninstalled' | 'installed' | 'blocked'>;
  /** Runs in setImmediate after the successful HTTP response; arrange shutdown in the parent. */
  onInstalled(configPath: string): Promise<void>;
  database?: SetupDatabase;
  files?: SetupFiles;
  now?: () => number;
}
export interface SetupStatus { required: boolean; phase: SetupPhase; tokenRequired: true; reason?: SetupErrorCode; serverPort?: number; bindHost?: string }
export interface SetupController { status(): Promise<SetupStatus> }
