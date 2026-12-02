import { afterEach, expect, it, vi } from 'vitest';
import { generateCommand, verifyCommandMail } from '../src/email/command.js';
import { EmailRuntime, type EmailRuntimeClaim, type EmailRuntimeRepository, type EmailRuntimeStore } from '../src/email/runtime.js';
import { defaultEmailConfig, emptyEmailHealth } from '../src/email/types.js';
import type { EmailCapture, EmailConfig, EmailMailboxPublic, EmailObservation, EmailReadback, EmailResult, EmailTransports, Pop3Item, Pop3Session, SmtpMessage } from '../src/email/types.js';

const accepted: EmailResult = { outcome: 'accepted', reason: 'UPSTREAM_ACCEPTED', stage: 'settled', dispatched: true };
const ready = (): EmailObservation => ({ state: 'ready', reason: 'READY', observedAt: 1_800_000_000_000 });
const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const runtimes: EmailRuntime[] = [];
afterEach(async () => { await Promise.all(runtimes.splice(0).map(runtime => runtime.stop())); vi.useRealTimers(); });

function fixture(flags: Partial<EmailConfig> = {}) {
  let at = 1_800_000_000_000, admitted = true, revision = 0;
  let capture: EmailCapture;
  let controller = new AbortController();
  let mailbox: EmailMailboxPublic = { state: 'uninitialized', reason: 'BASELINE_REQUIRED', observedAt: null };
  const health = emptyEmailHealth();
  let activatedAt = 0;
  const seen = new Set<string>();
  const sms = new Map<string, EmailRuntimeClaim>(), alerts = new Map<string, EmailRuntimeClaim>();
  let items: Pop3Item[] = [];
  const mails = new Map<number, Buffer>();
  const base = defaultEmailConfig();
  base.smtp = { host: 'smtp.invalid', port: 465, security: 'tls', username: 'synthetic', from: 'gateway@example.invalid', recipients: ['operator@example.invalid'] };
  base.pop3 = { host: 'pop3.invalid', port: 995, security: 'tls', username: 'synthetic', mailboxAddress: 'commands@example.invalid', allowedSenders: ['operator@example.invalid'], pollIntervalSec: 30 };
  function replace(config: Partial<EmailConfig> = {}) {
    controller.abort(); controller = new AbortController();
    const ownController = controller;
    const own: EmailCapture = {
      scope: { installationId: 'install_fixture', epoch: 'epoch_' + ++revision, keyId: 'key_fixture', revision },
      config: structuredClone({ ...base, ...config }),
      secrets: { smtpPassword: 'synthetic-password', pop3Password: 'synthetic-password', commandKey: Buffer.alloc(32, 7).toString('base64url') },
      signal: ownController.signal,
      isCurrent: () => capture === own && !ownController.signal.aborted,
      assertCurrent: () => { if (!own.isCurrent()) throw new Error('EMAIL_CONFIG_CONFLICT'); },
    };
    capture = own; seen.clear(); activatedAt = 0;
    mailbox = { state: 'uninitialized', reason: 'BASELINE_REQUIRED', observedAt: null };
    return own;
  }
  replace(flags);
  const store = {
    capture: vi.fn(() => capture),
    read: vi.fn(async (): Promise<EmailReadback> => ({ schemaVersion: 1, revision: capture.scope.revision, scope: capture.scope,
      config: capture.config, secrets: { smtpPasswordSet: true, pop3PasswordSet: true, commandKeySet: true },
      health: { ...health, mailbox: { ...mailbox } } })),
    observe: vi.fn<EmailRuntimeStore['observe']>(async (original, lane, observation) => { original.assertCurrent(); health[lane] = observation; }),
    observeMailbox: vi.fn<EmailRuntimeStore['observeMailbox']>(async (original, value) => { original.assertCurrent(); health.mailbox = value; }),
  } satisfies EmailRuntimeStore;
  const repo = {
    recoverInterrupted: vi.fn<EmailRuntimeRepository['recoverInterrupted']>(async () => {}),
    discoverSms: vi.fn<EmailRuntimeRepository['discoverSms']>(async limit => [...sms.keys()].slice(0, limit)),
    claimSms: vi.fn<EmailRuntimeRepository['claimSms']>(async (id) => { const claim = sms.get(id) ?? null; sms.delete(id); return claim; }),
    discoverAlerts: vi.fn<EmailRuntimeRepository['discoverAlerts']>(async limit => [...alerts.keys()].slice(0, limit)),
    claimAlert: vi.fn<EmailRuntimeRepository['claimAlert']>(async (id) => { const claim = alerts.get(id) ?? null; alerts.delete(id); return claim; }),
    beginUidl: vi.fn<EmailRuntimeRepository['beginUidl']>(async (original, list) => {
      original.assertCurrent();
      if (!activatedAt) {
        activatedAt = at; for (const item of list) seen.add(item.uidl);
        mailbox = { state: 'ready', reason: 'READY', observedAt: at };
        return { baseline: true, activatedAt, newItems: [] };
      }
      return { baseline: false, activatedAt, newItems: list.filter(item => !seen.has(item.uidl)) };
    }),
    markUidl: vi.fn<EmailRuntimeRepository['markUidl']>(async (original, uidl) => { original.assertCurrent(); seen.add(uidl); }),
    blockMailbox: vi.fn<EmailRuntimeRepository['blockMailbox']>(async (original, reason) => {
      original.assertCurrent(); mailbox = { state: 'blocked', reason, observedAt: at };
    }),
    acceptCommand: vi.fn<EmailRuntimeRepository['acceptCommand']>(async (_original, command) => ({ state: 'queued', deviceId: command.deviceId })),
    readMailbox: vi.fn<EmailRuntimeRepository['readMailbox']>(async () => ({ ...mailbox })),
  } satisfies EmailRuntimeRepository;
  const session = {
    list: vi.fn<Pop3Session['list']>(async () => items.map(item => ({ ...item }))),
    retrieve: vi.fn<Pop3Session['retrieve']>(async number => mails.get(number) ?? Buffer.from('not a command')),
    close: vi.fn<Pop3Session['close']>(async () => {}),
  } satisfies Pop3Session;
  const transports = {
    send: vi.fn<EmailTransports['send']>(async options => {
      options.assertCurrent(); await options.beforeHandoff!(); options.assertCurrent(); return { ...accepted };
    }),
    checkSmtp: vi.fn<EmailTransports['checkSmtp']>(async () => ready()),
    openPop3: vi.fn<EmailTransports['openPop3']>(async () => session),
  } satisfies EmailTransports;
  const wake = vi.fn(async (_id: string) => {}), publish = vi.fn(async () => {});
  const runtime = new EmailRuntime({ store, repo, transports, wakeDevice: wake, publish, now: () => at,
    assertAdmission: () => { if (!admitted) throw new Error('private ownership detail'); } });
  runtimes.push(runtime);
  function add(id: string, lane: 'sms' | 'alert' = 'sms') {
    const message: SmtpMessage = { from: capture.config.smtp.from, to: capture.config.smtp.recipients,
      subject: 'Synthetic ' + id, text: 'Synthetic fixture only', messageId: id + '@example.invalid' };
    const claim = { message, beforeHandoff: vi.fn<EmailRuntimeClaim['beforeHandoff']>(async () => {}),
      settle: vi.fn<EmailRuntimeClaim['settle']>(async () => {}) };
    (lane === 'sms' ? sms : alerts).set(id, claim);
    return claim;
  }
  const input = { deviceId: 'dev_01ARZ3NDEKTSV4RRFFQ69G5FAV', simId: 'sim_01ARZ3NDEKTSV4RRFFQ69G5FAW',
    to: '+8613800138000', body: 'Synthetic only', requestId: '12345678-1234-4123-8123-123456789abc' };
  function commandMail(requestId = input.requestId, own = capture, issuedAt = at) {
    const generated = generateCommand(own, { ...input, requestId }, issuedAt);
    return Buffer.from('From: operator@example.invalid\r\nTo: ' + own.config.pop3.mailboxAddress +
      '\r\nContent-Type: text/plain; charset=utf-8\r\nSubject: SIP2IM SMS command\r\n\r\n' + generated.body.replace(/\n/g, '\r\n'));
  }
  return { runtime, store, repo, transports, session, wake, publish, add, replace, input, commandMail, mails, seen, health,
    get capture() { return capture; }, at(value: number) { at = value; }, advance(ms = 30_000) { at += ms; },
    items(value: Pop3Item[]) { items = value; }, mailbox(value: EmailMailboxPublic) { mailbox = value; },
    revoke() { admitted = false; } };
}

