import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';

/** What the gateway app may show about its own device: name, today's counts and recent records (read-only). */
export interface DeviceOverview {
  deviceName: string;
  today: { smsIn: number; smsOut: number; calls: number };
  sms: { peer: string; direction: 'in' | 'out'; preview: string; occurredAt: number }[];
  calls: { peer: string | null; kind: string; platform: string | null; state: string; startedAt: number; answeredAt: number | null; endedAt: number | null; endCause: string | null }[];
}

export const DEVICE_OVERVIEW_LIMIT = 20;
const PREVIEW = 80;

/** Start of the local day for a fixed UTC offset in minutes, as epoch milliseconds. */
export function dayStart(now: number, tzMinutes: number): number {
  const shift = tzMinutes * 60_000;
  return Math.floor((now + shift) / 86_400_000) * 86_400_000 - shift;
}

export function registerDeviceOverview(app: FastifyInstance, deps: {
  pool: Pick<pg.Pool, 'query'>;
  authenticate(token: string): Promise<{ id: string; enabled: boolean } | null>;
  now?: () => number;
}): void {
  const query = z.object({
    tz: z.string().regex(/^-?\d{1,3}$/).transform(Number).pipe(z.number().int().min(-840).max(840)).default(0),
  }).strict();
  app.get('/api/device/overview', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    // Reject duplicate headers and ambiguous tokens instead of trimming or merging credentials.
    const authorizationCount = req.raw.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'authorization').length;
    const token = authorizationCount === 1 ? /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(req.headers.authorization ?? '')?.[1] : undefined;
    const device = token ? await deps.authenticate(token) : null;
    if (!token || !device?.enabled) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'UNAUTHORIZED', details: null } });
    const q = query.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: { code: 'BAD_REQUEST', message: 'BAD_REQUEST', details: null } });
    const since = dayStart((deps.now ?? Date.now)(), q.data.tz);
    const until = since + 86_400_000;
    const [name, counts, calls, sms, recentCalls] = await Promise.all([
      deps.pool.query<{ name: string }>('SELECT name FROM device WHERE id=$1', [device.id]),
      deps.pool.query<{ direction: 'in' | 'out'; n: string }>(
        `SELECT direction, count(*) AS n FROM sms_message WHERE device_id=$1
          AND occurred_at >= to_timestamp($2 / 1000.0) AND occurred_at < to_timestamp($3 / 1000.0) GROUP BY direction`, [device.id, since, until]),
      deps.pool.query<{ n: string }>(`SELECT count(*) AS n FROM call_session WHERE device_id=$1
          AND started_at >= to_timestamp($2 / 1000.0) AND started_at < to_timestamp($3 / 1000.0)`, [device.id, since, until]),
      deps.pool.query<{ peer: string; direction: 'in' | 'out'; preview: string; at: string }>(
        `SELECT peer, direction, left(body, ${PREVIEW}) AS preview, floor(extract(epoch from occurred_at) * 1000) AS at
           FROM sms_message WHERE device_id=$1 ORDER BY occurred_at DESC, id DESC LIMIT ${DEVICE_OVERVIEW_LIMIT}`, [device.id]),
      deps.pool.query<{ peer: string | null; kind: string; platform: string | null; state: string; started: string; answered: string | null; ended: string | null; end_cause: string | null }>(
        `SELECT peer, kind, platform, state, end_cause,
                floor(extract(epoch from started_at) * 1000) AS started,
                floor(extract(epoch from answered_at) * 1000) AS answered,
                floor(extract(epoch from ended_at) * 1000) AS ended
           FROM call_session WHERE device_id=$1 ORDER BY started_at DESC, id DESC LIMIT ${DEVICE_OVERVIEW_LIMIT}`, [device.id]),
    ]);
    // A revocation or disable committed while the reads were pending must not expose their results.
    const current = await deps.authenticate(token);
    if (!current?.enabled || current.id !== device.id) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'UNAUTHORIZED', details: null } });
    const count = (d: 'in' | 'out') => Number(counts.rows.find(r => r.direction === d)?.n ?? 0);
    const num = (v: string | null) => v === null ? null : Number(v);
    const data: DeviceOverview = {
      deviceName: name.rows[0]?.name ?? '',
      today: { smsIn: count('in'), smsOut: count('out'), calls: Number(calls.rows[0]?.n ?? 0) },
      sms: sms.rows.map(r => ({ peer: r.peer, direction: r.direction, preview: r.preview, occurredAt: Number(r.at) })),
      calls: recentCalls.rows.map(r => ({ peer: r.peer, kind: r.kind, platform: r.platform, state: r.state, startedAt: Number(r.started),
        answeredAt: num(r.answered), endedAt: num(r.ended), endCause: r.end_cause })),
    };
    return { data };
  });
}
