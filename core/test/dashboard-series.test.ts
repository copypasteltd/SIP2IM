import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { fillSeries, registerDashboardSeries } from '../src/dashboard/series.js';

describe('dashboard series', () => {
  it('fills every bucket and assigns counts by kind', () => {
    const now = Date.UTC(2026, 11, 1, 10, 30);
    const hour = 3_600_000;
    const last = Date.UTC(2026, 11, 1, 10);
    const points = fillSeries('24h', now, [{ t: last, kind: 'in', n: 3 }, { t: last, kind: 'call', n: 1 }, { t: last - hour, kind: 'out', n: 2 }, { t: 0, kind: 'in', n: 9 }]);
    expect(points).toHaveLength(24);
    expect(points.at(-1)).toEqual({ t: last, smsIn: 3, smsOut: 0, calls: 1 });
    expect(points.at(-2)!.smsOut).toBe(2);
    expect(points[0]!.t).toBe(last - 23 * hour);
  });

  it('aligns day buckets to the requested time zone', () => {
    const now = Date.UTC(2026, 11, 1, 20, 0); // 2026-12-02 04:00 at UTC+8
    const points = fillSeries('7d', now, [], 480);
    expect(points).toHaveLength(7);
    expect(points.at(-1)!.t).toBe(Date.UTC(2026, 11, 1, 16, 0)); // midnight UTC+8
  });

  it('requires authentication and validates the range', async () => {
    const query = vi.fn(async () => ({ rows: [{ t: String(Date.UTC(2026, 11, 1, 10)), kind: 'in', n: '4' }] }));
    const app = Fastify();
    registerDashboardSeries(app, { pool: { query } as never, authenticate: async t => t === 'ok' ? 'a' : null, now: () => Date.UTC(2026, 11, 1, 10, 5) });
    expect((await app.inject({ url: '/api/dashboard/series' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/dashboard/series?range=1y', headers: { authorization: 'Bearer ok' } })).statusCode).toBe(400);
    const res = await app.inject({ url: '/api/dashboard/series?range=24h', headers: { authorization: 'Bearer ok' } });
    expect(res.json().data.points.at(-1).smsIn).toBe(4);
  }, 20000);
});
