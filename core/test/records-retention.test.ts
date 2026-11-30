import { expect, it, vi } from 'vitest';
import { retentionStatements, sweepRetention } from '../src/records/retention.js';

it('deletes only non-current rows and never touches the five record kinds', async () => {
  const query = vi.fn(async (_sql: string) => ({ rows: [], rowCount: 0 }));
  await sweepRetention({ query } as never);
  const sql = query.mock.calls.map(([statement]) => String(statement));
  expect(sql).toEqual([...retentionStatements]);
  expect(sql.every(statement => statement.trimStart().startsWith('DELETE FROM'))).toBe(true);
  for (const kept of ['call_session', 'call_leg', 'sms_message', 'sms_task', 'sms_dispatch_attempt']) {
    expect(sql.some(statement => new RegExp('DELETE FROM ' + kept + '\\b').test(statement))).toBe(false);
  }
  expect(sql[0]).toContain("a.type='call_failed' AND a.state='acked'");
  expect(sql[1]).toContain("kind='sms'");
  expect(sql.find(statement => statement.includes('FROM call_event'))).toContain("s.state <> 'unknown'");
  expect(sql.find(statement => statement.includes('FROM device_event'))).toContain("interval '3 hours'");
});

it('stops when writer admission is lost', async () => {
  const query = vi.fn(async (_sql: string) => ({ rows: [], rowCount: 0 }));
  let calls = 0;
  await expect(sweepRetention({ query } as never, () => { if (++calls > 1) throw new Error('stopped'); })).rejects.toThrow('stopped');
  expect(query).toHaveBeenCalledTimes(1);
});
