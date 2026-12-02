/** Setup uses its own unauthenticated, non-cached transport. Never send the admin session. */
export type SslMode = 'disable' | 'require' | 'verify-full';
export interface SetupDatabase { host: string; port: number; database: string; user: string; password: string; sslMode: SslMode }
export interface SetupInstall { database: SetupDatabase; admin: { username: string; password: string; passwordConfirm: string }; server: { publicHost: string; bindHost: string; port: number } }
export interface SetupStatus { required: boolean; phase: 'ready' | 'installing' | 'complete' | 'blocked'; tokenRequired: boolean; version?: string; serverPort?: number; bindHost?: '127.0.0.1' | '0.0.0.0' | '::1' }
const codes = ['SETUP_UNAUTHORIZED', 'SETUP_ORIGIN', 'SETUP_INVALID', 'SETUP_BUSY', 'SETUP_COMPLETE', 'DATABASE_UNREACHABLE', 'DATABASE_NOT_EMPTY', 'SETUP_BLOCKED', 'SETUP_FAILED', 'SETUP_UNKNOWN'] as const;
export type SetupErrorCode = typeof codes[number];
export class SetupRequestError extends Error {
  constructor(readonly code: SetupErrorCode) { super(code); this.name = 'SetupRequestError'; }
}
const object = (value: unknown): Record<string, unknown> | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
async function send(path: string, signal: AbortSignal, token?: string, body?: unknown): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(path, { method: body === undefined ? 'GET' : 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json', 'X-SIP2IM-Setup-Token': token ?? '' }, body: JSON.stringify(body) }) });
  } catch { throw new SetupRequestError('SETUP_UNKNOWN'); }
  let envelope: Record<string, unknown> | undefined;
  try { envelope = object(await response.json()); } catch { /* HTML during service handover is not an install receipt. */ }
  if (!response.ok) {
    const code = object(envelope?.error)?.code;
    throw new SetupRequestError(codes.find(candidate => candidate === code) ?? 'SETUP_UNKNOWN');
  }
  const data = object(envelope?.data);
  if (!data) throw new SetupRequestError('SETUP_UNKNOWN');
  return data;
}
export async function readSetupStatus(signal: AbortSignal): Promise<SetupStatus> {
  const data = await send('/api/setup/status', signal);
  if (typeof data.required !== 'boolean' || typeof data.tokenRequired !== 'boolean' || typeof data.phase !== 'string' || !['ready', 'installing', 'complete', 'blocked'].includes(data.phase)) throw new SetupRequestError('SETUP_UNKNOWN');
  // The normal Core listener no longer requires a setup token after handover.
  // An unfinished installation must still require its token; contradictory states fail closed.
  if (data.required ? !data.tokenRequired || data.phase === 'complete' : data.phase !== 'complete') throw new SetupRequestError('SETUP_UNKNOWN');
  if (data.serverPort !== undefined && (typeof data.serverPort !== 'number' || !Number.isInteger(data.serverPort) || data.serverPort < 1 || data.serverPort > 65535)) throw new SetupRequestError('SETUP_UNKNOWN');
  if (data.bindHost !== undefined && data.bindHost !== '127.0.0.1' && data.bindHost !== '0.0.0.0' && data.bindHost !== '::1') throw new SetupRequestError('SETUP_UNKNOWN');
  return { required: data.required, phase: data.phase as SetupStatus['phase'], tokenRequired: data.tokenRequired,
    ...(typeof data.serverPort === 'number' ? { serverPort: data.serverPort } : {}),
    ...(data.bindHost !== undefined ? { bindHost: data.bindHost } : {}),
    ...(typeof data.version === 'string' && data.version.length <= 64 ? { version: data.version } : {}) };
}
export async function testSetupDatabase(database: SetupDatabase, token: string, signal: AbortSignal): Promise<void> {
  const data = await send('/api/setup/database/test', signal, token, { database });
  if (data.ok !== true) throw new SetupRequestError('SETUP_UNKNOWN');
}
export async function installSetup(payload: SetupInstall, token: string, signal: AbortSignal): Promise<void> {
  const data = await send('/api/setup/install', signal, token, payload);
  if (data.phase !== 'complete') throw new SetupRequestError('SETUP_UNKNOWN');
}
export function setupErrorCode(error: unknown): SetupErrorCode { return error instanceof SetupRequestError ? error.code : 'SETUP_UNKNOWN'; }