it('recovers once before scheduling and keeps default-off ticks/checks socket-free', async () => {
  vi.useFakeTimers();
  const f = fixture(); const start = f.runtime.start();
  expect(f.runtime.start()).toBe(start); await start;
  await f.runtime.tick(); await vi.advanceTimersByTimeAsync(4000);
  f.health.smtp = ready(); f.health.pop3 = ready();
  const checked = await f.runtime.check(f.capture);
  expect(f.repo.recoverInterrupted).toHaveBeenCalledTimes(1);
  expect(f.repo.discoverSms).not.toHaveBeenCalled(); expect(f.repo.discoverAlerts).not.toHaveBeenCalled();
  expect(f.transports.send).not.toHaveBeenCalled(); expect(f.transports.checkSmtp).not.toHaveBeenCalled();
  expect(f.transports.openPop3).not.toHaveBeenCalled();
  expect(checked.smtp).toMatchObject({ state: 'disabled', reason: 'DISABLED' });
  expect(checked.pop3).toMatchObject({ state: 'disabled', reason: 'DISABLED' });
  expect(checked.delivery).toBe('unobserved');
});

it('does not discover or open wire work while interrupted recovery is still running', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const gate = deferred<void>();
  f.repo.recoverInterrupted.mockReturnValueOnce(gate.promise); f.add('one');
  const start = f.runtime.start(), tick = f.runtime.tick(); await turn();
  expect(f.repo.discoverSms).not.toHaveBeenCalled(); gate.resolve(); await Promise.all([start, tick]);
  expect(f.transports.send).toHaveBeenCalledTimes(1);
});

