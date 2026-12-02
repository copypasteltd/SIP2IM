import { ApiError, request } from './client';

/** Public frozen email contract only; credentials have no readback type. */
export type EmailSecurity = 'tls' | 'starttls';
export type EmailConfig = {
  enabled: boolean; smsForwardEnabled: boolean; smsCommandsEnabled: boolean; alertsEnabled: boolean;
  smtp: { host: string; port: number; security: EmailSecurity; username: string; from: string; recipients: string[] };
  pop3: { host: string; port: number; security: EmailSecurity; username: string; mailboxAddress: string; allowedSenders: string[]; pollIntervalSec: number };
  alerts: { minSeverity: 'warning' | 'critical'; reminderIntervalSec: number };
};
export const emailReasons = ['DISABLED', 'NOT_CONFIGURED', 'CONFIG_CHANGED', 'OWNERSHIP_LOST', 'AUTH_FAILED', 'TLS_FAILED', 'TRANSPORT_ERROR', 'PROTOCOL_ERROR', 'DEADLINE_EXCEEDED', 'UPSTREAM_REJECTED', 'UPSTREAM_ACCEPTED', 'UNKNOWN_RESULT', 'INTERRUPTED_BEFORE_HANDOFF', 'INTERRUPTED_AFTER_HANDOFF', 'COMMIT_UNKNOWN', 'UIDL_REQUIRED', 'MAILBOX_LIMIT', 'MAILBOX_INVALID', 'BASELINE_REQUIRED', 'COMMAND_REJECTED', 'READY', 'NOT_OBSERVED'] as const;
export type EmailReason = typeof emailReasons[number];
export type EmailObservation = { state: 'disabled' | 'unknown' | 'ready' | 'auth_failed' | 'tls_failed' | 'unavailable'; reason: EmailReason; observedAt: number | null };
export type EmailHealth = { smtp: EmailObservation; pop3: EmailObservation; mailbox: { state: 'uninitialized' | 'ready' | 'blocked'; reason: EmailReason; observedAt: number | null }; delivery: 'unobserved' };
export type EmailReadback = {
  schemaVersion: 1; revision: number; scope: { installationId: string; epoch: string; keyId: string; revision: number }; config: EmailConfig;
  secrets: { smtpPasswordSet: boolean; pop3PasswordSet: boolean; commandKeySet: boolean }; health: EmailHealth;
};
export type EmailForwardProjection = { schemaVersion: 1; state: 'not_observed' | 'accepted' | 'rejected' | 'unknown' | 'suppressed'; reason: EmailReason | null; stage: 'admission' | 'handoff' | 'settled' | 'recovery' | null; settledAt: string | null; noRetry: true };
export type GeneratedEmailCommand = { requestId: string; expiresAt: number; to: string; subject: string; body: string };
export type EmailWrite = { expectedRevision: number; config: EmailConfig; secrets?: { smtpPassword?: string | null; pop3Password?: string | null; commandKey?: string | null } };
export type EmailCommandInput = { deviceId: string; simId: string; to: string; body: string; requestId?: string; expiresInSec?: number };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 1024): value is string => typeof value === 'string' && value.length <= max && !value.includes('\u0000') && !/[\r\n]/u.test(value);
const integer = (value: unknown, min: number, max: number): value is number => Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const timestamp = (value: unknown): value is number | null => value === null || integer(value, 0, 8.64e15);
const reason = (value: unknown): value is EmailReason => emailReasons.includes(value as EmailReason);
const security = (value: unknown) => value === 'tls' || value === 'starttls';
const texts = (value: unknown, max: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(item => text(item, 254));

function readConfig(value: unknown): EmailConfig | null {
  if (!record(value) || !record(value.smtp) || !record(value.pop3) || !record(value.alerts)) return null;
  const { smtp, pop3, alerts } = value;
  if (!['enabled', 'smsForwardEnabled', 'smsCommandsEnabled', 'alertsEnabled'].every(key => typeof value[key] === 'boolean') ||
      !text(smtp.host, 253) || !integer(smtp.port, 1, 65535) || !security(smtp.security) || !text(smtp.username, 256) || !text(smtp.from, 254) || !texts(smtp.recipients, 8) ||
      !text(pop3.host, 253) || !integer(pop3.port, 1, 65535) || !security(pop3.security) || !text(pop3.username, 256) || !text(pop3.mailboxAddress, 254) || !texts(pop3.allowedSenders, 32) || !integer(pop3.pollIntervalSec, 30, 3600) ||
      !['warning', 'critical'].includes(String(alerts.minSeverity)) || !integer(alerts.reminderIntervalSec, 300, 86400)) return null;
  // Copy only the public contract; never retain unexpected response fields or secrets.
  return {
    enabled: value.enabled as boolean, smsForwardEnabled: value.smsForwardEnabled as boolean, smsCommandsEnabled: value.smsCommandsEnabled as boolean, alertsEnabled: value.alertsEnabled as boolean,
    smtp: { host: smtp.host, port: smtp.port, security: smtp.security as EmailSecurity, username: smtp.username, from: smtp.from, recipients: [...smtp.recipients] },
    pop3: { host: pop3.host, port: pop3.port, security: pop3.security as EmailSecurity, username: pop3.username, mailboxAddress: pop3.mailboxAddress, allowedSenders: [...pop3.allowedSenders], pollIntervalSec: pop3.pollIntervalSec },
    alerts: { minSeverity: alerts.minSeverity as EmailConfig['alerts']['minSeverity'], reminderIntervalSec: alerts.reminderIntervalSec },
  };
}
function readHealth(value: unknown): EmailHealth | null {
  if (!record(value) || !record(value.smtp) || !record(value.pop3) || !record(value.mailbox) || value.delivery !== 'unobserved') return null;
  for (const item of [value.smtp, value.pop3]) {
    if (!['disabled', 'unknown', 'ready', 'auth_failed', 'tls_failed', 'unavailable'].includes(String(item.state)) || !reason(item.reason) || !timestamp(item.observedAt)) return null;
  }
  if (!['uninitialized', 'ready', 'blocked'].includes(String(value.mailbox.state)) || !reason(value.mailbox.reason) || !timestamp(value.mailbox.observedAt)) return null;
  const smtp = value.smtp as unknown as EmailHealth['smtp'], pop3 = value.pop3 as unknown as EmailHealth['pop3'], mailbox = value.mailbox as unknown as EmailHealth['mailbox'];
  return { smtp: { state: smtp.state, reason: smtp.reason, observedAt: smtp.observedAt }, pop3: { state: pop3.state, reason: pop3.reason, observedAt: pop3.observedAt }, mailbox: { state: mailbox.state, reason: mailbox.reason, observedAt: mailbox.observedAt }, delivery: 'unobserved' };
}
export function readEmailReadback(value: unknown): EmailReadback {
  if (!record(value) || value.schemaVersion !== 1 || !integer(value.revision, 0, Number.MAX_SAFE_INTEGER) || !record(value.scope) || !record(value.secrets)) throw new ApiError('INVALID_RESPONSE', 200);
  const config = readConfig(value.config), health = readHealth(value.health), { scope, secrets } = value;
  if (!config || !health || !text(scope.installationId, 128) || !scope.installationId || !text(scope.epoch, 128) || !scope.epoch || !text(scope.keyId, 128) || !scope.keyId || scope.revision !== value.revision ||
      !['smtpPasswordSet', 'pop3PasswordSet', 'commandKeySet'].every(key => typeof secrets[key] === 'boolean')) throw new ApiError('INVALID_RESPONSE', 200);
  return { schemaVersion: 1, revision: value.revision, scope: { installationId: scope.installationId, epoch: scope.epoch, keyId: scope.keyId, revision: value.revision }, config, health,
    secrets: { smtpPasswordSet: secrets.smtpPasswordSet as boolean, pop3PasswordSet: secrets.pop3PasswordSet as boolean, commandKeySet: secrets.commandKeySet as boolean } };
}
export function readEmailForwardProjection(value: unknown): EmailForwardProjection | null {
  if (value == null) return null;
  const unknown: EmailForwardProjection = { schemaVersion: 1, state: 'unknown', reason: 'UNKNOWN_RESULT', stage: null, settledAt: null, noRetry: true };
  if (!record(value) || value.schemaVersion !== 1 || value.noRetry !== true || !['not_observed', 'accepted', 'rejected', 'unknown', 'suppressed'].includes(String(value.state))) return unknown;
  return { schemaVersion: 1, state: value.state as EmailForwardProjection['state'], reason: reason(value.reason) ? value.reason : null,
    stage: ['admission', 'handoff', 'settled', 'recovery'].includes(String(value.stage)) ? value.stage as EmailForwardProjection['stage'] : null,
    settledAt: typeof value.settledAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value.settledAt) && Number.isFinite(Date.parse(value.settledAt)) ? value.settledAt : null, noRetry: true };
}
export const emailApi = {
  read: async (signal?: AbortSignal) => readEmailReadback((await request<unknown>('/api/email', { signal, cache: 'no-store' })).data),
  save: async (body: EmailWrite, signal?: AbortSignal) => readEmailReadback((await request<unknown>('/api/email', { method: 'PUT', body, signal, cache: 'no-store' })).data),
  check: async (expectedRevision: number, signal?: AbortSignal) => readEmailReadback((await request<unknown>('/api/email/check', { method: 'POST', body: { expectedRevision }, signal, cache: 'no-store' })).data),
  command: async (body: EmailCommandInput, signal?: AbortSignal): Promise<GeneratedEmailCommand> => {
    const { data } = await request<unknown>('/api/email/command', { method: 'POST', body, signal, cache: 'no-store' });
    if (!record(data) || !text(data.requestId, 64) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(data.requestId) || !integer(data.expiresAt, 0, 8.64e15) ||
        !text(data.to, 254) || !data.to || data.subject !== 'SIP2IM SMS command' || typeof data.body !== 'string' || data.body.length > 16384 || !/^SIP2IM-SMS\/1\n[A-Za-z0-9_-]+\n[0-9a-f]{64}$/u.test(data.body)) throw new ApiError('INVALID_RESPONSE', 200);
    return { requestId: data.requestId, expiresAt: data.expiresAt, to: data.to, subject: data.subject, body: data.body };
  },
};
