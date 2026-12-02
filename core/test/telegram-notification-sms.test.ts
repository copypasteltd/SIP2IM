import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { enqueueTelegramSmsForward, formatTelegramSmsForward } from '../src/channels/telegram-notification-sms.js';
import { makeDeviceEventProducer } from '../src/devices/event-producer.js';
import { DeviceEvents } from '../src/devices/events.js';
import type { ParsedSmsEnvelope } from '../src/devices/sms-envelope.js';

const accountId = '12345';
const deviceId = 'dev_00000000000000000000000001';
const pduTime = Date.UTC(2026, 0, 1);
const smsEvent: ParsedSmsEnvelope = {
  v: 1, type: 'sms.received', id: 'evt_00000000000000000000000001', ts: pduTime + 40_000,
  payload: { subId: 7, slot: 0, from: 'fixture', fromKind: 'unknown', body: 'synthetic body', parts: 1,
    receivedAt: pduTime, broadcast: { source: 'android_sms_received', observedAt: pduTime + 30_000, pduFormat: '3gpp' } },
};

type Fixture = {
  prior?: 'duplicate' | 'conflict';
  historyError?: Error;
  noticeError?: Error;
  noticeRows?: 0 | 1;
};

function fixture(options: Fixture = {}) {
  const query = vi.fn(async (sql: string, _args: unknown[] = []) => {
    const result = (rowCount: number, rows: unknown[] = [], command?: string) => ({ rowCount, rows, command });
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)( |$)/.test(sql)) return result(0, [], sql.split(' ')[0]);
    if (sql.startsWith('SET ')) return result(0);
    if (sql.startsWith('SELECT id FROM device')) return result(1, [{ id: deviceId }]);
    if (sql.startsWith('SELECT NOT pg_is_in_recovery()')) return result(1, [{ ready: true }]);
    if (sql.startsWith('INSERT INTO device_event')) return result(options.prior ? 0 : 1);
    if (sql.includes('FROM device_event e WHERE e.id=$1')) return result(1, [{ matches: options.prior === 'duplicate' }]);
    if (sql.includes('FROM sms_message m WHERE m.event_id=$1')) return result(1, [{ matches: options.prior === 'duplicate' }]);
    if (sql.startsWith('INSERT INTO sms_message') && options.historyError) throw options.historyError;
    if (/^INSERT INTO (sms_message|sms_incoming_admin_outbox|alert)\b/.test(sql)) return result(1);
    if (sql.startsWith('UPDATE sms_message m SET telegram_forward_result')) return result(options.noticeRows??1);
    if (sql.startsWith('INSERT INTO telegram_notification')) {
      if (options.noticeError) throw options.noticeError;
      return result(options.noticeRows ?? 1);
    }
    throw new Error('Unexpected SQL in synthetic fixture: ' + sql);
  });
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  return { pool: { connect } as unknown as pg.Pool, query, connect, release };
}

const noticeSql = (sql: string) => sql.startsWith('INSERT INTO telegram_notification');

it('enqueues a reference with one parameterized, lock-free policy-and-pair snapshot', async () => {
  const query = vi.fn(async (_sql: string, _args: unknown[]) => ({ rowCount: 0 }));
  await expect(enqueueTelegramSmsForward({ query } as unknown as pg.PoolClient, accountId, 'sms_fixture'))
    .resolves.toBeUndefined(); // No eligible source/scope or the unique row already exists.
  expect(query).toHaveBeenCalledTimes(1);
  const [sql, args] = query.mock.calls[0]!;
  expect(args).toEqual([accountId, 'sms_fixture']);
  expect(sql).toContain('(kind, account_id, paired_user_id, sms_message_id, policy_epoch, text)');
  expect(sql).toContain("SELECT 'sms', p.account_id, p.id, m.id, s.telegram_forward_epoch, NULL");
  expect(sql).toContain('FROM sms_message m CROSS JOIN paired_user p CROSS JOIN setting s');
  expect(sql).toContain("m.id=$2 AND m.direction='in'");
  expect(sql).toContain("m.occurred_at BETWEEN statement_timestamp()-interval '15 minutes' AND statement_timestamp()+interval '1 minute'");
  expect(sql).toContain("p.platform='telegram' AND p.account_id=$1 AND p.revoked_at IS NULL");
  expect(sql).toContain("s.key='sms_forward' AND s.value='true'::jsonb AND s.telegram_forward_epoch IS NOT NULL");
  expect(sql).toContain('m.occurred_at > p.paired_at AND m.occurred_at > s.telegram_forward_since');
  expect(sql).toContain('ON CONFLICT (sms_message_id) DO NOTHING');
  expect(sql).not.toMatch(/\b(channel|body|sim)\b|\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b|\bFOR\s+(?:KEY\s+)?SHARE\b/i);
});

it.each([null, 2])('fails closed when an enqueue returns unexpected rowCount %s', async rowCount => {
  const query = vi.fn(async () => ({ rowCount }));
  await expect(enqueueTelegramSmsForward({ query } as unknown as pg.PoolClient, accountId, 'sms_fixture'))
    .rejects.toThrow('TELEGRAM_SMS_FORWARD_ENQUEUE_UNCONFIRMED');
});

