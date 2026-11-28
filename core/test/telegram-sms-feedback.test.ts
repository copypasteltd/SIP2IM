import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { AdapterAck } from '../src/channels/adapter-manager.js';
import { TelegramSmsFeedback, TelegramSmsFeedbackAdmissionRejected } from '../src/channels/telegram-sms-feedback.js';
import { TransactionCommitUnknown } from '../src/db/pool.js';

const accountId = '12345';
const userId = '67890';
const pairedId = 'pair_fixture';
const replyId = '1';
const ok: AdapterAck = { refId: 'ipc_fixture', ok: true, error: null };
const noop = () => {};

type Row = Record<string, unknown>;
type Step = readonly [prefix: string, rows: Row[]];
const channel: Step = ['SELECT 1 FROM channel', [{}]];
const pair: Step = ['SELECT id,platform_user_id', [{ id: pairedId, userId }]];
const authorized: Step = ['SELECT 1 FROM telegram_sms_reply', [{}]];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(steps: Step[], failCommit = false) {
  const order: string[] = [];
  const released = deferred<void>();
  let held = false;
  const query = vi.fn(async (sql: string, _parameters?: unknown[]) => {
    expect(held).toBe(true);
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) {
      order.push(sql);
      if (sql === 'COMMIT' && failCommit) throw new Error('commit response lost');
      return { command: sql, rowCount: 0, rows: [] };
    }
    if (sql.startsWith('SET ')) return { rowCount: 0, rows: [] };
    const step = steps.shift();
    if (!step || !sql.startsWith(step[0])) throw new Error('Unexpected fixture query: ' + sql);
    order.push(step[0]);
    return { rowCount: step[1].length, rows: step[1] };
  });
  const release = vi.fn((_discard?: boolean) => {
    held = false;
    order.push('release');
    released.resolve(undefined);
  });
  const connect = vi.fn(async () => {
    if (held) throw new Error('fixture has only one pool slot');
    held = true;
    return { query, release };
  });
  return { feedback: new TelegramSmsFeedback({ connect } as unknown as pg.Pool), query, order, release, released, held: () => held };
}