it('schedules a single finite automatic tick only after flags become enabled', async () => {
  vi.useFakeTimers(); const f = fixture(); await f.runtime.start();
  await vi.advanceTimersByTimeAsync(1000); expect(f.repo.discoverSms).not.toHaveBeenCalled();
  f.replace({ enabled: true, smsForwardEnabled: true }); f.add('new');
  await vi.advanceTimersByTimeAsync(1000); expect(f.transports.send).toHaveBeenCalledTimes(1);
  await f.runtime.stop(); await vi.advanceTimersByTimeAsync(3000); expect(f.transports.send).toHaveBeenCalledTimes(1);
});

it('bounds discovery to sixteen per lane and dispatch to eight interleaved original claims', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true, alertsEnabled: true });
  for (let i = 0; i < 20; i++) { f.add('sms-' + i); f.add('alert-' + i, 'alert'); }
  await f.runtime.start(); await f.runtime.tick();
  expect(f.repo.discoverSms).toHaveBeenCalledExactlyOnceWith(16);
  expect(f.repo.discoverAlerts).toHaveBeenCalledExactlyOnceWith(16);
  expect(f.repo.claimSms).toHaveBeenCalledTimes(4); expect(f.repo.claimAlert).toHaveBeenCalledTimes(4);
  expect(f.transports.send).toHaveBeenCalledTimes(8);
  expect(f.transports.send.mock.calls.slice(0, 2).map(([, message]) => message.subject)).toEqual(['Synthetic alert-0', 'Synthetic sms-0']);
});

it('coalesces ticks and manual checks while serializing all network operations', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true, smsCommandsEnabled: true }); f.add('one');
  const send = deferred<EmailResult>();
  f.transports.send.mockImplementationOnce(async options => { await options.beforeHandoff!(); return send.promise; });
  await f.runtime.start(); const tick = f.runtime.tick(); await turn();
  expect(f.runtime.tick()).toBe(tick);
  const checked = f.runtime.check(f.capture); expect(f.runtime.check(f.capture)).toBe(checked); await turn();
  expect(f.transports.checkSmtp).not.toHaveBeenCalled(); expect(f.transports.openPop3).not.toHaveBeenCalled();
  send.resolve(accepted); await Promise.all([tick, checked]);
  expect(f.transports.checkSmtp).toHaveBeenCalledTimes(1); expect(f.session.close).toHaveBeenCalledTimes(2);
});

it('settles exactly once after confirmed one-way handoff without claiming delivery', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one');
  await f.runtime.start(); await f.runtime.tick(); await f.runtime.tick();
  expect(claim.beforeHandoff).toHaveBeenCalledTimes(1); expect(claim.settle).toHaveBeenCalledExactlyOnceWith(accepted);
  expect(f.transports.send).toHaveBeenCalledTimes(1); expect(f.health.smtp.state).toBe('ready');
  expect(f.health.delivery).toBe('unobserved');
});

