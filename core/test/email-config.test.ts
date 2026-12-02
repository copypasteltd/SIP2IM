import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { EmailConfigStore, EmailConfigConflict, EmailConfigInvalid, EmailConfigUnauthorized, EmailConfigUnknown,
  emailConfigSchema, emailSaveSchema } from '../src/email/config.js';
import { defaultEmailConfig, emptyEmailHealth, type EmailConfig, type EmailHealth, type EmailSecrets } from '../src/email/types.js';

const installationId = 'a476acbe-2ef2-4a84-996c-afb5820b0a11';
const initialEpoch = 'b476acbe-2ef2-4a84-996c-afb5820b0a22';
const initialKeyId = 'c476acbe-2ef2-4a84-996c-afb5820b0a33';
const authority = { actor: 'admin-fixture', tokenHash: Buffer.alloc(32, 7) };
const secrets = (): EmailSecrets => ({ smtpPassword: null, pop3Password: null, commandKey: null });
const input = (config = defaultEmailConfig(), expectedRevision = 0) => ({ config, expectedRevision });
function commands(): EmailConfig {
  const config = defaultEmailConfig();
  config.enabled = true; config.smsCommandsEnabled = true;
  config.pop3 = { ...config.pop3, host: 'pop.fixture.test', username: 'operator', mailboxAddress: 'commands@fixture.test',
    allowedSenders: ['admin@fixture.test'] };
  return config;
}
function forwarding(): EmailConfig {
  const config = defaultEmailConfig();
  config.enabled = true; config.smsForwardEnabled = true;
  config.smtp = { ...config.smtp, host: 'smtp.fixture.test', username: 'operator', from: 'gateway@fixture.test',
    recipients: ['admin@fixture.test'] };
  return config;
}
interface Row {
  revision: string; installation_id: string; epoch: string; key_id: string; config: EmailConfig; secrets: EmailSecrets; health: EmailHealth;
}
interface Mailbox { epoch: string; initialized: boolean; blocked_reason: string | null; observed_at: Date | null; seen_uidls: string[]; activated_at: Date | null }
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}
function fixture(options: { config?: EmailConfig; secrets?: EmailSecrets; missing?: boolean } = {}) {
  let persisted: Row | null = options.missing ? null : { revision: '0', installation_id: installationId, epoch: initialEpoch, key_id: initialKeyId,
    config: structuredClone(options.config ?? defaultEmailConfig()), secrets: structuredClone(options.secrets ?? secrets()), health: emptyEmailHealth() };
  let mailbox: Mailbox | null = { epoch: initialEpoch, initialized: true, blocked_reason: null, observed_at: new Date(1000),
    seen_uidls: ['old-uidl-hash'], activated_at: new Date(1000) };
  let draft: Row | null = null, draftMailbox: Mailbox | null = null;
  let owned = true, live = true, lockedSession = true;
  let commit: 'ok' | 'unknown' | 'rollback' = 'ok';
  let rollbackFailed = false, releaseFailed = false;
  let hook: ((sql: string, args: unknown[] | undefined) => Promise<void>) | undefined;
  const run = async (sql: string, args: unknown[] | undefined, transaction: boolean) => {
    await hook?.(sql, args);
    const row = transaction ? draft : persisted;
    if (sql.startsWith('INSERT INTO email_configuration')) {
      if (!persisted) persisted = { revision: '0', installation_id: String(args![0]), epoch: String(args![1]), key_id: String(args![2]),
        config: JSON.parse(String(args![3])), secrets: JSON.parse(String(args![4])), health: JSON.parse(String(args![5])) };
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT c.revision')) {
      const m = mailbox;
      return { rows: persisted ? [{ ...structuredClone(persisted), mailbox_epoch: m?.epoch, mailbox_initialized: m?.initialized,
        mailbox_blocked_reason: m?.blocked_reason, mailbox_observed_at: m?.observed_at }] : [], rowCount: persisted ? 1 : 0 };
    }
    if (sql.startsWith('SELECT revision')) return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
    if (sql.includes('FROM admin_session')) return { rows: [], rowCount: sql.includes('clock_timestamp()') ? Number(live) : Number(lockedSession) };
    if (sql.startsWith('UPDATE email_configuration SET revision')) {
      if (!draft || Number(draft.revision) !== args![5]) return { rows: [], rowCount: 0 };
      draft = { ...draft, revision: String(Number(draft.revision) + 1), epoch: String(args![0]), key_id: String(args![1]),
        config: JSON.parse(String(args![2])), secrets: JSON.parse(String(args![3])), health: JSON.parse(String(args![4])) };
      return { rows: [{ revision: draft.revision }], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO email_mailbox_state')) {
      draftMailbox = { epoch: String(args![0]), initialized: false, activated_at: null, seen_uidls: [], blocked_reason: null, observed_at: null };
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE email_configuration SET health')) {
      if (!persisted || Number(persisted.revision) !== args![2] || persisted.epoch !== args![3] ||
          persisted.installation_id !== args![4] || persisted.key_id !== args![5]) return { rows: [], rowCount: 0 };
      const lane = (args![0] as string[])[0] as keyof Omit<EmailHealth, 'delivery'>;
      (persisted.health[lane] as unknown) = JSON.parse(String(args![1]));
      return { rows: [], rowCount: 1 };
    }
    throw new Error('Unexpected synthetic SQL');
  };
  const poolQuery = vi.fn((sql: string, args?: unknown[]) => run(sql, args, false));
  const clientQuery = vi.fn(async (sql: string, args?: unknown[]) => {
    if (sql === 'BEGIN') { draft = structuredClone(persisted); draftMailbox = structuredClone(mailbox); return { rows: [], rowCount: 0, command: 'BEGIN' }; }
    if (sql === 'COMMIT') {
      await hook?.(sql, args);
      if (commit === 'rollback') return { rows: [], rowCount: 0, command: 'ROLLBACK' };
      persisted = structuredClone(draft); mailbox = structuredClone(draftMailbox);
      if (commit === 'unknown') throw new Error('synthetic private lost COMMIT response');
      return { rows: [], rowCount: 0, command: 'COMMIT' };
    }
    if (sql === 'ROLLBACK') {
      if (rollbackFailed) throw new Error('synthetic private rollback failure');
      return { rows: [], rowCount: 0, command: 'ROLLBACK' };
    }
    return run(sql, args, true);
  });
  const release = vi.fn(() => { if (releaseFailed) throw new Error('synthetic private release failure'); });
  const connect = vi.fn(async () => ({ query: clientQuery, release }));
  const pool = { query: poolQuery, connect } as unknown as pg.Pool;
  const store = new EmailConfigStore(pool, { assertOwnership: () => { if (!owned) throw new Error('private owner details'); } });
  return { store, poolQuery, clientQuery, connect, release, persisted: () => persisted!, mailbox: () => mailbox!,
    ownership: (value: boolean) => { owned = value; }, live: (value: boolean) => { live = value; },
    session: (value: boolean) => { lockedSession = value; }, commit: (value: typeof commit) => { commit = value; },
    rollbackFailure: () => { rollbackFailed = true; }, releaseFailure: () => { releaseFailed = true; },
    hook: (value: typeof hook) => { hook = value; }, replace: (value: Row | null) => { persisted = value; },
  };
}

describe('email configuration schema', () => {
  it('has exact default-off shape and allows globally enabled without any feature', () => {
    expect(emailConfigSchema.parse(defaultEmailConfig())).toEqual(defaultEmailConfig());
    expect(emailConfigSchema.safeParse({ ...defaultEmailConfig(), enabled: true }).success).toBe(true);
    expect(emailConfigSchema.safeParse(commands()).success).toBe(true);
    expect(emailConfigSchema.safeParse(forwarding()).success).toBe(true);
  });
  it.each([
    (c: EmailConfig) => { c.smtp.host = 'https://mail.fixture.test/'; },
    (c: EmailConfig) => { c.smtp.host = 'bad\r\nEHLO injected'; },
    (c: EmailConfig) => { c.smtp.host = 'a'.repeat(64) + '.test'; },
    (c: EmailConfig) => { c.smtp.security = 'plain' as never; },
    (c: EmailConfig) => { c.smtp.port = 0; },
    (c: EmailConfig) => { c.smtp.from = 'Display <admin@fixture.test>'; },
    (c: EmailConfig) => { c.smtp.from = 'a..b@fixture.test'; },
    (c: EmailConfig) => { c.smtp.from = '用户@fixture.test'; },
    (c: EmailConfig) => { c.smtp.from = 'a@fixture.test\r\nBcc:x@test'; },
    (c: EmailConfig) => { c.smtp.recipients = Array.from({ length: 9 }, (_, i) => i + '@fixture.test'); },
    (c: EmailConfig) => { c.pop3.allowedSenders = ['a@fixture.test', 'A@fixture.test']; },
    (c: EmailConfig) => { c.pop3.pollIntervalSec = 29; },
    (c: EmailConfig) => { c.alerts.reminderIntervalSec = 299; },
    (c: EmailConfig) => { c.smtp.username = 'unpaired\ud800'; },
  ])('rejects unsafe endpoints, credentials and unsupported modes', mutate => {
    const config = defaultEmailConfig(); mutate(config);
    expect(emailConfigSchema.safeParse(config).success).toBe(false);
  });
  it.each(['', 'x'.repeat(4097), 'bad\0password', 'bad\r\nAUTH', '\ud800'])('rejects unsafe password without exposing its value', value => {
    expect(emailSaveSchema.safeParse({ ...input(), secrets: { smtpPassword: value } }).success).toBe(false);
  });
  it('matches SMTP UTF8 and POP3 ASCII credential wire limits before saving', () => {
    for (const smtpPassword of ['x'.repeat(1025), '中'.repeat(342)])
      expect(emailSaveSchema.safeParse({ ...input(), secrets: { smtpPassword } }).success).toBe(false);
    expect(emailSaveSchema.safeParse({ ...input(), secrets: { smtpPassword: '中'.repeat(341) } }).success).toBe(true);
    expect(emailSaveSchema.safeParse({ ...input(), secrets: { smtpPassword: 'x'.repeat(1024) } }).success).toBe(true);
    for (const pop3Password of ['密码', 'x'.repeat(1025)])
      expect(emailSaveSchema.safeParse({ ...input(), secrets: { pop3Password } }).success).toBe(false);
    expect(emailSaveSchema.safeParse({ ...input(), secrets: { pop3Password: 'spaces are printable ASCII' } }).success).toBe(true);
    for (const username of ['user name', '邮箱']) {
      const config = defaultEmailConfig(); config.pop3.username = username;
      expect(emailConfigSchema.safeParse(config).success).toBe(false);
    }
    const config = defaultEmailConfig(); config.smtp.username = '用户';
    expect(emailConfigSchema.safeParse(config).success).toBe(true);
  });
  it('rejects unknown keys, missing fields, uncanonical keys and required incomplete sections', () => {
    expect(emailConfigSchema.safeParse({ ...defaultEmailConfig(), password: 'x' }).success).toBe(false);
    expect(emailConfigSchema.safeParse({ ...defaultEmailConfig(), smtp: {} }).success).toBe(false);
    expect(emailConfigSchema.safeParse({ ...defaultEmailConfig(), enabled: true, smsForwardEnabled: true }).success).toBe(false);
    expect(emailConfigSchema.safeParse({ ...defaultEmailConfig(), enabled: true, smsCommandsEnabled: true }).success).toBe(false);
    for (const key of ['A'.repeat(42), 'A'.repeat(42) + 'B', 'A'.repeat(43) + '='])
      expect(emailSaveSchema.safeParse({ ...input(), secrets: { commandKey: key } }).success).toBe(false);
  });
});

describe('EmailConfigStore current state and write-only secrets', () => {
  it('initializes missing/default configuration without networking and never exposes secrets', async () => {
    const f = fixture({ missing: true });
    expect(f.store.capture()).toBeNull();
    await f.store.init();
    const view = await f.store.read(), capture = f.store.capture()!;
    expect(view.config).toEqual(defaultEmailConfig());
    expect(view.health.smtp.state).toBe('disabled');
    expect(view.health.delivery).toBe('unobserved');
    expect(view.secrets).toEqual({ smtpPasswordSet: false, pop3PasswordSet: false, commandKeySet: false });
    expect(Object.isFrozen(capture.config.smtp.recipients)).toBe(true);
    expect(() => { capture.config.smtp.host = 'changed'; }).toThrow();
    expect(f.connect).not.toHaveBeenCalled();
  });
  it('saves CAS, preserves omitted secrets, clears explicit nulls, resets baseline and retires scopes', async () => {
    const f = fixture(); await f.store.init();
    const old = f.store.capture()!;
    const saved = f.store.save({ ...input(commands()), secrets: { pop3Password: 'synthetic-password' } }, authority);
    expect(old.isCurrent()).toBe(false); expect(old.signal.aborted).toBe(true); expect(f.store.capture()).toBeNull();
    const view = await saved;
    expect(view.revision).toBe(1); expect(view.scope.epoch).not.toBe(initialEpoch); expect(view.scope.keyId).not.toBe(initialKeyId);
    expect(view.scope.installationId).toBe(installationId);
    expect(view.secrets).toEqual({ smtpPasswordSet: false, pop3PasswordSet: true, commandKeySet: true });
    expect(Buffer.from(f.persisted().secrets.commandKey!, 'base64url').length).toBe(32);
    expect(JSON.stringify(view)).not.toContain('synthetic-password');
    expect(JSON.stringify(view)).not.toContain(f.persisted().secrets.commandKey!);
    expect(f.mailbox()).toMatchObject({ initialized: false, seen_uidls: [], activated_at: null, blocked_reason: null, observed_at: null, epoch: view.scope.epoch });
    const key = f.persisted().secrets.commandKey;
    await f.store.save(input(commands(), 1), authority);
    expect(f.persisted().secrets.commandKey).toBe(key);
    expect(f.persisted().secrets.pop3Password).toBe('synthetic-password');
    await f.store.save({ ...input(defaultEmailConfig(), 2), secrets: { pop3Password: null, commandKey: null } }, authority);
    expect((await f.store.read()).secrets).toEqual({ smtpPasswordSet: false, pop3PasswordSet: false, commandKeySet: false });
    expect(old.isCurrent()).toBe(false);
  });
  it('does not require SMTP for commands or POP3 for forwarding but requires active passwords', async () => {
    const f = fixture(); await f.store.init();
    await expect(f.store.save(input(forwarding()), authority)).rejects.toBeInstanceOf(EmailConfigInvalid);
    expect(f.persisted().revision).toBe('0');
    await f.store.save({ ...input(forwarding()), secrets: { smtpPassword: 'fixture-only' } }, authority);
    expect((await f.store.read()).health.smtp).toEqual({ state: 'unknown', reason: 'NOT_OBSERVED', observedAt: null });
    expect((await f.store.read()).health.pop3.state).toBe('disabled');
    await expect(f.store.save({ ...input(commands(), 1), secrets: { pop3Password: 'fixture-only', commandKey: null } }, authority))
      .rejects.toBeInstanceOf(EmailConfigInvalid);
  });
  it('rejects stale CAS and safely recaptures only a fresh generation after rollback', async () => {
    const f = fixture(); await f.store.init(); const old = f.store.capture()!;
    await expect(f.store.save(input(defaultEmailConfig(), 12), authority)).rejects.toBeInstanceOf(EmailConfigConflict);
    expect(old.isCurrent()).toBe(false); expect(old.signal.aborted).toBe(true);
    expect(f.store.capture()!.isCurrent()).toBe(true);
    expect(f.persisted().revision).toBe('0');
    expect(f.clientQuery.mock.calls.filter(([sql]) => sql.startsWith('UPDATE email_configuration SET revision'))).toHaveLength(0);
  });
  it.each(['missing-session', 'expired-after-writes'])('rechecks the exact session under SHARE with fresh precommit time: %s', async mode => {
    const f = fixture(); await f.store.init();
    if (mode === 'missing-session') f.session(false);
    else f.hook(async sql => { if (sql.startsWith('INSERT INTO email_mailbox_state')) f.live(false); });
    await expect(f.store.save(input(), authority)).rejects.toBeInstanceOf(EmailConfigUnauthorized);
    expect(f.persisted().revision).toBe('0');
    expect(f.clientQuery.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false);
    const lock = f.clientQuery.mock.calls.find(([sql]) => sql.includes('FROM admin_session') && sql.includes('FOR SHARE'));
    expect(lock?.[1]).toEqual([authority.tokenHash, authority.actor]);
    if (mode === 'expired-after-writes') expect(f.clientQuery.mock.calls.at(-2)?.[0]).toContain('clock_timestamp()');
  });
  it.each(['commit', 'release', 'rollback'])('permanently fences after uncertain %s and never blindly retries', async phase => {
    const f = fixture(); await f.store.init(); const old = f.store.capture()!;
    if (phase === 'commit') f.commit('unknown');
    if (phase === 'release') f.releaseFailure();
    if (phase === 'rollback') { f.live(false); f.rollbackFailure(); }
    await expect(f.store.save(input(), authority)).rejects.toBeInstanceOf(EmailConfigUnknown);
    expect(old.isCurrent()).toBe(false); expect(f.store.capture()).toBeNull();
    const before = f.poolQuery.mock.calls.length;
    await expect(f.store.read()).rejects.toBeInstanceOf(EmailConfigUnknown);
    await expect(f.store.init()).rejects.toBeInstanceOf(EmailConfigUnknown);
    await expect(f.store.save(input(), authority)).rejects.toBeInstanceOf(EmailConfigUnknown);
    expect(f.poolQuery.mock.calls).toHaveLength(before);
    expect(f.clientQuery.mock.calls.filter(([sql]) => sql === 'COMMIT').length).toBeLessThanOrEqual(1);
  });
  it('rejects a competing save before acquiring another client', async () => {
    const f = fixture(); await f.store.init(); const gate = deferred(), entered = deferred();
    f.hook(async sql => { if (sql.includes('FROM admin_session') && sql.includes('FOR SHARE')) { entered.resolve(); await gate.promise; } });
    const first = f.store.save(input(), authority); await entered.promise;
    await expect(f.store.save(input(), authority)).rejects.toBeInstanceOf(EmailConfigConflict);
    expect(f.connect).toHaveBeenCalledOnce(); gate.resolve(); await first;
  });
  it('drops reads and observations across a configuration change and derives baseline from actual mailbox state', async () => {
    const f = fixture({ config: commands(), secrets: { ...secrets(), pop3Password: 'fixture', commandKey: Buffer.alloc(32, 8).toString('base64url') } });
    await f.store.init();
    const capture = f.store.capture()!;
    await f.store.observe(capture, 'pop3', { state: 'ready', reason: 'READY', observedAt: 1001 });
    expect((await f.store.read()).health.mailbox.state).toBe('ready');
    f.mailbox().initialized = false;
    await f.store.observeMailbox(capture, { state: 'ready', reason: 'READY', observedAt: 1001 });
    expect((await f.store.read()).health.mailbox.state).toBe('uninitialized');
    const gate = deferred(), entered = deferred();
    f.hook(async sql => { if (sql.startsWith('SELECT c.revision')) { entered.resolve(); await gate.promise; } });
    const reading = f.store.read(); const rejectedRead = expect(reading).rejects.toBeInstanceOf(EmailConfigConflict);
    await entered.promise;
    const saving = f.store.save(input(defaultEmailConfig()), authority);
    expect(capture.signal.aborted).toBe(true);
    const rejectedObservation = expect(f.store.observe(capture, 'pop3', { state: 'ready', reason: 'READY', observedAt: 1002 }))
      .rejects.toBeInstanceOf(EmailConfigConflict);
    gate.resolve(); await rejectedRead; await saving; await rejectedObservation;
  });
  it('fails closed when authoritative DB scope changes behind the store or ownership is lost', async () => {
    const f = fixture(); await f.store.init(); const old = f.store.capture()!;
    f.persisted().epoch = 'd476acbe-2ef2-4a84-996c-afb5820b0a44';
    await expect(f.store.read()).rejects.toBeInstanceOf(EmailConfigConflict);
    expect(old.isCurrent()).toBe(false); expect(f.store.capture()).toBeNull();
    const owner = fixture(); await owner.store.init(); const prior = owner.store.capture()!; owner.ownership(false);
    expect(prior.isCurrent()).toBe(false); expect(prior.signal.aborted).toBe(true); expect(owner.store.capture()).toBeNull();
  });
  it('fences a missing DB row and masks corrupt stored health rather than exposing it', async () => {
    for (const corrupt of ['missing', 'health', 'secret'] as const) {
      const f = fixture(); await f.store.init();
      if (corrupt === 'missing') f.replace(null);
      if (corrupt === 'health') (f.persisted().health as unknown as Record<string, unknown>).rawError = 'private';
      if (corrupt === 'secret') f.persisted().secrets.smtpPassword = 'bad\0private';
      await expect(f.store.read()).rejects.toEqual(new EmailConfigUnknown());
      expect(f.store.capture()).toBeNull();
    }
  });
  it('stop fences synchronously and drain waits for pending SQL before pool teardown', async () => {
    const f = fixture(); await f.store.init(); const capture = f.store.capture()!;
    const gate = deferred(), entered = deferred();
    f.hook(async sql => { if (sql.startsWith('UPDATE email_configuration SET health')) { entered.resolve(); await gate.promise; } });
    const observing = f.store.observe(capture, 'smtp', { state: 'ready', reason: 'READY', observedAt: 1002 });
    const rejected = expect(observing).rejects.toBeInstanceOf(EmailConfigConflict);
    await entered.promise;
    let drained = false; const drain = f.store.drain().then(() => { drained = true; });
    expect(capture.signal.aborted).toBe(true); expect(f.store.capture()).toBeNull(); expect(drained).toBe(false);
    gate.resolve(); await rejected; await drain; expect(drained).toBe(true);
  });
});
