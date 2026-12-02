import { generateCommand, verifyCommandMail } from './command.js';
import { openPop3 } from './pop3.js';
import { checkSmtp, sendSmtp } from './smtp.js';
import { emailReasons } from './types.js';
import type {
  EmailCapture, EmailCommand, EmailHealth, EmailMailboxPublic, EmailObservation,
  EmailReadback, EmailReason, EmailResult, EmailScope, EmailTransports,
  GeneratedEmailCommand, Pop3Item, Pop3Options, Pop3Session, SmtpMessage, SmtpOptions,
} from './types.js';

export interface EmailRuntimeStore {
  capture(): EmailCapture | null;
  read(): Promise<EmailReadback>;
  observe(capture: EmailCapture, lane: 'smtp' | 'pop3', observation: EmailObservation): Promise<void>;
  observeMailbox(capture: EmailCapture, mailbox: EmailMailboxPublic): Promise<void>;
}
export interface EmailRuntimeClaim {
  message: SmtpMessage;
  beforeHandoff(): Promise<void>;
  settle(result: EmailResult): Promise<void>;
}
export interface EmailRuntimeRepository {
  recoverInterrupted(): Promise<void>;
  discoverSms(limit?: number): Promise<string[]>;
  claimSms(id: string, capture: EmailCapture): Promise<EmailRuntimeClaim | null>;
  discoverAlerts(limit?: number): Promise<string[]>;
  claimAlert(id: string, capture: EmailCapture): Promise<EmailRuntimeClaim | null>;
  beginUidl(capture: EmailCapture, list: Pop3Item[]): Promise<{ baseline: boolean; activatedAt: number; newItems: Pop3Item[] }>;
  markUidl(capture: EmailCapture, uidl: string): Promise<void>;
  blockMailbox(capture: EmailCapture, reason: EmailReason): Promise<void>;
  acceptCommand(capture: EmailCapture, command: EmailCommand): Promise<{ state: 'queued' | 'duplicate' | 'rejected' | 'conflict'; deviceId?: string }>;
  readMailbox(): Promise<EmailMailboxPublic>;
}
export interface EmailCommandInput {
  deviceId: string; simId: string; to: string; body: string; requestId?: string; expiresInSec?: number;
}
export interface EmailRuntimeOptions {
  store: EmailRuntimeStore;
  repo: EmailRuntimeRepository;
  assertAdmission(): void;
  wakeDevice(id: string): void | Promise<void>;
  publish(): Promise<void>;
  now?: () => number;
  transports?: EmailTransports;
}

const DISCOVERY_LIMIT = 16;
const DELIVERY_LIMIT = 8;
const UIDL_LIMIT = 2048;
const MESSAGE_LIMIT = 128 * 1024;
const BLOCKING_REASONS: readonly EmailReason[] = ['UIDL_REQUIRED', 'MAILBOX_LIMIT', 'MAILBOX_INVALID'];
const defaultTransports: EmailTransports = { send: sendSmtp, checkSmtp, openPop3 };