it('uses the latest capture for each new claim but never recaptures an original network attempt', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const old = f.capture;
  const one = f.add('one'), two = f.add('two');
  one.settle.mockImplementationOnce(async () => { f.replace({ enabled: true, smsForwardEnabled: true }); });
  await f.runtime.start(); await f.runtime.tick();
  expect(f.repo.claimSms.mock.calls.map(([, capture]) => capture)).toEqual([old, f.capture]);
  expect(f.transports.send.mock.calls[0]![0].password).toBe(old.secrets.smtpPassword);
  expect(two.settle).toHaveBeenCalledTimes(1); expect(f.publish).toHaveBeenCalledTimes(1);
});

it('settles a claim returned after scope retirement without opening a socket or publishing its result', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one'), gate = deferred<EmailRuntimeClaim | null>();
  f.repo.claimSms.mockReturnValueOnce(gate.promise); await f.runtime.start(); const tick = f.runtime.tick(); await turn();
  f.replace(); gate.resolve(claim); await tick;
  expect(f.transports.send).not.toHaveBeenCalled(); expect(claim.beforeHandoff).not.toHaveBeenCalled();
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'suppressed', reason: 'CONFIG_CHANGED', dispatched: false }));
  expect(f.store.observe).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled();
});

it('gates the SMTP final write again after the handoff SQL await', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one'), gate = deferred<void>();
  claim.beforeHandoff.mockReturnValueOnce(gate.promise); let bodyWritten = false;
  f.transports.send.mockImplementationOnce(async options => { await options.beforeHandoff!(); options.assertCurrent(); bodyWritten = true; return accepted; });
  await f.runtime.start(); const tick = f.runtime.tick(); await turn(); f.replace(); gate.resolve(); await tick;
  expect(bodyWritten).toBe(false); expect(claim.settle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'unknown', reason: 'CONFIG_CHANGED' }));
  expect(f.store.observe).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled();
});

it('retains unknown original scope after a late network success from a retired capture', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one'), sent = deferred<EmailResult>();
  f.transports.send.mockImplementationOnce(async options => { await options.beforeHandoff!(); return sent.promise; });
  await f.runtime.start(); const tick = f.runtime.tick(); await turn(); f.replace(); sent.resolve(accepted); await tick;
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith({ outcome: 'unknown', reason: 'CONFIG_CHANGED', stage: 'handoff', dispatched: true });
  expect(f.store.observe).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled();
});

it('treats an uncertain handoff commit as unknown even when the transport says suppressed', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one');
  claim.beforeHandoff.mockRejectedValueOnce(new Error('private SQL secret'));
  f.transports.send.mockImplementationOnce(async options => { try { await options.beforeHandoff!(); } catch { /* synthetic client cleanup */ }
    return { outcome: 'suppressed', reason: 'COMMIT_UNKNOWN', stage: 'admission', dispatched: false }; });
  await f.runtime.start(); await f.runtime.tick();
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith({ outcome: 'unknown', reason: 'COMMIT_UNKNOWN', stage: 'handoff', dispatched: false });
});

it('drains a handoff SQL promise even if the wire deadline has already returned', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one'), sql = deferred<void>();
  claim.beforeHandoff.mockReturnValueOnce(sql.promise);
  f.transports.send.mockImplementationOnce(async options => { void options.beforeHandoff!().catch(() => {});
    return { outcome: 'suppressed', reason: 'DEADLINE_EXCEEDED', stage: 'admission', dispatched: false }; });
  await f.runtime.start(); const tick = f.runtime.tick(); await turn(); const stop = f.runtime.stop(); let stopped = false;
  void stop.then(() => { stopped = true; }); await turn();
  expect(claim.settle).not.toHaveBeenCalled(); expect(stopped).toBe(false);
  sql.resolve(); await Promise.all([tick, stop]);
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'unknown', reason: 'INTERRUPTED_AFTER_HANDOFF' }));
});