describe('Telegram SMS feedback (synthetic database and IPC)', () => {
  it('captures at most a bounded set of original SMS outcomes, idempotently and without reading SMS bodies or numbers', async () => {
    const f = fixture([channel, pair, ['SELECT value FROM setting', [{ value: 'en' }]], ['INSERT INTO telegram_sms_reply', []]]);
    await f.feedback.capture(accountId, noop);
    const [sql, args] = f.query.mock.calls.find(([query]) => query.startsWith('INSERT INTO telegram_sms_reply'))!;
    expect(sql).toContain("t.id=r.sms_task_id AND t.origin='command' AND t.origin_ref=r.id");
    expect(sql).toContain("r.telegram_account_id=$1 AND r.paired_user_id=$2");
    expect(sql).toContain("t.state IN ('sent','delivered','failed','unknown')");
    expect(sql).toContain('ON CONFLICT (request_id,stage) DO NOTHING');
    expect(sql).not.toMatch(/\b(?:body|raw_text|to_number|from_number)\b/);
    expect(args).toEqual([accountId, pairedId, expect.any(String), 32]);
    expect(JSON.parse(String(args?.[2]))).toEqual({
      sent: 'SMS sent; delivery is not confirmed.', delivered: 'SMS delivery was reported.',
      failed: 'The SMS task failed.', unknown: 'SMS outcome unknown; it will not be retried automatically.',
    });
  });

  it('commits the exact pending to sending claim before returning it; uncertain commit returns no claim', async () => {
    const claim: Step = ['UPDATE telegram_sms_reply reply', [{ id: replyId, text: 'SMS task queued.' }]];
    const f = fixture([channel, pair, claim]);
    await expect(f.feedback.nextReply(accountId, noop)).resolves.toEqual({ id: replyId, text: 'SMS task queued.', userId });
    expect(f.order.slice(-2)).toEqual(['COMMIT', 'release']);
    const [sql, params] = f.query.mock.calls.find(([query]) => query.startsWith(claim[0]))!;
    expect(sql).toContain("SET state='sending',claimed_at=clock_timestamp()");
    expect(sql).toContain("WHERE reply.state='pending'");
    expect(sql).toContain('r.telegram_account_id=$1 AND r.paired_user_id=$2');
    expect(params).toEqual([accountId, pairedId]);

    const lost = fixture([channel, pair, claim], true);
    await expect(lost.feedback.nextReply(accountId, noop)).rejects.toBeInstanceOf(TransactionCommitUnknown);
    expect(lost.release).toHaveBeenCalledWith(true);
  });

  it('writes while holding original channel and pair authority, then releases before awaiting ACK', async () => {
    const f = fixture([channel, pair, authorized]);
    const ack = deferred<AdapterAck>();
    const send = vi.fn(() => {
      expect(f.held()).toBe(true);
      f.order.push('send');
      return ack.promise;
    });
    const result = f.feedback.sendReply(accountId, replyId, () => { f.order.push('admit'); }, send);
    await f.released.promise;
    expect(f.held()).toBe(false);
    expect(f.order).toEqual(['admit', 'BEGIN', channel[0], pair[0], authorized[0], 'admit', 'send', 'admit', 'COMMIT', 'release']);
    expect(send).toHaveBeenCalledOnce();
    ack.resolve(ok);
    await expect(result).resolves.toEqual(ok);
    expect(f.query.mock.calls.find(([sql]) => sql.startsWith(channel[0]))).toEqual([expect.stringContaining("self_id=$1 FOR UPDATE"), [accountId]]);
    expect(f.query.mock.calls.find(([sql]) => sql.startsWith(pair[0]))).toEqual([expect.stringContaining('revoked_at IS NULL FOR SHARE'), [accountId]]);
    expect(f.query.mock.calls.find(([sql]) => sql.startsWith(authorized[0]))).toEqual([
      expect.stringContaining("reply.id=$3::bigint AND reply.state='sending'"), [accountId, pairedId, replyId],
    ]);
  });

  it('does not hand off a claim from a different or revoked pairing', async () => {
    const send = vi.fn(async () => ok);
    const revoked = fixture([channel, [pair[0], []]]);
    await expect(revoked.feedback.sendReply(accountId, replyId, noop, send)).rejects.toBeInstanceOf(TelegramSmsFeedbackAdmissionRejected);
    const replaced = fixture([channel, [pair[0], [{ id: 'other_pair', userId }]], [authorized[0], []]]);
    await expect(replaced.feedback.sendReply(accountId, replyId, noop, send)).rejects.toBeInstanceOf(TelegramSmsFeedbackAdmissionRejected);
    expect(replaced.query.mock.calls.find(([sql]) => sql.startsWith(authorized[0]))?.[1]).toEqual([accountId, 'other_pair', replyId]);
    expect(send).not.toHaveBeenCalled();
  });

  it('distinguishes a final local refusal from a failure after handoff', async () => {
    const send = vi.fn(async () => ok);
    const before = fixture([channel, pair, authorized]);
    let fences = 0;
    await expect(before.feedback.sendReply(accountId, replyId, () => {
      if (++fences === 2) throw new Error('attachment gone');
    }, send)).rejects.toBeInstanceOf(TelegramSmsFeedbackAdmissionRejected);
    expect(send).not.toHaveBeenCalled();

    const after = fixture([channel, pair, authorized]);
    fences = 0;
    await expect(after.feedback.sendReply(accountId, replyId, () => {
      if (++fences === 3) throw new Error('attachment gone');
    }, send)).rejects.toThrow('authority changed after handoff');
    expect(send).toHaveBeenCalledOnce();
    expect(after.order.slice(-2)).toEqual(['ROLLBACK', 'release']);
  });

  it('recovers only interrupted sends as unknown and settles only an original sending row', async () => {
    const update: Step = ['UPDATE telegram_sms_reply SET state=', []];
    const f = fixture([update, update]);
    await f.feedback.recoverInterrupted(noop);
    await f.feedback.settleReply(replyId, 'unknown', noop);
    const changes = f.query.mock.calls.filter(([sql]) => sql.startsWith(update[0]));
    expect(changes).toEqual([
      [expect.stringContaining("SET state='unknown',settled_at=clock_timestamp() WHERE state='sending'")],
      [expect.stringContaining("WHERE id=$1::bigint AND state='sending'"), [replyId, 'unknown']],
    ]);
  });
});
