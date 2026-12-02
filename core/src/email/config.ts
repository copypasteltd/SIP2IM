import { randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type pg from 'pg';
import { z } from 'zod';
import {
  defaultEmailConfig, emailReasons, emptyEmailHealth,
  type EmailCapture, type EmailConfig, type EmailHealth, type EmailMailboxPublic,
  type EmailObservation, type EmailReadback, type EmailScope, type EmailSecrets, type EmailSnapshot,
} from './types.js';

export class EmailConfigConflict extends Error {
  constructor() { super('EMAIL_CONFIG_CONFLICT'); this.name = 'EmailConfigConflict'; }
}
export class EmailConfigUnknown extends Error {
  constructor() { super('EMAIL_CONFIG_UNKNOWN'); this.name = 'EmailConfigUnknown'; }
}
export class EmailConfigInvalid extends Error {
  constructor() { super('EMAIL_CONFIG_INVALID'); this.name = 'EmailConfigInvalid'; }
}
export class EmailConfigUnauthorized extends Error {
  constructor() { super('UNAUTHORIZED'); this.name = 'EmailConfigUnauthorized'; }
}

/** Reject ill-formed UTF-16 and protocol control characters before any persistence. */
function safeText(value: string): boolean {
  if (/[\x00-\x1f\x7f]/.test(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
function dnsName(value: string): boolean {
  const name = value.endsWith('.') ? value.slice(0, -1) : value;
  return name.length > 0 && name.split('.').every(label =>
    label.length <= 63 && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label));
}
function hostName(value: string): boolean {
  return value === '' || isIP(value) !== 0 || dnsName(value);
}
function mailbox(value: string): boolean {
  if (value === '') return true;
  if (!/^[!-~]+$/.test(value)) return false;
  const parts = value.split('@');
  if (parts.length !== 2) return false;
  const local = parts[0]!, domain = parts[1]!;
  return local.length >= 1 && local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') &&
    !local.includes('..') && /^[A-Za-z0-9!#$%&'*+\/=?^_\x60{|}~.-]+$/.test(local) && !domain.endsWith('.') && dnsName(domain);
}
const address = z.string().max(254).refine(mailbox);
const addressList = (limit: number) => z.array(address.refine(value => value !== '')).max(limit)
  .refine(values => new Set(values.map(value => value.toLowerCase())).size === values.length);
const host = z.string().max(253).refine(hostName);
const username = z.string().max(256).refine(safeText).refine(value => Buffer.byteLength(value, 'utf8') <= 1024);
const pop3Username = username.refine(value => !/[^\x21-\x7e]/.test(value));
const port = z.number().int().min(1).max(65535);
const security = z.enum(['tls', 'starttls']);
export const emailConfigSchema = z.object({
  enabled: z.boolean(), smsForwardEnabled: z.boolean(), smsCommandsEnabled: z.boolean(), alertsEnabled: z.boolean(),
  smtp: z.object({ host, port, security, username, from: address, recipients: addressList(8) }).strict(),
  pop3: z.object({ host, port, security, username: pop3Username, mailboxAddress: address, allowedSenders: addressList(32),
    pollIntervalSec: z.number().int().min(30).max(3600) }).strict(),
  alerts: z.object({ minSeverity: z.enum(['warning', 'critical']),
    reminderIntervalSec: z.number().int().min(300).max(86400) }).strict(),
}).strict().superRefine((value, context) => {
  if (value.enabled && (value.smsForwardEnabled || value.alertsEnabled) &&
      (!value.smtp.host || !value.smtp.username || !value.smtp.from || value.smtp.recipients.length === 0))
    context.addIssue({ code: 'custom', message: 'SMTP configuration required' });
  if (value.enabled && value.smsCommandsEnabled &&
      (!value.pop3.host || !value.pop3.username || !value.pop3.mailboxAddress || value.pop3.allowedSenders.length === 0))
    context.addIssue({ code: 'custom', message: 'POP3 configuration required' });
});
const password = z.string().min(1).max(4096).refine(safeText).refine(value => Buffer.byteLength(value, 'utf8') <= 1024);
const pop3Password = password.refine(value => !/[^\x20-\x7e]/.test(value));
const commandKey = z.string().length(43).regex(/^[A-Za-z0-9_-]+$/).refine(value => {
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length === 32 && bytes.toString('base64url') === value;
});
const secretsSchema = z.object({ smtpPassword: password.nullable(), pop3Password: pop3Password.nullable(),
  commandKey: commandKey.nullable() }).strict();
const secretPatchSchema = z.object({ smtpPassword: password.nullable().optional(), pop3Password: pop3Password.nullable().optional(),
  commandKey: commandKey.nullable().optional() }).strict();
export const emailRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
export const emailSaveSchema = z.object({ expectedRevision: emailRevisionSchema, config: emailConfigSchema,
  secrets: secretPatchSchema.optional() }).strict();
export type EmailSaveInput = z.infer<typeof emailSaveSchema>;
export interface EmailSaveSession { actor: string; tokenHash: Buffer }
export interface EmailConfigOptions { assertOwnership(): void; now?: () => number }

const observationSchema = z.object({ state: z.enum(['disabled', 'unknown', 'ready', 'auth_failed', 'tls_failed', 'unavailable']),
  reason: z.enum(emailReasons), observedAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable() }).strict();
const mailboxSchema = z.object({ state: z.enum(['uninitialized', 'ready', 'blocked']), reason: z.enum(emailReasons),
  observedAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable() }).strict();
const healthSchema = z.object({ smtp: observationSchema, pop3: observationSchema, mailbox: mailboxSchema,
  delivery: z.literal('unobserved') }).strict();
const uuid = z.string().uuid();
const nullSecrets = (): EmailSecrets => ({ smtpPassword: null, pop3Password: null, commandKey: null });
const freeze = <T>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
interface StoredEmail { snapshot: EmailSnapshot; health: EmailHealth }
interface Generation { snapshot: EmailSnapshot; controller: AbortController }
const selectCurrent =
  'SELECT c.revision,c.installation_id,c.epoch,c.key_id,c.config,c.secrets,c.health,' +
  'm.epoch AS mailbox_epoch,m.initialized AS mailbox_initialized,m.blocked_reason AS mailbox_blocked_reason,' +
  'm.observed_at AS mailbox_observed_at FROM email_configuration c LEFT JOIN email_mailbox_state m ON m.id=c.id WHERE c.id=true';
const sameScope = (a: EmailScope, b: EmailScope) => a.revision === b.revision && a.installationId === b.installationId &&
  a.epoch === b.epoch && a.keyId === b.keyId;
const sameSnapshot = (a: EmailSnapshot, b: EmailSnapshot) => sameScope(a.scope, b.scope) &&
  JSON.stringify(a.config) === JSON.stringify(b.config) && JSON.stringify(a.secrets) === JSON.stringify(b.secrets);
function requireSecrets(config: EmailConfig, secrets: EmailSecrets): void {
  if (config.enabled && (config.smsForwardEnabled || config.alertsEnabled) && !secrets.smtpPassword) throw new EmailConfigInvalid();
  if (config.enabled && config.smsCommandsEnabled && (!secrets.pop3Password || !secrets.commandKey)) throw new EmailConfigInvalid();
}
function storedRow(row: Record<string, unknown> | undefined): StoredEmail {
  if (!row) throw new EmailConfigUnknown();
  const revision = typeof row.revision === 'string' && /^(?:0|[1-9][0-9]*)$/.test(row.revision) ? Number(row.revision) : row.revision;
  if (!Number.isSafeInteger(revision) || Number(revision) < 0) throw new EmailConfigUnknown();
  const config = emailConfigSchema.parse(row.config);
  const secrets = secretsSchema.parse(row.secrets ?? nullSecrets());
  requireSecrets(config, secrets);
  const health = healthSchema.parse(row.health);
  // The mailbox row, not a delayed health write, is the baseline authority.
  if (row.mailbox_epoch !== row.epoch) health.mailbox = { state: 'uninitialized', reason: 'BASELINE_REQUIRED', observedAt: null };
  else {
    const time = row.mailbox_observed_at;
    const observedAt = time === null || time === undefined ? null : time instanceof Date ? time.getTime() :
      typeof time === 'string' ? Date.parse(time) : NaN;
    if (observedAt !== null && (!Number.isSafeInteger(observedAt) || observedAt < 0)) throw new EmailConfigUnknown();
    const reason = row.mailbox_blocked_reason;
    if (reason !== null && reason !== undefined) {
      if (!emailReasons.includes(reason as never)) throw new EmailConfigUnknown();
      health.mailbox = { state: 'blocked', reason: reason as EmailMailboxPublic['reason'], observedAt };
    } else if (row.mailbox_initialized === true) health.mailbox = { state: 'ready', reason: 'READY', observedAt };
    else health.mailbox = { state: 'uninitialized', reason: 'BASELINE_REQUIRED', observedAt };
  }
  return { snapshot: freeze({ scope: { revision: Number(revision), installationId: uuid.parse(row.installation_id),
    epoch: uuid.parse(row.epoch), keyId: uuid.parse(row.key_id) }, config, secrets }), health };
}

/** Owns only current configuration/health; no transport or notification history lives here. */
export class EmailConfigStore {
  private generation: Generation | null = null;
  private initialized = false;
  private initializing = false;
  private changing = false;
  private fenced = false;
  private stopped = false;
  private readonly pending = new Set<Promise<unknown>>();
  private readonly captures = new WeakMap<EmailCapture, Generation>();
  constructor(private readonly pool: pg.Pool, private readonly options: EmailConfigOptions) {}

  private track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation);
    void operation.then(() => this.pending.delete(operation), () => this.pending.delete(operation));
    return operation;
  }
  private retire(): void {
    const old = this.generation;
    this.generation = null;
    old?.controller.abort();
  }
  private failClosed(): void { this.fenced = true; this.retire(); }
  private ownership(): void {
    try { this.options.assertOwnership(); }
    catch { this.failClosed(); throw new EmailConfigUnknown(); }
  }
  private assertOpen(): void {
    if (this.stopped || this.fenced) throw new EmailConfigUnknown();
    this.ownership();
  }
  private assertReadable(): void {
    this.assertOpen();
    if (!this.initialized) throw new EmailConfigUnknown();
    if (this.changing || this.initializing) throw new EmailConfigConflict();
  }
  private install(snapshot: EmailSnapshot): void {
    this.retire();
    this.generation = { snapshot, controller: new AbortController() };
  }
  private view(stored: StoredEmail): EmailReadback {
    const { scope, config, secrets } = stored.snapshot;
    const health = structuredClone(stored.health);
    const smtpEnabled = config.enabled && (config.smsForwardEnabled || config.alertsEnabled);
    const pop3Enabled = config.enabled && config.smsCommandsEnabled;
    for (const [kind, enabled] of [['smtp', smtpEnabled], ['pop3', pop3Enabled]] as const) {
      if (!enabled) health[kind] = { state: 'disabled', reason: 'DISABLED', observedAt: null };
      else if (health[kind].state === 'disabled') health[kind] = { state: 'unknown', reason: 'NOT_OBSERVED', observedAt: null };
    }
    if (!pop3Enabled) health.mailbox = { state: 'uninitialized', reason: 'DISABLED', observedAt: null };
    return { schemaVersion: 1, revision: scope.revision, scope: { ...scope }, config: structuredClone(config),
      secrets: { smtpPasswordSet: secrets.smtpPassword !== null, pop3PasswordSet: secrets.pop3Password !== null,
        commandKeySet: secrets.commandKey !== null }, health };
  }
  private async select(client: Pick<pg.Pool, 'query'> | Pick<pg.PoolClient, 'query'> = this.pool): Promise<StoredEmail> {
    return storedRow((await client.query(selectCurrent)).rows[0]);
  }

  init(): Promise<void> {
    if (this.initialized) {
      try { this.assertReadable(); return Promise.resolve(); } catch (error) { return Promise.reject(error); }
    }
    if (this.initializing) return Promise.reject(new EmailConfigConflict());
    try { this.assertOpen(); } catch (error) { return Promise.reject(error); }
    this.initializing = true;
    return this.track((async () => {
      try {
        await this.pool.query('INSERT INTO email_configuration (id,revision,installation_id,epoch,key_id,config,secrets,health,updated_at) ' +
          'VALUES (true,0,$1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,clock_timestamp()) ON CONFLICT (id) DO NOTHING',
        [randomUUID(), randomUUID(), randomUUID(), JSON.stringify(defaultEmailConfig()), JSON.stringify(nullSecrets()), JSON.stringify(emptyEmailHealth())]);
        this.assertOpen();
        const current = await this.select();
        this.assertOpen();
        this.install(current.snapshot);
        this.initialized = true;
      } catch { this.failClosed(); throw new EmailConfigUnknown(); }
      finally { this.initializing = false; }
    })());
  }

  capture(): EmailCapture | null {
    if (!this.initialized || this.initializing || this.changing || this.fenced || this.stopped || !this.generation) return null;
    try { this.ownership(); } catch { return null; }
    const generation = this.generation;
    if (!generation || this.changing || this.fenced || this.stopped) return null;
    const isCurrent = () => {
      if (this.generation !== generation || this.changing || this.fenced || this.stopped || generation.controller.signal.aborted) return false;
      try {
        this.ownership();
        return this.generation === generation && !this.changing && !this.fenced && !this.stopped && !generation.controller.signal.aborted;
      } catch { return false; }
    };
    const capture: EmailCapture = Object.freeze({ ...generation.snapshot, signal: generation.controller.signal, isCurrent,
      assertCurrent: () => { if (!isCurrent()) throw new EmailConfigConflict(); } });
    this.captures.set(capture, generation);
    return capture;
  }

  read(): Promise<EmailReadback> {
    try { this.assertReadable(); } catch (error) { return Promise.reject(error); }
    const generation = this.generation;
    return this.track((async () => {
      try {
        const current = await this.select();
        this.assertReadable();
        if (this.generation !== generation) throw new EmailConfigConflict();
        if (!generation || !sameSnapshot(generation.snapshot, current.snapshot)) {
          this.failClosed(); throw new EmailConfigConflict();
        }
        return this.view(current);
      } catch (error) {
        if (error instanceof EmailConfigConflict) throw error;
        this.failClosed(); throw new EmailConfigUnknown();
      }
    })());
  }

  save(input: EmailSaveInput, session: EmailSaveSession): Promise<EmailReadback> {
    try { this.assertReadable(); } catch (error) { return Promise.reject(error); }
    // Synchronous before parsing, pool.connect, or any await: no old capture can survive a save call.
    this.changing = true;
    this.retire();
    return this.track(this.saveCurrent(input, session));
  }
  private async saveCurrent(input: EmailSaveInput, session: EmailSaveSession): Promise<EmailReadback> {
    let client: pg.PoolClient | undefined;
    let began = false, committing = false, committed = false, uncertain = false;
    let failure: unknown;
    let failed = false;
    let result: StoredEmail | undefined;
    let expected: EmailSnapshot | undefined;
    try {
      const parsed = emailSaveSchema.safeParse(input);
      if (!parsed.success) throw new EmailConfigInvalid();
      if (!session || typeof session.actor !== 'string' || !session.actor || !Buffer.isBuffer(session.tokenHash) || session.tokenHash.length !== 32)
        throw new EmailConfigUnauthorized();
      const authority = { actor: session.actor, tokenHash: Buffer.from(session.tokenHash) };
      client = await this.pool.connect();
      this.assertOpen();
      await client.query('BEGIN');
      began = true;
      // Same session, under SHARE, then a fresh clock check after ALL lock waits and writes.
      const lockedSession = await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 FOR SHARE',
        [authority.tokenHash, authority.actor]);
      if (lockedSession.rowCount !== 1) throw new EmailConfigUnauthorized();
      const row = (await client.query('SELECT revision,installation_id,epoch,key_id,config,secrets,health FROM email_configuration WHERE id=true FOR UPDATE')).rows[0];
      const before = storedRow(row);
      if (before.snapshot.scope.revision !== parsed.data.expectedRevision) throw new EmailConfigConflict();
      const secrets: EmailSecrets = { ...before.snapshot.secrets };
      for (const key of ['smtpPassword', 'pop3Password', 'commandKey'] as const) {
        const value = parsed.data.secrets?.[key];
        if (value !== undefined) secrets[key] = value;
      }
      if (parsed.data.config.smsCommandsEnabled && !secrets.commandKey && parsed.data.secrets?.commandKey !== null)
        secrets.commandKey = randomBytes(32).toString('base64url');
      requireSecrets(parsed.data.config, secrets);
      const epoch = randomUUID(), keyId = randomUUID();
      const health = emptyEmailHealth();
      expected = { scope: { ...before.snapshot.scope, revision: parsed.data.expectedRevision + 1, epoch, keyId }, config: parsed.data.config, secrets };
      const updated = await client.query('UPDATE email_configuration SET revision=revision+1,epoch=$1,key_id=$2,config=$3::jsonb,' +
        'secrets=$4::jsonb,health=$5::jsonb,updated_at=clock_timestamp() WHERE id=true AND revision=$6 RETURNING revision',
      [epoch, keyId, JSON.stringify(parsed.data.config), JSON.stringify(secrets), JSON.stringify(health), parsed.data.expectedRevision]);
      if (updated.rowCount !== 1) throw new EmailConfigConflict();
      await client.query('INSERT INTO email_mailbox_state (id,epoch,initialized,activated_at,seen_uidls,blocked_reason,observed_at) ' +
        "VALUES (true,$1,false,NULL,'[]'::jsonb,NULL,NULL) ON CONFLICT (id) DO UPDATE SET epoch=EXCLUDED.epoch,initialized=false," +
        "activated_at=NULL,seen_uidls='[]'::jsonb,blocked_reason=NULL,observed_at=NULL", [epoch]);
      const live = await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 AND expires_at>clock_timestamp()',
        [authority.tokenHash, authority.actor]);
      if (live.rowCount !== 1) throw new EmailConfigUnauthorized();
      this.assertOpen();
      committing = true;
      const commit = await client.query('COMMIT');
      if (commit.command === 'ROLLBACK') { committing = false; began = false; throw new EmailConfigUnknown(); }
      if (commit.command !== 'COMMIT') throw new EmailConfigUnknown();
      committed = true;
    } catch (error) {
      failed = true;
      failure = error;
      if (committing && !committed) uncertain = true;
      if (client && began && !committed) {
        try { if ((await client.query('ROLLBACK')).command !== 'ROLLBACK') uncertain = true; }
        catch { uncertain = true; }
      }
    } finally {
      if (client) {
        try { if (failed) client.release(true); else client.release(); }
        catch { uncertain = true; }
      }
    }
    try {
      if (uncertain) { this.failClosed(); throw new EmailConfigUnknown(); }
      this.assertOpen();
      // A read of the committed row is mandatory; a local candidate is never installed.
      result = await this.select();
      this.assertOpen();
      if (committed && (!expected || !sameSnapshot(expected, result.snapshot))) {
        this.failClosed(); throw new EmailConfigUnknown();
      }
      this.install(result.snapshot);
      if (failed) {
        if (failure instanceof EmailConfigConflict || failure instanceof EmailConfigInvalid || failure instanceof EmailConfigUnauthorized) throw failure;
        throw new EmailConfigUnknown();
      }
      return this.view(result);
    } catch (error) {
      if (!(error instanceof EmailConfigConflict || error instanceof EmailConfigInvalid || error instanceof EmailConfigUnauthorized)) this.failClosed();
      if (error instanceof EmailConfigConflict || error instanceof EmailConfigInvalid || error instanceof EmailConfigUnauthorized || error instanceof EmailConfigUnknown) throw error;
      this.failClosed(); throw new EmailConfigUnknown();
    } finally { this.changing = false; }
  }

  observe(capture: EmailCapture, kind: 'smtp' | 'pop3', observation: EmailObservation): Promise<void> {
    if (kind !== 'smtp' && kind !== 'pop3') return Promise.reject(new EmailConfigInvalid());
    const parsed = observationSchema.safeParse(observation);
    if (!parsed.success) return Promise.reject(new EmailConfigInvalid());
    return this.updateHealth(capture, kind, parsed.data);
  }
  observeMailbox(capture: EmailCapture, observation: EmailMailboxPublic): Promise<void> {
    const parsed = mailboxSchema.safeParse(observation);
    if (!parsed.success) return Promise.reject(new EmailConfigInvalid());
    return this.updateHealth(capture, 'mailbox', parsed.data);
  }
  private updateHealth(capture: EmailCapture, kind: 'smtp' | 'pop3' | 'mailbox', value: EmailObservation | EmailMailboxPublic): Promise<void> {
    const generation = this.captures.get(capture);
    try {
      if (!generation || generation !== this.generation) throw new EmailConfigConflict();
      capture.assertCurrent();
    } catch { return Promise.reject(new EmailConfigConflict()); }
    return this.track((async () => {
      try {
        capture.assertCurrent();
        const result = await this.pool.query('UPDATE email_configuration SET health=jsonb_set(health,$1::text[],$2::jsonb,false) ' +
          'WHERE id=true AND revision=$3 AND epoch=$4 AND installation_id=$5 AND key_id=$6',
        [[kind], JSON.stringify(value), capture.scope.revision, capture.scope.epoch, capture.scope.installationId, capture.scope.keyId]);
        capture.assertCurrent();
        if (result.rowCount !== 1) { this.failClosed(); throw new EmailConfigConflict(); }
      } catch (error) {
        if (error instanceof EmailConfigConflict) throw error;
        this.failClosed(); throw new EmailConfigUnknown();
      }
    })());
  }

  stop(): void { this.stopped = true; this.retire(); }
  async drain(): Promise<void> {
    this.stop();
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }
}