it('aborts a child SMTP signal and waits for original settlement before stop resolves', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one'), settlement = deferred<void>();
  claim.settle.mockReturnValueOnce(settlement.promise); let childSignal: AbortSignal | undefined;
  f.transports.send.mockImplementationOnce(async options => { await options.beforeHandoff!(); childSignal = options.signal;
    return new Promise<EmailResult>((_resolve, reject) => options.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); });
  await f.runtime.start(); const tick = f.runtime.tick(); await turn(); const stop = f.runtime.stop(); expect(f.runtime.stop()).toBe(stop);
  let drained = false; void stop.then(() => { drained = true; }); await turn();
  expect(childSignal?.aborted).toBe(true); expect(drained).toBe(false); expect(claim.settle).toHaveBeenCalledTimes(1);
  settlement.resolve(); await Promise.all([tick, stop]); expect(drained).toBe(true);
  expect(f.store.observe).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled();
});

it('combines configuration abort with the runtime stop signal without replacing original authority', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const original = f.capture, claim = f.add('one');
  let signal: AbortSignal | undefined;
  f.transports.send.mockImplementationOnce(async options => { signal = options.signal;
    return new Promise<EmailResult>((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); });
  await f.runtime.start(); const tick = f.runtime.tick(); await turn(); f.replace(); await tick;
  expect(signal?.aborted).toBe(true); expect(original.signal.aborted).toBe(true);
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'suppressed', reason: 'CONFIG_CHANGED' }));
});

it('fences ownership loss after durable handoff before writing body bytes', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one');
  claim.beforeHandoff.mockImplementationOnce(async () => { f.revoke(); }); let written = false;
  f.transports.send.mockImplementationOnce(async options => { await options.beforeHandoff!(); written = true; return accepted; });
  await f.runtime.start(); await f.runtime.tick();
  expect(written).toBe(false); expect(claim.settle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'unknown', reason: 'OWNERSHIP_LOST' }));
  expect(f.publish).not.toHaveBeenCalled();
});

it('fails closed on missing SMTP settings and never calls a transport', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); f.capture.secrets.smtpPassword = null; const claim = f.add('one');
  await f.runtime.start(); await f.runtime.tick();
  expect(f.transports.send).not.toHaveBeenCalled();
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith({ outcome: 'suppressed', reason: 'NOT_CONFIGURED', stage: 'admission', dispatched: false });
});

it('sanitizes thrown transport errors and treats result persistence failure as no retry', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one');
  f.transports.send.mockRejectedValueOnce(new Error('password=secret upstream raw response'));
  claim.settle.mockRejectedValueOnce(new Error('private DB')); await f.runtime.start(); await f.runtime.tick(); await f.runtime.tick();
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith({ outcome: 'suppressed', reason: 'TRANSPORT_ERROR', stage: 'admission', dispatched: false });
  expect(f.transports.send).toHaveBeenCalledTimes(1); expect(f.publish).not.toHaveBeenCalled();
});

it('first POP poll baselines the complete UIDL set without RETR or SMS acceptance', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); f.items([{ number: 1, uidl: 'old' }]); f.mails.set(1, f.commandMail());
  await f.runtime.start(); await f.runtime.tick();
  expect(f.repo.beginUidl).toHaveBeenCalledExactlyOnceWith(f.capture, [{ number: 1, uidl: 'old' }]);
  expect(f.session.retrieve).not.toHaveBeenCalled(); expect(f.repo.acceptCommand).not.toHaveBeenCalled();
  expect(f.seen.has('old')).toBe(true); expect(f.session.close).toHaveBeenCalledTimes(1);
  expect(f.store.observeMailbox).toHaveBeenCalledWith(f.capture, expect.objectContaining({ state: 'ready' }));
});

it('polls on the configured interval and resets the baseline immediately for a new scope', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); await f.runtime.start(); await f.runtime.tick();
  f.advance(29_999); await f.runtime.tick(); expect(f.transports.openPop3).toHaveBeenCalledTimes(1);
  f.advance(1); await f.runtime.tick(); expect(f.transports.openPop3).toHaveBeenCalledTimes(2);
  f.replace({ enabled: true, smsCommandsEnabled: true }); await f.runtime.tick(); expect(f.transports.openPop3).toHaveBeenCalledTimes(3);
  expect(f.repo.beginUidl.mock.results.length).toBe(3); expect(f.session.retrieve).not.toHaveBeenCalled();
});

