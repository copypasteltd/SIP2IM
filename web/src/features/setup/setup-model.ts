import type { SetupDatabase, SetupInstall, SslMode } from './setup-api';
export interface SetupDraft {
  token: string; host: string; databasePort: string; database: string; user: string; databasePassword: string; sslMode: SslMode;
  username: string; password: string; passwordConfirm: string; publicHost: string; bindHost: string; serverPort: string;
}
export type SetupField = keyof SetupDraft;
export type ValidationKey = 'required' | 'port' | 'passwordLength' | 'passwordMatch' | 'hostOnly';
export type FieldErrors = Partial<Record<SetupField, ValidationKey>>;
export const DATABASE_FIELDS: ReadonlySet<SetupField> = new Set(['token', 'host', 'databasePort', 'database', 'user', 'databasePassword', 'sslMode']);
export function initialSetupDraft(): SetupDraft {
  return { token: '', host: '127.0.0.1', databasePort: '5432', database: 'sip2im', user: 'sip2im', databasePassword: '', sslMode: 'disable',
    username: '', password: '', passwordConfirm: '', publicHost: typeof location === 'undefined' ? 'localhost' : location.hostname || 'localhost', bindHost: '127.0.0.1', serverPort: '47860' };
}
export function withoutSecrets(draft: SetupDraft): SetupDraft { return { ...draft, token: '', databasePassword: '', password: '', passwordConfirm: '' }; }
export function validPort(value: string): boolean { return /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535; }
export function validHost(value: string): boolean {
  if (value.length > 253 || /[\s/\\?#@\[\]%]/.test(value)) return false;
  if (value.includes(':')) {
    if (!/^[0-9a-fA-F:]+$/.test(value)) return false;
    try { return new URL('http://[' + value + ']/').hostname.length > 0; } catch { return false; }
  }
  return value.split('.').every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
}
export function validateSetup(draft: SetupDraft, throughStep: number): FieldErrors {
  const errors: FieldErrors = {};
  if (!draft.token.trim()) errors.token = 'required';
  if (throughStep >= 1) {
    for (const field of ['host', 'database', 'user'] as const) if (!draft[field].trim()) errors[field] = 'required';
    if (!draft.databasePassword) errors.databasePassword = 'required';
    if (!validPort(draft.databasePort)) errors.databasePort = 'port';
  }
  if (throughStep >= 2) {
    if (!draft.username.trim()) errors.username = 'required';
    if (Array.from(draft.password).length < 12) errors.password = 'passwordLength';
    if (draft.passwordConfirm !== draft.password || !draft.passwordConfirm) errors.passwordConfirm = 'passwordMatch';
    for (const field of ['publicHost', 'bindHost'] as const) {
      if (!draft[field].trim()) errors[field] = 'required';
      else if (!validHost(draft[field])) errors[field] = 'hostOnly';
    }
    if (!validPort(draft.serverPort)) errors.serverPort = 'port';
  }
  return errors;
}
export function databasePayload(draft: SetupDraft): SetupDatabase {
  return { host: draft.host, port: Number(draft.databasePort), database: draft.database, user: draft.user, password: draft.databasePassword, sslMode: draft.sslMode };
}
export function installPayload(draft: SetupDraft): SetupInstall {
  return { database: databasePayload(draft), admin: { username: draft.username, password: draft.password, passwordConfirm: draft.passwordConfirm },
    server: { publicHost: draft.publicHost, bindHost: draft.bindHost, port: Number(draft.serverPort) } };
}