/** Errors deliberately contain a fixed code, never a server reply, mailbox or credential. */
function fault(code: string, reason: EmailReason): Error & { code: string; reason: EmailReason } {
  return Object.assign(new Error(code), { code, reason });
}
function sameScope(a: EmailScope, b: EmailScope): boolean {
  return a.installationId === b.installationId && a.epoch === b.epoch && a.keyId === b.keyId && a.revision === b.revision;
}
function scopeKey(scope: EmailScope): string {
  return JSON.stringify([scope.installationId, scope.epoch, scope.keyId, scope.revision]);
}
function enabled(capture: EmailCapture): boolean {
  const config = capture.config;
  return config.enabled && (config.smsForwardEnabled || config.alertsEnabled || config.smsCommandsEnabled);
}
function smtpEnabled(capture: EmailCapture): boolean {
  return capture.config.enabled && (capture.config.smsForwardEnabled || capture.config.alertsEnabled);
}
function pop3Enabled(capture: EmailCapture): boolean {
  return capture.config.enabled && capture.config.smsCommandsEnabled;
}
function smtpConfigured(capture: EmailCapture): boolean {
  const config = capture.config.smtp;
  return !!(config.host && config.username && config.from && config.recipients.length && capture.secrets.smtpPassword);
}
function pop3Configured(capture: EmailCapture): boolean {
  const config = capture.config.pop3;
  return !!(config.host && config.username && config.mailboxAddress && config.allowedSenders.length && capture.secrets.pop3Password && capture.secrets.commandKey);
}
function fixedReason(error: unknown, fallback: EmailReason): EmailReason {
  try {
    const reason = (error as { reason?: unknown } | null)?.reason;
    return typeof reason === 'string' && emailReasons.includes(reason as EmailReason) ? reason as EmailReason : fallback;
  } catch { return fallback; }
}
function validateList(list: Pop3Item[]): void {
  if (!Array.isArray(list)) throw fault('EMAIL_MAILBOX_INVALID', 'MAILBOX_INVALID');
  if (list.length > UIDL_LIMIT) throw fault('EMAIL_MAILBOX_LIMIT', 'MAILBOX_LIMIT');
  const uidls = new Set<string>(), numbers = new Set<number>();
  for (const item of list) {
    if (!item || !Number.isSafeInteger(item.number) || item.number < 1 ||
        typeof item.uidl !== 'string' || !/^[!-~]{1,70}$/.test(item.uidl) ||
        uidls.has(item.uidl) || numbers.has(item.number) ||
        (item.size !== undefined && (!Number.isSafeInteger(item.size) || item.size < 0))) {
      throw fault('EMAIL_MAILBOX_INVALID', 'MAILBOX_INVALID');
    }
    if (item.size !== undefined && item.size > MESSAGE_LIMIT) throw fault('EMAIL_MAILBOX_LIMIT', 'MAILBOX_LIMIT');
    uidls.add(item.uidl); numbers.add(item.number);
  }
}

/** One finite pass and one wire operation at a time. No delivery or SMS retry queue lives here. */
export class EmailRuntime {
  private readonly transports: EmailTransports;
  private readonly now: () => number;
  private readonly abort = new AbortController();
  private readonly active = new Set<Promise<unknown>>();
  private timer?: ReturnType<typeof setInterval>;
  private started = false;
  private stopped = false;
  private startFlight?: Promise<void>;
  private stopFlight?: Promise<void>;
  private tickFlight?: Promise<void>;
  private checkFlight?: { key: string; promise: Promise<EmailHealth> };
  private wireTail: Promise<void> = Promise.resolve();
  private poll?: { key: string; at: number };
  private alertsFirst = false;

  constructor(private readonly options: EmailRuntimeOptions) {
    this.transports = options.transports ?? defaultTransports;
    this.now = options.now ?? Date.now;
  }

