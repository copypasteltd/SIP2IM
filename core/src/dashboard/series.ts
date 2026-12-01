import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';

export type SeriesRange = '24h' | '7d' | '30d';
export interface SeriesPoint { t: number; smsIn: number; smsOut: number; calls: number }
const RANGES: Record<SeriesRange, { bucket: 'hour' | 'day'; buckets: number }> = {
  '24h': { bucket: 'hour', buckets: 24 }, '7d': { bucket: 'day', buckets: 7 }, '30d': { bucket: 'day', buckets: 30 },
};

/** Builds the full bucket list (oldest first) so empty periods are reported as zero. */
export function fillSeries(range: SeriesRange, now: number, rows: { t: number; kind: 'in' | 'out' | 'call'; n: number }[], tzOffsetMinutes = 0): SeriesPoint[] {
  const { bucket, buckets } = RANGES[range];
  const step = bucket === 'hour' ? 3_600_000 : 86_400_000;
  const shift = tzOffsetMinutes * 60_000;
  const last = Math.floor((now + shift) / step) * step - shift;
  const points = Array.from({ length: buckets }, (_, i) => ({ t: last - (buckets - 1 - i) * step, smsIn: 0, smsOut: 0, calls: 0 }));
  const index = new Map(points.map((p, i) => [p.t, i]));
  for (const row of rows) {
    const i = index.get(row.t);
    if (i === undefined) continue;
    const p = points[i]!;
    if (row.kind === 'in') p.smsIn += row.n; else if (row.kind === 'out') p.smsOut += row.n; else p.calls += row.n;
  }
  return points;
}

/**
 * Read-only counts for the dashboard chart, aggregated from the kept SMS and call records (D08).
 * Buckets follow the requested time zone offset so "today" matches the administrator's clock.
 */
export function registerDashboardSeries(app: FastifyInstance, deps: { pool: Pick<pg.Pool, 'query'>; authenticate(token: string): Promise<string | null>; now?: () => number }): void {
  const query = z.object({ range: z.enum(['24h', '7d', '30d']).default('24h'), tz: z.coerce.number().int().min(-840).max(840).default(0) }).strict();
  app.get('/api/dashboard/series', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token || !await deps.authenticate(token)) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'UNAUTHORIZED', details: null } });
    const q = query.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: { code: 'BAD_REQUEST', message: 'BAD_REQUEST', details: null } });
    const { bucket, buckets } = RANGES[q.data.range];
    const now = (deps.now ?? Date.now)();
    const step = bucket === 'hour' ? 3_600_000 : 86_400_000;
    const shift = q.data.tz * 60_000;
    const from = Math.floor((now + shift) / step) * step - shift - (buckets - 1) * step;
    const bucketSql = `floor((extract(epoch from %s) * 1000 + $3) / $2) * $2 - $3`;
    const rows = await deps.pool.query<{ t: string; kind: 'in' | 'out' | 'call'; n: string }>(
      `SELECT ${bucketSql.replace('%s', 'occurred_at')} AS t, direction AS kind, count(*) AS n
         FROM sms_message WHERE occurred_at >= to_timestamp($1 / 1000.0) GROUP BY 1, 2
       UNION ALL
       SELECT ${bucketSql.replace('%s', 'started_at')} AS t, 'call' AS kind, count(*) AS n
         FROM call_session WHERE started_at >= to_timestamp($1 / 1000.0) GROUP BY 1`,
      [from, step, shift]);
    const data = fillSeries(q.data.range, now, rows.rows.map(r => ({ t: Number(r.t), kind: r.kind, n: Number(r.n) })), q.data.tz);
    return { data: { range: q.data.range, bucket, points: data } };
  });
}
