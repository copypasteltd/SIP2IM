import type { EmailConfig, EmailWrite } from '../../api/email';

export type EmailDraft = Omit<EmailConfig, 'smtp' | 'pop3' | 'alerts'> & {
  smtp: Omit<EmailConfig['smtp'], 'port' | 'recipients'> & { port: string; recipients: string };
  pop3: Omit<EmailConfig['pop3'], 'port' | 'allowedSenders' | 'pollIntervalSec'> & { port: string; allowedSenders: string; pollIntervalSec: string };
  alerts: { minSeverity: 'warning' | 'critical'; reminderIntervalSec: string };
};
export type SecretName = 'smtpPassword' | 'pop3Password' | 'commandKey';
export type SecretDraft = { mode: 'preserve' | 'replace' | 'clear'; value: string };
export type SecretDrafts = Record<SecretName, SecretDraft>;
export const emptySecrets = (): SecretDrafts => ({ smtpPassword: { mode: 'preserve', value: '' }, pop3Password: { mode: 'preserve', value: '' }, commandKey: { mode: 'preserve', value: '' } });
export const toDraft = (config: EmailConfig): EmailDraft => ({ ...config, smtp: { ...config.smtp, port: String(config.smtp.port), recipients: config.smtp.recipients.join('\n') }, pop3: { ...config.pop3, port: String(config.pop3.port), allowedSenders: config.pop3.allowedSenders.join('\n'), pollIntervalSec: String(config.pop3.pollIntervalSec) }, alerts: { ...config.alerts, reminderIntervalSec: String(config.alerts.reminderIntervalSec) } });
const range = (value: string, min: number, max: number) => /^\d+$/u.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
export function validMailbox(value: string) {
  if (value.length > 254 || !/^[!-~]+$/u.test(value)) return false;
  const parts = value.split('@'); if (parts.length !== 2) return false;
  const [local, domain] = parts;
  return local.length >= 1 && local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') && /^[A-Za-z0-9!#$%&'*+/=?^_\x60{|}~.-]+$/u.test(local) && !domain.endsWith('.') && domain.split('.').every(label => label.length <= 63 && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/u.test(label));
}
function validHost(value: string) { return value.length <= 253 && /^[A-Za-z0-9:.-]+$/u.test(value) && !value.includes('..'); }
function wellFormed(value: string) {
  for (let i = 0; i < value.length; i++) { const code = value.charCodeAt(i); if (code >= 0xd800 && code <= 0xdbff) { const next = value.charCodeAt(++i); if (!(next >= 0xdc00 && next <= 0xdfff)) return false; } else if (code >= 0xdc00 && code <= 0xdfff) return false; }
  return true;
}
const safeCredential = (value: string) => wellFormed(value) && new TextEncoder().encode(value).length <= 1024 && [...value].every(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);
const safeText = (value: string) => value.length <= 256 && safeCredential(value);
export const addresses = (value: string) => value.split(/[\n,;]+/u).map(item => item.trim()).filter(Boolean);
export type FieldError = { field: string; message: 'host' | 'username' | 'mailbox' | 'recipients' | 'senders' | 'port' | 'poll' | 'reminder' | 'password' | 'commandKey' };
export function validateDraft(draft: EmailDraft, secrets: SecretDrafts): FieldError[] {
  const errors: FieldError[] = [], smtpRequired = draft.enabled && (draft.smsForwardEnabled || draft.alertsEnabled), pop3Required = draft.enabled && draft.smsCommandsEnabled;
  const add = (field: string, message: FieldError['message']) => errors.push({ field, message });
  for (const lane of ['smtp', 'pop3'] as const) {
    const item = draft[lane], required = lane === 'smtp' ? smtpRequired : pop3Required;
    if ((required || item.host) && !validHost(item.host)) add(lane + '.host', 'host');
    if (!range(item.port, 1, 65535)) add(lane + '.port', 'port');
    if (!safeText(item.username) || (lane === 'pop3' && /[^\x21-\x7e]/u.test(item.username)) || (required && !item.username.trim())) add(lane + '.username', 'username');
  }
  if ((smtpRequired || draft.smtp.from) && !validMailbox(draft.smtp.from)) add('smtp.from', 'mailbox');
  const recipients = addresses(draft.smtp.recipients), senders = addresses(draft.pop3.allowedSenders);
  if ((smtpRequired && !recipients.length) || recipients.length > 8 || recipients.some(value => !validMailbox(value)) || new Set(recipients.map(value => value.toLowerCase())).size !== recipients.length) add('smtp.recipients', 'recipients');
  if ((pop3Required || draft.pop3.mailboxAddress) && !validMailbox(draft.pop3.mailboxAddress)) add('pop3.mailboxAddress', 'mailbox');
  if ((pop3Required && !senders.length) || senders.length > 32 || senders.some(value => !validMailbox(value)) || new Set(senders.map(value => value.toLowerCase())).size !== senders.length) add('pop3.allowedSenders', 'senders');
  if (!range(draft.pop3.pollIntervalSec, 30, 3600)) add('pop3.pollIntervalSec', 'poll');
  if (!range(draft.alerts.reminderIntervalSec, 300, 86400)) add('alerts.reminderIntervalSec', 'reminder');
  for (const name of ['smtpPassword', 'pop3Password', 'commandKey'] as const) {
    const item = secrets[name];
    if (item.mode !== 'replace' || !item.value) continue; // Blank preserves, never clears.
    if (name === 'commandKey' ? !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u.test(item.value) : !safeCredential(item.value) || (name === 'pop3Password' && /[^\x20-\x7e]/u.test(item.value))) add(name, name === 'commandKey' ? 'commandKey' : 'password');
  }
  return errors;
}
export function makeWrite(expectedRevision: number, draft: EmailDraft, secrets: SecretDrafts): EmailWrite {
  const config: EmailConfig = { ...draft, smtp: { ...draft.smtp, port: Number(draft.smtp.port), recipients: addresses(draft.smtp.recipients) }, pop3: { ...draft.pop3, port: Number(draft.pop3.port), allowedSenders: addresses(draft.pop3.allowedSenders), pollIntervalSec: Number(draft.pop3.pollIntervalSec) }, alerts: { ...draft.alerts, reminderIntervalSec: Number(draft.alerts.reminderIntervalSec) } };
  const changes: NonNullable<EmailWrite['secrets']> = {};
  for (const name of ['smtpPassword', 'pop3Password', 'commandKey'] as const) {
    if (secrets[name].mode === 'clear') changes[name] = null;
    else if (secrets[name].mode === 'replace' && secrets[name].value) changes[name] = secrets[name].value;
  }
  return { expectedRevision, config, ...(Object.keys(changes).length ? { secrets: changes } : {}) };
}
export const secretsDirty = (secrets: SecretDrafts) => Object.values(secrets).some(item => item.mode === 'clear' || (item.mode === 'replace' && !!item.value));
export function validCommandTarget(value: string) {
  if (value.includes('\u0000') || /[\r\n]/u.test(value)) return false;
  const clean = value.replace(/[\s()（）\-－]/gu, '');
  if (/^(110|119|120|122|112|999)$/u.test(clean)) return false;
  return /^\d{3,6}$/u.test(clean) || /^(?:(?:\+|00)86)?1\d{10}$/u.test(clean) || /^0\d{9,11}$/u.test(clean) || /^(?:(?:\+|00)852)?[2-9]\d{7}$/u.test(clean) || /^(?:\+|00)86[1-9]\d{9,11}$/u.test(clean);
}
export function validCommandBody(value: string) {
  if (!value.trim() || value.length > 1000 || value.includes('\u0000')) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) { const next = value.charCodeAt(++i); if (!(next >= 0xdc00 && next <= 0xdfff)) return false; }
    else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
