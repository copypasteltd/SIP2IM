import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { TelegramPairingAccountUnavailable, TelegramPairingSessionChanged, TelegramPairingStore } from '../src/channels/telegram-pairing-store.js';

const accountId = '12345';
const senderId = '67890';
const code = '10203040';
const input = {
  identity: { version: 1, accountId, peer: { type: 'user', id: senderId }, namespace: 'server', messageId: '88' },
  platformMessageId: '88', senderId, senderName: null, chatType: 'private', forwarded: false, isContact: null, text: `绑定 ${code}`, ts: 1000,
};
const noop = () => {};
type Row = Record<string, unknown>;
const rows = (...values: Row[]) => ({ rowCount: values.length, rows: values });
type Stub = readonly [prefix: string, result: ReturnType<typeof rows>];
function fixture(stubs: Stub[] = []) {
  const timeline: string[] = [];
  const release = vi.fn();
  const query = vi.fn(async (sql: string, _parameters?: unknown[]) => {
    timeline.push(sql);
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { ...rows(), command: sql };
    if (sql.startsWith('SET ')) return rows();
    const next = stubs.shift();
    if (!next || !sql.startsWith(next[0])) throw new Error(`Unexpected fixture query: ${sql}`);
    return next[1];
  });
  const connect = vi.fn(async () => ({ query, release }));
  return { timeline, query, connect, store: new TelegramPairingStore({ connect } as unknown as pg.Pool) };
}
const account: Stub = ['SELECT 1 FROM channel', rows({})];
const legacyMiss: Stub = ['SELECT 1 FROM platform_inbox WHERE', rows()];
const inboundInserted: Stub = ['INSERT INTO platform_inbox_v1', rows({})];
const noLock: Stub = ['SELECT 1 FROM platform_inbox_v1', rows()];
const decision: Stub = ['UPDATE platform_inbox_v1', rows({})];
const outbox: Stub = ['INSERT INTO telegram_pairing_reply', rows({})];
const english: Stub = ['SELECT value FROM setting', rows({ value: 'en' })];