it('retrieves at most sixteen NEW items and does not mark or lose the remaining batch', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); await f.runtime.start(); await f.runtime.tick();
  f.items(Array.from({ length: 20 }, (_, i) => ({ number: i + 1, uidl: 'new-' + i }))); f.advance(); await f.runtime.tick();
  expect(f.session.retrieve).toHaveBeenCalledTimes(16); expect(f.repo.markUidl).toHaveBeenCalledTimes(16); expect(f.seen.has('new-16')).toBe(false);
  f.advance(); await f.runtime.tick(); expect(f.session.retrieve).toHaveBeenCalledTimes(20); expect(f.seen.size).toBe(20);
  expect(f.repo.acceptCommand).not.toHaveBeenCalled(); expect(f.wake).not.toHaveBeenCalled();
});

it('verifies signed command MIME before durable acceptance and wakes only newly queued results', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); await f.runtime.start(); await f.runtime.tick(); f.advance();
  f.items(Array.from({ length: 5 }, (_, i) => ({ number: i + 1, uidl: 'mail-' + i })));
  for (let i = 1; i <= 5; i++) f.mails.set(i, f.commandMail());
  f.mails.set(5, Buffer.from('From: forged@example.invalid\r\n\r\ninvalid'));
  f.repo.acceptCommand.mockResolvedValueOnce({ state: 'queued', deviceId: f.input.deviceId }).mockResolvedValueOnce({ state: 'duplicate', deviceId: f.input.deviceId })
    .mockResolvedValueOnce({ state: 'rejected', deviceId: f.input.deviceId }).mockResolvedValueOnce({ state: 'conflict', deviceId: f.input.deviceId });
  await f.runtime.tick(); expect(f.repo.acceptCommand).toHaveBeenCalledTimes(4);
  expect(f.repo.acceptCommand.mock.calls[0]![1]).toMatchObject({ deviceId: f.input.deviceId, simId: f.input.simId, requestId: f.input.requestId });
  expect(f.wake).toHaveBeenCalledExactlyOnceWith(f.input.deviceId); expect(f.repo.markUidl).toHaveBeenCalledTimes(5);
});

it('does not mark a UIDL after an uncertain command commit and permits exact UUID reconciliation later', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); await f.runtime.start(); await f.runtime.tick(); f.advance();
  f.items([{ number: 1, uidl: 'same-mail' }]); f.mails.set(1, f.commandMail());
  f.repo.acceptCommand.mockRejectedValueOnce(new Error('private SQL failure')).mockResolvedValueOnce({ state: 'duplicate' });
  await f.runtime.tick(); expect(f.repo.markUidl).not.toHaveBeenCalled(); expect(f.wake).not.toHaveBeenCalled();
  expect(f.health.pop3).toMatchObject({ state: 'unknown', reason: 'COMMIT_UNKNOWN' });
  f.advance(); await f.runtime.tick(); expect(f.repo.markUidl).toHaveBeenCalledExactlyOnceWith(f.capture, 'same-mail');
  expect(f.repo.acceptCommand.mock.calls.map(([, command]) => command.requestId)).toEqual([f.input.requestId, f.input.requestId]);
  expect(f.wake).not.toHaveBeenCalled();
});

it('does not mark, accept, publish or wake for a retrieved mail after its capture retires', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); await f.runtime.start(); await f.runtime.tick();
  f.advance(); f.items([{ number: 1, uidl: 'new' }]); const raw = f.commandMail(), retrieve = deferred<Buffer>();
  f.session.retrieve.mockReturnValueOnce(retrieve.promise); f.publish.mockClear(); f.store.observe.mockClear(); f.store.observeMailbox.mockClear();
  const tick = f.runtime.tick(); await turn(); f.replace(); retrieve.resolve(raw); await tick;
  expect(f.repo.acceptCommand).not.toHaveBeenCalled(); expect(f.repo.markUidl).not.toHaveBeenCalled(); expect(f.wake).not.toHaveBeenCalled();
  expect(f.store.observe).not.toHaveBeenCalled(); expect(f.store.observeMailbox).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled();
  expect(f.session.close).toHaveBeenCalledTimes(2);
});

it('does not wake or mark after configuration retirement during command disposition', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); await f.runtime.start(); await f.runtime.tick(); f.advance();
  f.items([{ number: 1, uidl: 'new' }]); f.mails.set(1, f.commandMail()); const commit = deferred<{ state: 'queued'; deviceId: string }>();
  f.repo.acceptCommand.mockReturnValueOnce(commit.promise); const tick = f.runtime.tick(); await turn();
  f.replace(); commit.resolve({ state: 'queued', deviceId: f.input.deviceId }); await tick;
  expect(f.repo.markUidl).not.toHaveBeenCalled(); expect(f.wake).not.toHaveBeenCalled();
});