  start(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.startFlight) return this.startFlight;
    this.startFlight = this.track(Promise.resolve().then(async () => {
      if (this.stopped) return;
      this.admit();
      try { await this.options.repo.recoverInterrupted(); }
      catch { throw fault('EMAIL_RUNTIME_UNAVAILABLE', 'COMMIT_UNKNOWN'); }
      if (this.stopped) return;
      this.admit();
      this.started = true;
      this.timer = setInterval(() => {
        // A disabled configuration does not even discover work, much less open sockets.
        try {
          const capture = this.options.store.capture();
          if (capture && enabled(capture)) void this.tick().catch(() => {});
        } catch { /* Configuration fencing is not a new action or an error log. */ }
      }, 1000);
      this.timer.unref();
    }));
    return this.startFlight;
  }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.tickFlight) return this.tickFlight;
    if (!this.started) return this.startFlight?.then(() => this.tick()) ?? Promise.resolve();
    const work = this.exclusive(async () => {
      try { await this.flush(); }
      catch { /* Original claims settle inside deliver; never replay a failed pass. */ }
    });
    this.tickFlight = work;
    void work.then(() => { if (this.tickFlight === work) this.tickFlight = undefined; }, () => {
      if (this.tickFlight === work) this.tickFlight = undefined;
    });
    return work;
  }

  /** Only authentication/capabilities and a full UIDL listing. No baseline, RETR, DATA or task creation. */
  check(capture: EmailCapture): Promise<EmailHealth> {
    const key = scopeKey(capture.scope);
    if (this.checkFlight?.key === key) return this.checkFlight.promise;
    const work = this.exclusive(() => this.checkCurrent(capture));
    this.checkFlight = { key, promise: work };
    void work.then(() => { if (this.checkFlight?.promise === work) this.checkFlight = undefined; }, () => {
      if (this.checkFlight?.promise === work) this.checkFlight = undefined;
    });
    return work;
  }

  /** Generation is local and cannot reserve a request, enqueue an SMS or send mail. */
  generate(input: EmailCommandInput, capture: EmailCapture): Promise<GeneratedEmailCommand> {
    return this.track(Promise.resolve().then(async () => {
      this.assertCapture(capture);
      if (!pop3Enabled(capture)) throw fault('EMAIL_DISABLED', 'DISABLED');
      const readback = await this.options.store.read();
      this.assertCapture(capture);
      if (!sameScope(readback.scope, capture.scope)) throw fault('EMAIL_CONFIG_CONFLICT', 'CONFIG_CHANGED');
      if (readback.health.mailbox.state !== 'ready') throw fault('EMAIL_BASELINE_REQUIRED', 'BASELINE_REQUIRED');
      let generated: GeneratedEmailCommand;
      try { generated = generateCommand(capture, input, this.now()); }
      catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        throw fault(code === 'EMAIL_DISABLED' || code === 'EMAIL_NOT_CONFIGURED' ? code : 'EMAIL_COMMAND_REJECTED',
          code === 'EMAIL_DISABLED' ? 'DISABLED' : code === 'EMAIL_NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'COMMAND_REJECTED');
      }
      this.assertCapture(capture);
      return generated;
    }));
  }

  /** Stop admission first, abort child sockets, then wait for accepted SQL and original settlements. */
  stop(): Promise<void> {
    if (this.stopFlight) return this.stopFlight;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.abort.abort();
    this.stopFlight = Promise.allSettled([...this.active]).then(() => {});
    return this.stopFlight;
  }

  private track<T>(work: Promise<T>): Promise<T> {
    const tracked = work.finally(() => { this.active.delete(tracked); });
    this.active.add(tracked);
    return tracked;
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const work = this.wireTail.then(() => { this.admit(); return run(); });
    this.wireTail = work.then(() => {}, () => {});
    return this.track(work);
  }

  private admit(): void {
    if (this.stopped) throw fault('EMAIL_RUNTIME_STOPPED', 'INTERRUPTED_BEFORE_HANDOFF');
    try { this.options.assertAdmission(); }
    catch { throw fault('EMAIL_OWNERSHIP_LOST', 'OWNERSHIP_LOST'); }
  }

  private assertCapture(capture: EmailCapture): void {
    this.admit();
    try {
      if (capture.signal.aborted || !capture.isCurrent()) throw new Error();
      capture.assertCurrent();
    } catch { throw fault('EMAIL_CONFIG_CONFLICT', 'CONFIG_CHANGED'); }
    this.admit();
  }

  private current(capture: EmailCapture): boolean {
    try { this.assertCapture(capture); return true; } catch { return false; }
  }

  private latest(): EmailCapture | null {
    this.admit();
    const capture = this.options.store.capture();
    if (capture) this.assertCapture(capture);
    return capture;
  }

  private smtpOptions(capture: EmailCapture, beforeHandoff?: () => Promise<void>): SmtpOptions {
    return { ...capture.config.smtp, password: capture.secrets.smtpPassword ?? '',
      signal: AbortSignal.any([capture.signal, this.abort.signal]),
      assertCurrent: () => this.assertCapture(capture), beforeHandoff };
  }

  private pop3Options(capture: EmailCapture): Pop3Options {
    return { ...capture.config.pop3, password: capture.secrets.pop3Password ?? '',
      signal: AbortSignal.any([capture.signal, this.abort.signal]), assertCurrent: () => this.assertCapture(capture) };
  }

  private observation(reason: EmailReason): EmailObservation {
    const state = reason === 'READY' || reason === 'UPSTREAM_ACCEPTED' ? 'ready'
      : reason === 'DISABLED' || reason === 'NOT_CONFIGURED' ? 'disabled'
      : reason === 'AUTH_FAILED' ? 'auth_failed' : reason === 'TLS_FAILED' ? 'tls_failed'
      : reason === 'COMMIT_UNKNOWN' || reason === 'UNKNOWN_RESULT' ? 'unknown' : 'unavailable';
    return { state, reason, observedAt: this.now() };
  }

  private disabled(reason: 'DISABLED' | 'NOT_CONFIGURED'): EmailObservation {
    return { state: 'disabled', reason, observedAt: null };
  }

  private async observe(capture: EmailCapture, lane: 'smtp' | 'pop3', observation: EmailObservation): Promise<void> {
    if (this.current(capture)) await this.options.store.observe(capture, lane, observation);
  }

  private async publish(capture: EmailCapture): Promise<void> {
    if (!this.current(capture)) return;
    try { await this.options.publish(); } catch { /* A notification failure never requeues a side effect. */ }
  }

  private async mailbox(capture: EmailCapture): Promise<void> {
    this.assertCapture(capture);
    const mailbox = await this.options.repo.readMailbox();
    this.assertCapture(capture);
    await this.options.store.observeMailbox(capture, mailbox);
  }

  private async flush(): Promise<void> {
    let capture = this.latest();
    if (!capture || !enabled(capture)) return;
    const sms = capture.config.smsForwardEnabled ? (await this.options.repo.discoverSms(DISCOVERY_LIMIT)).slice(0, DISCOVERY_LIMIT) : [];
    capture = this.latest();
    if (!capture || !enabled(capture)) return;
    const alerts = capture.config.alertsEnabled ? (await this.options.repo.discoverAlerts(DISCOVERY_LIMIT)).slice(0, DISCOVERY_LIMIT) : [];
    // Interleave lanes so an SMS backlog cannot starve new alert episodes (or vice versa).
    this.alertsFirst = !this.alertsFirst;
    const lanes = this.alertsFirst ? [alerts, sms] : [sms, alerts];
    let considered = 0;
    for (let index = 0; index < DISCOVERY_LIMIT && considered < DELIVERY_LIMIT; index++) {
      for (const lane of lanes) {
        const id = lane[index];
        if (id === undefined || considered >= DELIVERY_LIMIT) continue;
        ++considered;
        capture = this.latest();
        if (!capture || !enabled(capture)) return;
        const isAlert = lane === alerts;
        if (isAlert ? !capture.config.alertsEnabled : !capture.config.smsForwardEnabled) continue;
        this.assertCapture(capture);
        const claim = await (isAlert ? this.options.repo.claimAlert(id, capture) : this.options.repo.claimSms(id, capture));
        // Once claimed, always settle the ORIGINAL identity, even if this await retired its scope.
        if (claim) await this.deliver(capture, claim);
      }
    }
    capture = this.latest();
    if (!capture || !pop3Enabled(capture)) return;
    const key = scopeKey(capture.scope), at = this.now();
    const interval = Math.max(30, Math.min(3600, capture.config.pop3.pollIntervalSec)) * 1000;
    if (this.poll?.key === key && at >= this.poll.at && at - this.poll.at < interval) return;
    this.poll = { key, at };
    if (pop3Configured(capture)) await this.pollMailbox(capture);
    else await this.observe(capture, 'pop3', this.disabled('NOT_CONFIGURED'));
  }

  private interrupted(capture: EmailCapture, handoff: boolean): EmailResult | null {
    let reason: EmailReason;
    if (this.stopped) reason = handoff ? 'INTERRUPTED_AFTER_HANDOFF' : 'INTERRUPTED_BEFORE_HANDOFF';
    else {
      try { this.assertCapture(capture); return null; }
      catch (error) { reason = fixedReason(error, 'OWNERSHIP_LOST'); }
    }
    return { outcome: handoff ? 'unknown' : 'suppressed', reason,
      stage: handoff ? 'handoff' : 'admission', dispatched: handoff };
  }

  private async deliver(capture: EmailCapture, claim: EmailRuntimeClaim): Promise<void> {
    let handoffStarted = false, handoffReady = false;
    let handoffFlight: Promise<void> | undefined;
    let result: EmailResult;
    try {
      this.assertCapture(capture);
      if (!smtpEnabled(capture)) result = { outcome: 'suppressed', reason: 'DISABLED', stage: 'admission', dispatched: false };
      else if (!smtpConfigured(capture)) result = { outcome: 'suppressed', reason: 'NOT_CONFIGURED', stage: 'admission', dispatched: false };
      else {
        result = await this.transports.send(this.smtpOptions(capture, () => {
          this.assertCapture(capture);
          if (handoffStarted) throw fault('EMAIL_HANDOFF_REUSED', 'PROTOCOL_ERROR');
          // An uncertain commit is conservatively unknown, even if no message bytes were written.
          handoffStarted = true;
          handoffFlight = (async () => {
            try { await claim.beforeHandoff(); }
            catch (error) { throw fault('EMAIL_HANDOFF_UNAVAILABLE', fixedReason(error, 'COMMIT_UNKNOWN')); }
            this.assertCapture(capture);
            handoffReady = true;
          })();
          // A wire deadline can finish BEFORE the admitted SQL. Keep it observed until drained.
          void handoffFlight.catch(() => {});
          return handoffFlight;
        }), claim.message);
        if (handoffStarted && !handoffReady && result.outcome === 'suppressed') {
          result = { ...result, outcome: 'unknown', stage: 'handoff' };
        } else if (result.outcome === 'accepted' && (!handoffReady || !result.dispatched)) {
          result = { outcome: 'unknown', reason: 'PROTOCOL_ERROR', stage: 'handoff', dispatched: handoffStarted || result.dispatched };
        }
      }
    } catch (error) {
      result = { outcome: handoffStarted ? 'unknown' : 'suppressed', reason: fixedReason(error, 'TRANSPORT_ERROR'),
        stage: handoffStarted ? 'handoff' : 'admission', dispatched: handoffReady };
    }
    if (handoffFlight) {
      try { await handoffFlight; }
      catch (error) { result = { outcome: 'unknown', reason: fixedReason(error, 'COMMIT_UNKNOWN'), stage: 'handoff', dispatched: handoffReady }; }
    }
    result = this.interrupted(capture, handoffStarted || result.dispatched) ?? result;
    // Not guarded by capture/current/admission: retirement must not strand an already claimed original row.
    await claim.settle(result);
    if (!this.current(capture)) return;
    const observation = this.observation(result.reason);
    // A greeting/RCPT rejection alone does not prove authentication succeeded.
    if (handoffReady && result.reason === 'UPSTREAM_REJECTED') observation.state = 'ready';
    await this.observe(capture, 'smtp', observation);
    await this.publish(capture);
  }

  private async pollMailbox(capture: EmailCapture): Promise<void> {
    let session: Pop3Session | undefined;
    let reason: EmailReason = 'READY';
    let phase: 'network' | 'durable' = 'network';
    try {
      this.assertCapture(capture);
      phase = 'durable';
      const previous = await this.options.repo.readMailbox();
      this.assertCapture(capture);
      if (previous.state === 'blocked') {
        await this.options.store.observeMailbox(capture, previous);
        return;
      }
      phase = 'network';
      session = await this.transports.openPop3(this.pop3Options(capture));
      this.assertCapture(capture);
      const list = await session.list();
      this.assertCapture(capture);
      validateList(list);
      phase = 'durable';
      const state = await this.options.repo.beginUidl(capture, list);
      this.assertCapture(capture);
      if (!state.baseline) {
        for (const item of state.newItems.slice(0, DISCOVERY_LIMIT)) {
          this.assertCapture(capture);
          if (!list.some(entry => entry.number === item.number && entry.uidl === item.uidl)) throw fault('EMAIL_MAILBOX_INVALID', 'MAILBOX_INVALID');
          phase = 'network';
          const raw = await session.retrieve(item.number);
          this.assertCapture(capture);
          if (!Buffer.isBuffer(raw) || raw.length > MESSAGE_LIMIT) throw fault('EMAIL_MAILBOX_LIMIT', 'MAILBOX_LIMIT');
          const command = verifyCommandMail(capture, raw, this.now(), state.activatedAt);
          this.assertCapture(capture);
          phase = 'durable';
          if (command) {
            const disposition = await this.options.repo.acceptCommand(capture, command);
            this.assertCapture(capture);
            if (!['queued', 'duplicate', 'rejected', 'conflict'].includes(disposition.state)) throw fault('EMAIL_COMMAND_UNAVAILABLE', 'COMMIT_UNKNOWN');
            if (disposition.state === 'queued' && disposition.deviceId) {
              // Waking is a hint to the EXISTING dispatcher, not an alternate SMS sender.
              try { await this.options.wakeDevice(disposition.deviceId); } catch { /* Periodic dispatch can still discover the durable task. */ }
              this.assertCapture(capture);
            }
          }
          // Null verification is a KNOWN rejection; a failed/uncertain transaction never reaches this mark.
          await this.options.repo.markUidl(capture, item.uidl);
          this.assertCapture(capture);
        }
      }
    } catch (error) {
      reason = fixedReason(error, phase === 'durable' ? 'COMMIT_UNKNOWN' : 'TRANSPORT_ERROR');
      if (this.current(capture) && BLOCKING_REASONS.includes(reason)) {
        try { await this.options.repo.blockMailbox(capture, reason); }
        catch { reason = 'COMMIT_UNKNOWN'; }
      }
    } finally {
      if (session) {
        try { await session.close(); }
        catch { if (reason === 'READY') reason = 'TRANSPORT_ERROR'; }
      }
    }
    if (!this.current(capture)) return;
    await this.observe(capture, 'pop3', this.observation(reason));
    await this.mailbox(capture);
    await this.publish(capture);
  }

  private async checkCurrent(capture: EmailCapture): Promise<EmailHealth> {
    this.assertCapture(capture);
    const readback = await this.options.store.read();
    this.assertCapture(capture);
    if (!sameScope(readback.scope, capture.scope)) throw fault('EMAIL_CONFIG_CONFLICT', 'CONFIG_CHANGED');
    const health: EmailHealth = { ...readback.health, smtp: { ...readback.health.smtp }, pop3: { ...readback.health.pop3 },
      mailbox: { ...readback.health.mailbox }, delivery: 'unobserved' };
    if (!smtpEnabled(capture)) health.smtp = this.disabled('DISABLED');
    else if (!smtpConfigured(capture)) health.smtp = this.disabled('NOT_CONFIGURED');
    else {
      try {
        const observation = await this.transports.checkSmtp(this.smtpOptions(capture));
        this.assertCapture(capture);
        health.smtp = this.observation(fixedReason(observation, 'PROTOCOL_ERROR'));
      } catch (error) { this.assertCapture(capture); health.smtp = this.observation(fixedReason(error, 'TRANSPORT_ERROR')); }
    }
    await this.observe(capture, 'smtp', health.smtp);
    this.assertCapture(capture);
    if (!pop3Enabled(capture)) health.pop3 = this.disabled('DISABLED');
    else if (!pop3Configured(capture)) health.pop3 = this.disabled('NOT_CONFIGURED');
    else {
      let session: Pop3Session | undefined;
      let reason: EmailReason = 'READY';
      try {
        session = await this.transports.openPop3(this.pop3Options(capture));
        this.assertCapture(capture);
        validateList(await session.list());
        this.assertCapture(capture);
      } catch (error) { this.assertCapture(capture); reason = fixedReason(error, 'TRANSPORT_ERROR'); }
      finally {
        if (session) try { await session.close(); } catch { if (reason === 'READY') reason = 'TRANSPORT_ERROR'; }
      }
      this.assertCapture(capture);
      health.pop3 = this.observation(reason);
    }
    await this.observe(capture, 'pop3', health.pop3);
    this.assertCapture(capture);
    await this.publish(capture);
    this.assertCapture(capture);
    return health;
  }
}
