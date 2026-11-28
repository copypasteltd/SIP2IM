import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { enqueueTelegramAlertNotifications } from '../src/channels/telegram-notification-alert.js';

const accountId = '1111';
const pair = { id: 'pair_fixture', userId: '2222' };
const categories = [
  'call_failed', 'channel_down', 'device_offline', 'protocol_mismatch', 'shizuku_autostart_failed',
  'shizuku_stopped', 'sim_not_ready', 'sms_permission_missing',
];

function fixture() {
  const query = vi.fn(async (_sql: string, _parameters: unknown[]) => ({ rowCount: 0, rows: [] }));
  const client = { query } as unknown as pg.PoolClient;
  return { query, enqueue: (admit?: () => void) => enqueueTelegramAlertNotifications(client, accountId, pair, admit) };
}

async function queryContract() {
  const f = fixture();
  await f.enqueue();
  expect(f.query).toHaveBeenCalledOnce();
  const [sql, args] = f.query.mock.calls[0]!;
  return { sql: sql.replace(/\s+/g, ' '), args };
}

describe('Telegram alert enqueue (synthetic SQL contract)', () => {
  it('requires the current scoped pairing and post-pairing open episode and queues at most 16 at once', async () => {
    const { sql, args } = await queryContract();
    expect(sql).toContain("p.platform='telegram' AND p.account_id=$1 AND p.id=$2 AND p.platform_user_id=$3 AND p.revoked_at IS NULL");
    expect(sql).toContain('JOIN alert a ON a.first_at>p.paired_at');
    expect(sql).toContain("a.state='open' AND a.resolved_at IS NULL AND a.first_at<=statement_timestamp()");
    expect(sql).toContain('LIMIT $5 FOR SHARE OF a SKIP LOCKED');
    expect(sql).toContain('INSERT INTO telegram_notification (kind,account_id,paired_user_id,sms_message_id,alert_id,ordinal,policy_epoch,text)');
    expect(sql).toContain("SELECT 'alert',$1,$2,NULL,eligible.id,eligible.ordinal,NULL,eligible.text FROM eligible");
    expect(sql).toContain('ON CONFLICT (alert_id,ordinal) DO NOTHING');
    expect(args).toEqual([accountId, pair.id, pair.userId, expect.any(String), 16]);
  });

  it('requires a valid persisted interval for both first sends and reminders, without app-clock calculations', async () => {
    const { sql } = await queryContract();
    expect(sql).toContain("CASE WHEN jsonb_typeof(value)='number' THEN value::numeric END AS seconds FROM setting WHERE key='alert_push_interval_sec'");
    expect(sql).toContain('WHERE seconds BETWEEN 60 AND 86400 AND seconds=trunc(seconds)');
    expect(sql).toContain('CROSS JOIN cadence');
    expect(sql).toContain('statement_timestamp() - make_interval(secs => seconds::double precision) AS cutoff');
    expect(sql).toContain("previous.state='accepted' AND isfinite(previous.settled_at) AND previous.settled_at<=cadence.cutoff");
  });

  it('consults the latest alert entry even across pairings and does not skip a failed, unknown, suppressed or unconfirmed entry', async () => {
    const { sql } = await queryContract();
    expect(sql).toContain('FROM telegram_notification n WHERE n.alert_id=a.id ORDER BY n.ordinal DESC LIMIT 1');
    expect(sql).toContain('COALESCE(previous.ordinal + 1, 1) AS ordinal');
    expect(sql).toContain("previous.id IS NULL OR ( previous.kind='alert' AND previous.account_id=$1 AND previous.paired_user_id=$2");
    expect(sql).toContain('previous.ordinal BETWEEN 1 AND 2147483646');
    expect(sql).toContain("AND previous.state='accepted'");
  });

  it('uses only the three allowlisted category dictionaries and the original alr_ identifier', async () => {
    const { sql, args } = await queryContract();
    const templates = JSON.parse(String(args[3])) as Record<string, Record<string, string>>;
    expect(Object.keys(templates).sort()).toEqual(['en', 'zh-CN', 'zh-HK']);
    expect(templates).toMatchObject({ en: { device_offline: 'Device offline.' }, 'zh-CN': { device_offline: '设备离线。' }, 'zh-HK': { device_offline: '裝置離線。' } });
    for (const labels of Object.values(templates)) {
      expect(Object.keys(labels).sort()).toEqual(categories);
      for (const label of Object.values(labels)) expect(label.length + 33).toBeLessThanOrEqual(512);
    }
    expect(sql).toContain(`WHEN '"en"'::jsonb THEN 'en' WHEN '"zh-HK"'::jsonb THEN 'zh-HK' ELSE 'zh-CN' END`);
    expect(sql).toContain("(templates.messages ->> a.type) || ' [' || a.id || ']' AS text");
    expect(sql).toContain(`a.id COLLATE "C" ~ '^alr_[0-9A-HJKMNP-TV-Z]{26}$' AND templates.messages ? a.type`);
    expect(sql).not.toMatch(/\b(?:detail|subject_id|subject_type|body|raw_text|from_number|to_number|sms_message)\b/);
    expect(sql).not.toContain('p.platform_user_id ||');
    expect(sql).not.toContain('p.account_id ||');
  });

  it('calls admission around the query and propagates refusal without owning transaction control', async () => {
    const refused = new Error('fixture authority lost');
    const before = fixture();
    await expect(before.enqueue(() => { throw refused; })).rejects.toBe(refused);
    expect(before.query).not.toHaveBeenCalled();

    const after = fixture();
    const steps: string[] = [];
    after.query.mockImplementationOnce(async () => { steps.push('query'); return { rowCount: 0, rows: [] }; });
    await expect(after.enqueue(() => {
      if (steps.includes('query')) { steps.push('after'); throw refused; }
      steps.push('before');
    })).rejects.toBe(refused);
    expect(steps).toEqual(['before', 'query', 'after']);
    expect(after.query).toHaveBeenCalledOnce();
  });

  it('propagates database errors without replay or a post-query admission', async () => {
    const f = fixture();
    const admit = vi.fn();
    const error = new Error('fixture database failure');
    f.query.mockRejectedValueOnce(error);
    await expect(f.enqueue(admit)).rejects.toBe(error);
    expect(admit).toHaveBeenCalledOnce();
    expect(f.query).toHaveBeenCalledOnce();
  });
});