it.each([
  { list: [{ number: 1, uidl: 'duplicate' }, { number: 2, uidl: 'duplicate' }], reason: 'MAILBOX_INVALID' },
  { list: [{ number: 1, uidl: 'x'.repeat(71) }], reason: 'MAILBOX_INVALID' },
  { list: [{ number: 1, uidl: 'large', size: 128 * 1024 + 1 }], reason: 'MAILBOX_LIMIT' },
  { list: Array.from({ length: 2049 }, (_, i) => ({ number: i + 1, uidl: 'id-' + i })), reason: 'MAILBOX_LIMIT' },
])('blocks invalid/overlarge full UIDL inventory with $reason and never baselines its prefix', async ({ list, reason }) => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); f.items(list); await f.runtime.start(); await f.runtime.tick();
  expect(f.repo.beginUidl).not.toHaveBeenCalled(); expect(f.session.retrieve).not.toHaveBeenCalled();
  expect(f.repo.blockMailbox).toHaveBeenCalledExactlyOnceWith(f.capture, reason);
  f.advance(); await f.runtime.tick(); expect(f.transports.openPop3).toHaveBeenCalledTimes(1);
});

it('blocks missing UIDL support without logging or attempting a message', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true });
  f.transports.openPop3.mockRejectedValueOnce(Object.assign(new Error('server raw secret'), { reason: 'UIDL_REQUIRED' }));
  await f.runtime.start(); await f.runtime.tick();
  expect(f.repo.blockMailbox).toHaveBeenCalledExactlyOnceWith(f.capture, 'UIDL_REQUIRED');
  expect(f.health.pop3.reason).toBe('UIDL_REQUIRED'); expect(f.repo.beginUidl).not.toHaveBeenCalled();
});

it('connection check authenticates/lists/closes only, without baseline, retrieval or side effects', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true, smsCommandsEnabled: true }); f.items([{ number: 1, uidl: 'old' }]);
  const health = await f.runtime.check(f.capture);
  expect(health.smtp.state).toBe('ready'); expect(health.pop3.state).toBe('ready'); expect(health.mailbox.state).toBe('uninitialized');
  expect(f.transports.checkSmtp).toHaveBeenCalledTimes(1); expect(f.session.list).toHaveBeenCalledTimes(1); expect(f.session.close).toHaveBeenCalledTimes(1);
  expect(f.transports.send).not.toHaveBeenCalled(); expect(f.session.retrieve).not.toHaveBeenCalled(); expect(f.repo.beginUidl).not.toHaveBeenCalled();
  expect(f.repo.blockMailbox).not.toHaveBeenCalled(); expect(f.repo.acceptCommand).not.toHaveBeenCalled(); expect(f.repo.markUidl).not.toHaveBeenCalled();
});

it('check failures publish fixed authentication/TLS reasons but cannot clear a blocked mailbox', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true, smsCommandsEnabled: true });
  f.mailbox({ state: 'blocked', reason: 'MAILBOX_INVALID', observedAt: 10 });
  f.transports.checkSmtp.mockResolvedValueOnce({ state: 'auth_failed', reason: 'AUTH_FAILED', observedAt: 10 });
  f.transports.openPop3.mockRejectedValueOnce(Object.assign(new Error('privateTLS'), { reason: 'TLS_FAILED' }));
  const health = await f.runtime.check(f.capture); expect(health.smtp.state).toBe('auth_failed'); expect(health.pop3.state).toBe('tls_failed');
  expect(health.mailbox).toMatchObject({ state: 'blocked', reason: 'MAILBOX_INVALID' }); expect(f.repo.beginUidl).not.toHaveBeenCalled();
});

it('does not promote an upstream greeting rejection to authenticated ready', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true });
  f.transports.checkSmtp.mockResolvedValueOnce({ state: 'unavailable', reason: 'UPSTREAM_REJECTED', observedAt: 10 });
  const health = await f.runtime.check(f.capture); expect(health.smtp).toMatchObject({ state: 'unavailable', reason: 'UPSTREAM_REJECTED' });
});