it.each([0, 1] as const)('commits normal SMS and preserves its ACK with %s Telegram rows', async noticeRows => {
  const f = fixture({ noticeRows });
  const incomingSms = vi.fn(() => { expect(f.query.mock.calls.at(-1)?.[0]).toBe('COMMIT'); });
  const events = new DeviceEvents(f.pool, { telegramForwardAccount: accountId });
  const receive = makeDeviceEventProducer({ handle: (id, event) => events.handle(id, event), incomingSms });
  expect(await receive(deviceId, smsEvent)).toBe(true);
  const calls = f.query.mock.calls;
  const history = calls.findIndex(([sql]) => sql.startsWith('INSERT INTO sms_message'));
  const admin = calls.findIndex(([sql]) => sql.startsWith('INSERT INTO sms_incoming_admin_outbox'));
  const notice = calls.findIndex(([sql]) => noticeSql(sql));
  const commit = calls.findIndex(([sql]) => sql === 'COMMIT');
  expect(history).toBeGreaterThan(calls.findIndex(([sql]) => sql.startsWith('SELECT id FROM device')));
  expect(admin).toBeGreaterThan(history);
  expect(notice).toBeGreaterThan(admin);
  expect(commit).toBeGreaterThan(notice);
  expect(f.connect).toHaveBeenCalledTimes(1);
  expect(calls[history]?.[1]?.slice(1)).toEqual([smsEvent.id, deviceId, null, 'fixture', 'unknown',
    'synthetic body', 1, new Date(pduTime)]); // Not the event, receipt or broadcast wall clock; no SIM inference.
  expect(calls[admin]?.[1]).toEqual([smsEvent.id]);
  expect(calls[notice]?.[1]).toEqual([accountId, calls[history]?.[1]?.[0]]);
  expect(incomingSms).toHaveBeenCalledTimes(1);
});

it('leaves Telegram SQL untouched when no account is configured', async () => {
  const f = fixture();
  expect(await new DeviceEvents(f.pool).handle(deviceId, smsEvent)).toBe('inserted');
  expect(f.query.mock.calls.some(([sql]) => noticeSql(sql))).toBe(false);
});

it.each(['duplicate', 'conflict'] as const)('does not enqueue on a device-event %s', async prior => {
  const f = fixture({ prior });
  const events = new DeviceEvents(f.pool, { telegramForwardAccount: accountId });
  expect(await events.handle(deviceId, smsEvent)).toBe(prior === 'duplicate' ? 'duplicate' : 'rejected');
  expect(f.query.mock.calls.some(([sql]) => noticeSql(sql))).toBe(false);
});

it('stores unstorable text normalised instead of quarantining it, and skips a conflicting history insert', async () => {
  const normalised = fixture();
  const events = new DeviceEvents(normalised.pool, { telegramForwardAccount: accountId });
  const invalid = { ...smsEvent, payload: { ...smsEvent.payload, body: 'bad\0' } };
  expect(await events.handle(deviceId, invalid)).toBe('inserted');
  const history = normalised.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO sms_message'));
  expect(history?.[1]?.[6]).toBe('bad\uFFFD');
  expect(normalised.query.mock.calls.some(([sql]) => noticeSql(sql))).toBe(true);

  const historyError = Object.assign(new Error('history conflict fixture'), {
    code: '23505', constraint: 'sms_message_event_id_key',
  });
  const collision = fixture({ historyError });
  expect(await new DeviceEvents(collision.pool, { telegramForwardAccount: accountId }).handle(deviceId, smsEvent))
    .toBe('rejected');
  expect(collision.query.mock.calls.some(([sql]) => noticeSql(sql))).toBe(false);
});

it('rolls back an enqueue fault without a positive ACK', async () => {
  const noticeError = Object.assign(new Error('notice fault fixture'), { code: '54000', routine: '_bt_check_third_page' });
  const f = fixture({ noticeError });
  const events = new DeviceEvents(f.pool, { telegramForwardAccount: accountId });
  const incomingSms = vi.fn();
  const receive = makeDeviceEventProducer({ handle: (id, event) => events.handle(id, event), incomingSms });
  await expect(receive(deviceId, smsEvent)).rejects.toBe(noticeError);
  expect(f.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  expect(f.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false);
  expect(f.release).toHaveBeenCalledWith(true);
  expect(incomingSms).not.toHaveBeenCalled();
});

const message = { sender: 'peer', deviceName: 'Fixture device', simSlot: null, body: '  *原文*\r\n🛰️\t\n' };

it.each([
  ['en', 'SMS from peer (Fixture device / Unknown SIM):'],
  ['zh-HK', '短訊來自 peer（Fixture device / 未知 SIM）：'],
  ['zh-CN', '短信来自 peer（Fixture device / 未知 SIM）：'],
  [null, '短信来自 peer（Fixture device / 未知 SIM）：'],
] as const)('preserves every body code unit with %s locale', (locale, header) => {
  expect(formatTelegramSmsForward(message, locale)).toBe(header + '\n\n' + message.body);
  expect(formatTelegramSmsForward({ ...message, simSlot: 0 }, 'en')).toContain('SIM slot 1');
});

it('counts UTF-16 across the entire result and does not truncate or split', () => {
  const header = formatTelegramSmsForward({ ...message, body: '' }, 'en')!;
  const body = 'x'.repeat(4096 - header.length - 2) + '😀';
  const fits = formatTelegramSmsForward({ ...message, body }, 'en');
  expect(fits?.length).toBe(4096);
  expect(fits).toBe(header + body);
  expect(formatTelegramSmsForward({ ...message, body: body + 'x' }, 'en')).toBeNull();
});

it.each([['sender', '\ud800'], ['deviceName', '\udfff'], ['body', 'x\0y'], ['body', '\ud800a\udc00']] as const)(
  'rejects invalid Unicode or NUL in %s', (field, value) => {
    expect(formatTelegramSmsForward({ ...message, [field]: value }, 'en')).toBeNull();
  },
);
