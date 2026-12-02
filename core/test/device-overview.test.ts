import Fastify from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenHash } from '../src/auth/service.js';
import { BindingRepository } from '../src/devices/binding.js';
import { dayStart, DEVICE_OVERVIEW_LIMIT, registerDeviceOverview } from '../src/devices/overview.js';

const NOW = Date.UTC(2026, 11, 1, 20);
const TOKEN = 'Device_token-ABC';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const unauthorized = { error: { code: 'UNAUTHORIZED', message: 'UNAUTHORIZED', details: null } };
type Rows = { rows: Record<string, unknown>[] };

describe('device overview', () => {
  // Share one in-memory server; the busy host must not repeat Fastify startup per case.
  const query = vi.fn<(sql: string, params: unknown[]) => Promise<Rows>>();
  const authenticate = vi.fn<(token: string) => Promise<{ id: string; enabled: boolean } | null>>();
  const now = vi.fn(() => NOW);
  const app = Fastify({ logger: false });
  registerDeviceOverview(app, { pool: { query } as never, authenticate, now });
  beforeAll(async () => { await app.ready(); }, 120_000);
  afterAll(async () => { await app.close(); }, 120_000);
  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [] });
    authenticate.mockReset().mockImplementation(async token => token === TOKEN ? { id: 'dev_1', enabled: true } : null);
    now.mockReset().mockReturnValue(NOW);
  });

  it.each([
    [Date.UTC(2026, 11, 1, 20), 480, Date.UTC(2026, 11, 1, 16)],
    [Date.UTC(2026, 11, 1, 10), 0, Date.UTC(2026, 11, 1)],
    [Date.UTC(2027, 0, 1, 1), -300, Date.UTC(2026, 11, 31, 5)],
    [Date.UTC(2024, 1, 29, 18, 15), 345, Date.UTC(2024, 1, 29, 18, 15)],
    [Date.UTC(2026, 11, 31, 20), 840, Date.UTC(2026, 11, 31, 10)],
    [Date.UTC(2027, 0, 1, 2), -840, Date.UTC(2026, 11, 31, 14)],
    [Date.UTC(2026, 11, 1, 15, 59, 59, 999), 480, Date.UTC(2026, 10, 30, 16)],
    [Date.UTC(2026, 11, 1, 16), 480, Date.UTC(2026, 11, 1, 16)],
  ])('aligns epoch %s to fixed UTC offset %s', (time, tz, expected) => {
    expect(dayStart(time, tz)).toBe(expected);
  });

  it.each([undefined, '', 'Bearer', 'Bearer ', `Bearer  ${TOKEN}`, `Bearer ${TOKEN} `,
    `Bearer ${TOKEN} ${TOKEN}`, `Bearer ${TOKEN}\tother`, `Bearer ${TOKEN}, Bearer other`, `Basic ${TOKEN}`])
  ('rejects malformed authorization %s before authentication or record reads', async authorization => {
    const res = await app.inject({ url: '/api/device/overview', headers: authorization === undefined ? {} : { authorization } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual(unauthorized);
    expect(authenticate).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects duplicate authorization headers even when the first token is valid', async () => {
    const res = await app.inject({ url: '/api/device/overview', headers: { authorization: [AUTH.authorization, AUTH.authorization] as unknown as string } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual(unauthorized);
    expect(authenticate).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['other-token', TOKEN.toLowerCase(), TOKEN.slice(0, -1), TOKEN + 'x', 'admin-token'])
  ('does not normalize or accept the unbound token %s', async token => {
    const res = await app.inject({ url: '/api/device/overview', headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual(unauthorized);
    expect(authenticate).toHaveBeenCalledExactlyOnceWith(token);
    expect(query).not.toHaveBeenCalled();
  });

  it('treats the bearer scheme as case-insensitive without changing the credential', async () => {
    const res = await app.inject({ url: '/api/device/overview', headers: { authorization: `bEaReR ${TOKEN}` } });
    expect(res.statusCode).toBe(200);
    expect(authenticate).toHaveBeenCalledTimes(2);
    expect(authenticate.mock.calls).toEqual([[TOKEN], [TOKEN]]);
  });

  it('rejects disabled devices before reading names, counts or records', async () => {
    authenticate.mockResolvedValue({ id: 'dev_1', enabled: false });
    const res = await app.inject({ url: '/api/device/overview', headers: AUTH });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual(unauthorized);
    expect(query).not.toHaveBeenCalled();
  });

  it('checks current credential/device revocation on each read through the binding repository', async () => {
    let credentialRevoked = false;
    let deviceRevoked = false;
    const credentialQuery = vi.fn(async (sql: string, params: unknown[]) => {
      expect(sql).toContain('JOIN device d ON d.id=c.device_id');
      expect(sql).toContain('c.token_hash=$1');
      expect(sql).toContain('c.revoked_at IS NULL');
      expect(sql).toContain('d.revoked_at IS NULL');
      expect(params).toEqual([tokenHash(TOKEN)]);
      return { rows: credentialRevoked || deviceRevoked ? [] : [{ id: 'dev_1', enabled: true }] };
    });
    const binding = new BindingRepository({ query: credentialQuery } as unknown as pg.Pool);
    authenticate.mockImplementation(token => binding.authenticate(token));
    expect((await app.inject({ url: '/api/device/overview', headers: AUTH })).statusCode).toBe(200);
    expect(query).toHaveBeenCalledTimes(5);
    query.mockClear();
    credentialRevoked = true;
    const revokedCredential = await app.inject({ url: '/api/device/overview', headers: AUTH });
    expect(revokedCredential.statusCode).toBe(401);
    expect(revokedCredential.headers['cache-control']).toBe('no-store');
    expect(revokedCredential.json()).toEqual(unauthorized);
    credentialRevoked = false;
    deviceRevoked = true;
    const revokedDevice = await app.inject({ url: '/api/device/overview', headers: AUTH });
    expect(revokedDevice.statusCode).toBe(401);
    expect(revokedDevice.headers['cache-control']).toBe('no-store');
    expect(revokedDevice.json()).toEqual(unauthorized);
    expect(credentialQuery).toHaveBeenCalledTimes(4);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['revoked', null],
    ['disabled', { id: 'dev_1', enabled: false }],
    ['changed identity', { id: 'dev_2', enabled: true }],
  ] as const)('withholds records when authentication is %s during a pending read', async (_label, current) => {
    let release!: (result: Rows) => void;
    let started!: () => void;
    const pending = new Promise<Rows>(resolve => { release = resolve; });
    const reading = new Promise<void>(resolve => { started = resolve; });
    query.mockImplementationOnce(() => { started(); return pending; });
    const response = app.inject({ url: '/api/device/overview', headers: AUTH }).then(res => res);
    await reading;
    authenticate.mockResolvedValue(current);
    release({ rows: [{ name: 'must-not-leak' }] });
    const res = await response;
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual(unauthorized);
    expect(query).toHaveBeenCalledTimes(5);
    expect(authenticate).toHaveBeenCalledTimes(2);
    expect(authenticate.mock.calls).toEqual([[TOKEN], [TOKEN]]);
  });

  it.each(['?tz=841', '?tz=-841', '?tz=1.5', '?tz=NaN', '?tz=Infinity', '?tz=', '?tz=%20',
    '?tz=0x1e0', '?tz=1e2', '?tz=480&tz=480', '?tz=480&tz=-300', '?deviceId=dev_2', '?limit=200', '?token=other-token'])
  ('rejects invalid or out-of-contract query %s without reading records', async suffix => {
    const res = await app.inject({ url: '/api/device/overview' + suffix, headers: AUTH });
    expect(res.statusCode).toBe(400);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'BAD_REQUEST', details: null } });
    expect(query).not.toHaveBeenCalled();
  });

  it('authenticates before parsing timezone or selecting another device', async () => {
    const res = await app.inject({ url: '/api/device/overview?tz=bad&deviceId=dev_2' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(unauthorized);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['', NOW, Date.UTC(2026, 11, 1)],
    ['?tz=480', NOW, Date.UTC(2026, 11, 1, 16)],
    ['?tz=-210', NOW, Date.UTC(2026, 11, 1, 3, 30)],
    ['?tz=345', NOW, Date.UTC(2026, 11, 1, 18, 15)],
    ['?tz=840', NOW, Date.UTC(2026, 11, 1, 10)],
    ['?tz=-840', NOW, Date.UTC(2026, 11, 1, 14)],
    ['?tz=480', Date.UTC(2026, 11, 1, 16), Date.UTC(2026, 11, 1, 16)],
  ] as const)('queries the complete half-open local day for %s at %s', async (suffix, time, since) => {
    now.mockReturnValue(time);
    const res = await app.inject({ url: '/api/device/overview' + suffix, headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(now).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(5);
    const counts = query.mock.calls.filter(([sql]) => sql.includes('count(*)'));
    expect(counts).toHaveLength(2);
    for (const [sql, params] of counts) {
      const column = sql.includes('sms_message') ? 'occurred_at' : 'started_at';
      expect(sql).toContain('WHERE device_id=$1');
      expect(sql).toContain(`${column} >= to_timestamp($2 / 1000.0)`);
      expect(sql).toContain(`${column} < to_timestamp($3 / 1000.0)`);
      expect(params).toEqual(['dev_1', since, since + 86_400_000]);
    }
  });

  it('exposes only the name, aggregate counts and allowlisted record fields', async () => {
    query.mockImplementation(async (sql, params) => {
      expect(params[0]).toBe('dev_1');
      expect(sql.trim()).toMatch(/^SELECT /);
      expect(sql).not.toContain(TOKEN);
      if (sql.startsWith('SELECT name')) return { rows: [{ name: 'Studio handset', token_hash: 'private-credential', locale: 'en' }] };
      if (sql.includes('GROUP BY direction')) return { rows: [{ direction: 'out', n: '8' }, { direction: 'in', n: '12' }] };
      if (sql.startsWith('SELECT count(*)')) return { rows: [{ n: '5' }] };
      if (sql.includes('FROM sms_message')) {
        expect(sql).toContain('left(body, 80) AS preview');
        return { rows: [{ peer: 'synthetic-peer', direction: 'in', preview: 'x'.repeat(80), at: '1000', body: 'private-full-body', device_id: 'dev_1', sim_id: 'private-sim', event_id: 'private-event' }] };
      }
      expect(sql).toContain('FROM call_session WHERE device_id=$1');
      return { rows: [
        { peer: 'synthetic-peer', kind: 'platform_out', platform: 'sip', state: 'ended', end_cause: 'remote_hangup', started: '1000', answered: '2000', ended: '9000', recording_path: 'private-recording', api_account_id: 'private-account' },
        { peer: null, kind: 'web_out', platform: null, state: 'ringing', end_cause: null, started: '0', answered: null, ended: null },
      ] };
    });
    const res = await app.inject({ url: '/api/device/overview?tz=480', headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ data: {
      deviceName: 'Studio handset', today: { smsIn: 12, smsOut: 8, calls: 5 },
      sms: [{ peer: 'synthetic-peer', direction: 'in', preview: 'x'.repeat(80), occurredAt: 1000 }],
      calls: [
        { peer: 'synthetic-peer', kind: 'platform_out', platform: 'sip', state: 'ended', startedAt: 1000, answeredAt: 2000, endedAt: 9000, endCause: 'remote_hangup' },
        { peer: null, kind: 'web_out', platform: null, state: 'ringing', startedAt: 0, answeredAt: null, endedAt: null, endCause: null },
      ],
    } });
    expect(query).toHaveBeenCalledTimes(5);
    for (const [sql] of query.mock.calls) {
      expect(sql).not.toMatch(/SELECT\s+(?:[a-z]+\.)?\*/i);
      expect(sql).not.toMatch(/token_hash|recording_path|api_account_id|idempotency_key|event_id|sim_id/);
    }
  });

  it('reads only each token owner and limits both histories to a stable latest twenty', async () => {
    authenticate.mockImplementation(async token => ({ id: token === TOKEN ? 'dev_1' : 'dev_2', enabled: true }));
    const records = ['dev_1', 'dev_2'].flatMap(device => Array.from({ length: 24 }, (_, i) => ({
      device, id: String(i).padStart(2, '0'), time: 1000 + Math.floor(i / 2),
    })));
    query.mockImplementation(async (sql, params) => {
      expect(sql.trim()).toMatch(/^SELECT /);
      const device = params[0];
      if (sql.startsWith('SELECT name')) {
        expect(sql).toContain('FROM device WHERE id=$1');
        return { rows: [{ name: device }] };
      }
      expect(sql).toContain('WHERE device_id=$1');
      if (sql.includes('count(*)')) return { rows: [] };
      const sms = sql.includes('FROM sms_message');
      const column = sms ? 'occurred_at' : 'started_at';
      expect(sql).toContain(`ORDER BY ${column} DESC, id DESC LIMIT 20`);
      expect(params).toEqual([device]);
      const limit = Number(/LIMIT (\d+)$/.exec(sql)?.[1]);
      const latest = records.filter(r => r.device === device).sort((a, b) => b.time - a.time || b.id.localeCompare(a.id)).slice(0, limit);
      return { rows: latest.map(r => sms
        ? { peer: `${r.device}-${r.id}`, direction: 'in', preview: 'synthetic', at: String(r.time) }
        : { peer: `${r.device}-${r.id}`, kind: 'web_out', platform: null, state: 'ringing', started: String(r.time), answered: null, ended: null, end_cause: null }) };
    });
    expect(DEVICE_OVERVIEW_LIMIT).toBe(20);
    for (const [token, device] of [[TOKEN, 'dev_1'], ['other-token', 'dev_2']]) {
      const res = await app.inject({ url: '/api/device/overview', headers: { authorization: `Bearer ${token}` } });
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.deviceName).toBe(device);
      expect(data.sms).toHaveLength(20);
      expect(data.calls).toHaveLength(20);
      const expectedPeers = Array.from({ length: 20 }, (_, i) => `${device}-${String(23 - i).padStart(2, '0')}`);
      expect(data.sms.map((r: { peer: string }) => r.peer)).toEqual(expectedPeers);
      expect(data.calls.map((r: { peer: string }) => r.peer)).toEqual(expectedPeers);
    }
    expect(query).toHaveBeenCalledTimes(10);
  });

  it('keeps empty histories empty and absent aggregate buckets at zero', async () => {
    query.mockImplementation(async sql => ({ rows: sql.startsWith('SELECT name') ? [{ name: 'Empty handset' }] : [] }));
    const res = await app.inject({ url: '/api/device/overview', headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { deviceName: 'Empty handset', today: { smsIn: 0, smsOut: 0, calls: 0 }, sms: [], calls: [] } });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)('offers no %s mutation route', async method => {
    const res = await app.inject({ method, url: '/api/device/overview', headers: AUTH });
    expect(res.statusCode).toBe(404);
    expect(authenticate).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
});