describe('Telegram text pairing store (synthetic database)', () => {
  it('requires complete pinned private identity and rejects ordinary text before DB access', async () => {
    const f = fixture();
    for (const changed of [{ identity: undefined }, { identity: { ...input.identity, accountId: '124' } },
      { identity: { ...input.identity, peer: { type: 'user', id: '99' } } }, { identity: { ...input.identity, namespace: 'local' } },
      { platformMessageId: '89' }, { senderId: '0' }, { forwarded: true }, { chatType: 'group' }, { text: 'SMS +15551234567 hello' }]) {
      await expect(f.store.accept(accountId, { ...input, ...changed }, noop)).resolves.toBe(false);
    }
    expect(f.connect).not.toHaveBeenCalled();
  });

  it('issues only under a logged-in channel and optional exact live admin session; fences COMMIT', async () => {
    const locked: Stub = ['SELECT 1 FROM admin_session', rows({})];
    const invalidated: Stub = ['UPDATE pairing_code', rows()];
    const inserted: Stub = ['INSERT INTO pairing_code', rows({ expiresAt: 300100 })];
    const audit: Stub = ['INSERT INTO audit_log', rows({})];
  const f = fixture([account, locked, invalidated, inserted, audit, locked]);
    const tokenHash = Buffer.alloc(32);
    const issued = await f.store.issue(accountId, () => { f.timeline.push('admit'); }, { actor: 'admin', tokenHash });
    expect(issued).toEqual({ code: expect.stringMatching(/^[0-9]{8}$/), expiresAt: 300100 });
    expect(f.timeline.slice(-2)).toEqual(['admit', 'COMMIT']);
    expect(f.query.mock.calls.find(([sql]) => sql.includes('FROM channel'))).toEqual([expect.stringContaining("state='logged_in' AND self_id=$1 FOR UPDATE"), [accountId]]);
    expect(f.query.mock.calls.filter(([sql]) => sql.includes('admin_session'))).toEqual([
      [expect.stringContaining('FOR SHARE'), [tokenHash, 'admin']],
      [expect.stringContaining('expires_at>clock_timestamp()'), [tokenHash, 'admin']],
    ]);
    expect(f.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO pairing_code'))?.[1]).toEqual([expect.any(String), accountId, expect.any(Buffer)]);
    expect(f.query.mock.calls.find(([sql])=>sql.startsWith('INSERT INTO audit_log'))?.[1]).toEqual([expect.stringMatching(/^aud_/),'admin']);
  const expired = fixture([account, locked, invalidated, inserted, audit, ['SELECT 1 FROM admin_session', rows()]]);
    await expect(expired.store.issue(accountId, noop, { actor: 'admin', tokenHash })).rejects.toBeInstanceOf(TelegramPairingSessionChanged);
    expect(expired.timeline.at(-1)).toBe('ROLLBACK');
    const unavailable = fixture([['SELECT 1 FROM channel', rows()]]);
    await expect(unavailable.store.issue(accountId, noop)).rejects.toBeInstanceOf(TelegramPairingAccountUnavailable);
  });

  it.each([null, '124', accountId])('notifies only a replaced user bound to the same account: %s', async (priorAccount) => {
    const f = fixture([account, legacyMiss, inboundInserted, noLock, ['UPDATE pairing_code', rows({})],
      ['UPDATE paired_user', rows({ account_id: priorAccount, platform_user_id: '999' })], ['INSERT INTO paired_user', rows({})],
      decision, english, ...(priorAccount === accountId ? [outbox, outbox] : [outbox])]);
    expect(await f.store.accept(accountId, input, () => { f.timeline.push('admit'); })).toBe(true);
    expect(f.timeline.slice(-2)).toEqual(['admit', 'COMMIT']);
    const parameters = f.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO telegram_pairing_reply')).map(([, args]) => args);
    expect(parameters).toEqual([...(priorAccount === accountId ? [[accountId, '999', 'Your Telegram pairing has been replaced.']] : []),
      [accountId, senderId, 'Telegram pairing successful.']]);
    const receipt = f.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO platform_inbox_v1'));
    expect(receipt?.[0]).toContain('ON CONFLICT (platform,account_id,peer_type,peer_id,namespace,message_id)');
    expect(receipt?.[1]).toEqual([accountId, senderId, '88', expect.stringMatching(/^[a-f0-9]{64}$/)]);
    expect(JSON.stringify(parameters)).not.toContain(code);
  });

  it('does not reprocess an exact receipt, a scoped conflict, or ambiguous legacy history', async () => {
    for (const replay of [true, false]) {
      const f = fixture([account, legacyMiss, ['INSERT INTO platform_inbox_v1', rows()], ['SELECT 1 FROM platform_inbox_v1', replay ? rows({}) : rows()]]);
      expect(await f.store.accept(accountId, input, noop)).toBe(replay);
      expect(f.timeline.some(sql => sql.includes('UPDATE pairing_code') || sql.includes('INSERT INTO telegram_pairing_reply'))).toBe(false);
    }
    const legacy = fixture([account, ['SELECT 1 FROM platform_inbox WHERE', rows({})]]);
    expect(await legacy.store.accept(accountId, input, noop)).toBe(false);
    expect(legacy.timeline.some(sql => sql.includes('INSERT INTO platform_inbox_v1'))).toBe(false);
  });

  it('records the fifth failure as a durable lock and rolls back everything on a refused commit fence', async () => {
    const f = fixture([account, legacyMiss, inboundInserted, noLock, ['UPDATE pairing_code', rows()],
      ['SELECT 1 FROM platform_inbox_v1', rows({}, {}, {}, {})], decision, english, outbox]);
    const stale = new Error('stale owner');
    await expect(f.store.accept(accountId, input, () => { throw stale; })).rejects.toBe(stale);
    expect(f.timeline.at(-1)).toBe('ROLLBACK');
    expect(f.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE platform_inbox_v1'))?.[1]).toEqual([accountId, senderId, '88', 'lock_started']);
    const locked = fixture([account, legacyMiss, inboundInserted, ['SELECT 1 FROM platform_inbox_v1', rows({})], decision, english, outbox]);
    expect(await locked.store.accept(accountId, { ...input, text: code }, noop)).toBe(true);
    expect(locked.timeline.some(sql => sql.startsWith('UPDATE pairing_code'))).toBe(false);
  });

  it('claims a FIFO pending row and never returns interrupted or terminal sends to pending', async () => {
    const reply = { id: '2', userId: senderId, text: 'Telegram pairing successful.' };
    const f = fixture([account, ['UPDATE telegram_pairing_reply', rows(reply)], ['UPDATE telegram_pairing_reply', rows({})], ['UPDATE telegram_pairing_reply', rows({})]]);
    const admit = () => { f.timeline.push('admit'); };
    expect(await f.store.nextReply(accountId, admit)).toEqual(reply);
    await f.store.settleReply(reply.id, 'unknown', admit);
    await f.store.recoverInterrupted(admit);
    const [claim, settle, recover] = f.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE telegram_pairing_reply'));
    expect(claim?.[0]).toContain("WHERE account_id=$1 AND state='pending' ORDER BY id LIMIT 1");
    expect(claim?.[0]).toContain("SET state='sending'");
    expect(settle?.[0]).toContain("WHERE id=$1::bigint AND state='sending'");
    expect(settle?.[1]).toEqual([reply.id, 'unknown']);
    expect(recover?.[0]).toContain("SET state='unknown'");
    expect(recover?.[0]).toContain("WHERE state='sending'");
    expect(f.timeline.filter((sql, i) => sql === 'admit' && f.timeline[i + 1] === 'COMMIT')).toHaveLength(3);
  });
});