it.each([
  { phase: 'greeting', handoff: false, state: 'unavailable' },
  { phase: 'RCPT', handoff: false, state: 'unavailable' },
  { phase: 'final DATA', handoff: true, state: 'ready' },
])('keeps $phase rejection separate from authenticated readiness', async ({ handoff, state }) => {
  const f = fixture({ enabled: true, smsForwardEnabled: true }); const claim = f.add('one');
  f.transports.send.mockImplementationOnce(async options => {
    if (handoff) await options.beforeHandoff!();
    return { outcome: 'rejected', reason: 'UPSTREAM_REJECTED', stage: handoff ? 'settled' : 'admission', dispatched: handoff };
  });
  await f.runtime.start(); await f.runtime.tick();
  expect(f.health.smtp).toMatchObject({ state, reason: 'UPSTREAM_REJECTED' });
  expect(claim.beforeHandoff).toHaveBeenCalledTimes(handoff ? 1 : 0);
  expect(claim.settle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'rejected', dispatched: handoff }));
});

it('stale check results never observe the new configuration or open another lane', async () => {
  const f = fixture({ enabled: true, smsForwardEnabled: true, smsCommandsEnabled: true }), result = deferred<EmailObservation>();
  f.transports.checkSmtp.mockReturnValueOnce(result.promise); const checked = f.runtime.check(f.capture);
  const rejected = expect(checked).rejects.toMatchObject({ code: 'EMAIL_CONFIG_CONFLICT' }); await turn(); f.replace(); result.resolve(ready()); await rejected;
  expect(f.store.observe).not.toHaveBeenCalled(); expect(f.transports.openPop3).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled();
});

it('generation requires current enabled commands and authoritative ready mailbox but never creates a queue entry', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true });
  await expect(f.runtime.generate(f.input, f.capture)).rejects.toMatchObject({ code: 'EMAIL_BASELINE_REQUIRED' });
  await f.runtime.start(); await f.runtime.tick(); const generated = await f.runtime.generate(f.input, f.capture);
  expect(generated.to).toBe(f.capture.config.pop3.mailboxAddress); expect(generated.requestId).toBe(f.input.requestId);
  expect(verifyCommandMail(f.capture, f.commandMail(), 1_800_000_000_000, 1_800_000_000_000)).not.toBeNull();
  expect(f.repo.acceptCommand).not.toHaveBeenCalled(); expect(f.wake).not.toHaveBeenCalled(); expect(f.transports.send).not.toHaveBeenCalled();
  f.replace(); await expect(f.runtime.generate(f.input, f.capture)).rejects.toMatchObject({ code: 'EMAIL_DISABLED' });
});

it('generation rechecks scope/admission after asynchronous readback and rejects invalid input with fixed error', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }); f.mailbox({ state: 'ready', reason: 'READY', observedAt: 1 });
  await expect(f.runtime.generate({ ...f.input, to: '110' }, f.capture)).rejects.toMatchObject({ code: 'EMAIL_COMMAND_REJECTED' });
  const read = deferred<EmailReadback>(), previous = await f.store.read(); f.store.read.mockReturnValueOnce(read.promise);
  const generated = f.runtime.generate(f.input, f.capture), rejected = expect(generated).rejects.toMatchObject({ code: 'EMAIL_CONFIG_CONFLICT' });
  await turn(); f.replace(); read.resolve(previous); await rejected; expect(f.repo.acceptCommand).not.toHaveBeenCalled();
});

it('stop drains a check and suppresses subsequent network admission', async () => {
  const f = fixture({ enabled: true, smsCommandsEnabled: true }), closed = deferred<void>(); let signal: AbortSignal | undefined;
  f.session.list.mockImplementationOnce(async () => new Promise<Pop3Item[]>((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true })));
  f.session.close.mockReturnValueOnce(closed.promise);
  f.transports.openPop3.mockImplementationOnce(async options => { signal = options.signal; return f.session; });
  const checked = f.runtime.check(f.capture), rejected = expect(checked).rejects.toMatchObject({ code: 'EMAIL_RUNTIME_STOPPED' }); await turn();
  const stop = f.runtime.stop(); let drained = false; void stop.then(() => { drained = true; }); await turn(); expect(signal?.aborted).toBe(true); expect(drained).toBe(false);
  closed.resolve(); await Promise.all([stop, rejected]); await f.runtime.tick();
  expect(f.transports.openPop3).toHaveBeenCalledTimes(1); expect(f.repo.beginUidl).not.toHaveBeenCalled();
});
