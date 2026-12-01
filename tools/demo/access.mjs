// Synthetic data for the SIP / SMPP access pages and the dashboard chart (no real numbers, no network).
import { fixtureId } from './fixtures.mjs';

const hour = 3_600_000, day = 86_400_000;

/** Dashboard series: real fixture messages and calls plus a deterministic synthetic daily pattern. */
export function demoSeries(state, now, range = '24h', tz = 0) {
  const cfg = { '24h': [hour, 24], '7d': [day, 7], '30d': [day, 30] }[range];
  if (!cfg) return null;
  const [step, buckets] = cfg;
  const shift = tz * 60_000;
  const last = Math.floor((now + shift) / step) * step - shift;
  const points = Array.from({ length: buckets }, (_, i) => {
    const t = last - (buckets - 1 - i) * step;
    const localHour = new Date(t + shift).getUTCHours();
    const wave = step === hour ? Math.max(0, Math.sin((localHour - 6) / 24 * 2 * Math.PI)) : 1;
    const seed = (i * 7919) % 13;
    const scale = step === hour ? 1 : 14;
    return { t, smsIn: Math.round((wave * 6 + seed % 3) * scale / (step === hour ? 1 : 2)), smsOut: Math.round((wave * 3 + seed % 2) * scale / (step === hour ? 1 : 3)), calls: Math.round((wave * 2 + (seed % 4 === 0 ? 1 : 0)) * scale / (step === hour ? 1 : 4)) };
  });
  const index = new Map(points.map((p, i) => [p.t, i]));
  const bucket = t => Math.floor((t + shift) / step) * step - shift;
  for (const m of state.messages ?? []) { const i = index.get(bucket(m.occurredAt)); if (i !== undefined) points[i][m.direction === 'in' ? 'smsIn' : 'smsOut'] += 1; }
  for (const c of state.calls ?? []) { const i = index.get(bucket(c.startedAt)); if (i !== undefined) points[i].calls += 1; }
  return { range, bucket: step === hour ? 'hour' : 'day', points };
}

export function seedAccess(state, at) {
  const sims = state.devices.flatMap(d => d.sims.map(s => ({ ...s, deviceId: d.id, deviceName: d.name })));
  const perms = (a, b, c, d, e) => ({ smsSend: a, smsReceive: b, callOut: c, callIn: d, sipMessage: e });
  const accounts = [
    { id: fixtureId('acc', 1), name: 'MicroSIP', enabled: true, expiresAt: null, note: 'Desk softphone', permissions: perms(true, true, true, true, true),
      allSims: true, simIds: [], ipAllow: [], defaultSimId: sims[0]?.id ?? null, longSmsMode: 'udh',
      credentials: { smpp: null, sip: { login: '1001', realm: 'sip-core.example.org', createdAt: at - 5 * hour } }, createdAt: at - 5 * hour, updatedAt: at - 2 * hour },
    { id: fixtureId('acc', 2), name: 'ERP notifications', enabled: true, expiresAt: at + 90 * day, note: 'Order and OTP SMS', permissions: perms(true, true, false, false, false),
      allSims: false, simIds: sims[0] ? [sims[0].id] : [], ipAllow: ['198.51.100.0/24'], defaultSimId: sims[0]?.id ?? null, longSmsMode: 'udh',
      credentials: { smpp: { login: 'erp01', createdAt: at - 3 * day }, sip: null }, createdAt: at - 3 * day, updatedAt: at - day },
    { id: fixtureId('acc', 3), name: 'Office PBX', enabled: false, expiresAt: null, note: null, permissions: perms(false, false, true, true, false),
      allSims: true, simIds: [], ipAllow: [], defaultSimId: null, longSmsMode: 'udh',
      credentials: { smpp: null, sip: { login: '2001', realm: 'sip-core.example.org', createdAt: at - 2 * day } }, createdAt: at - 2 * day, updatedAt: at - 2 * day },
  ];
  const sessions = [
    { id: fixtureId('ses', 91), accountId: accounts[0].id, protocol: 'sip', remote: '203.0.113.24:51744', detail: 'sip:1001@203.0.113.24:51744;ob', since: at - 42 * 60_000 },
    { id: fixtureId('ses', 92), accountId: accounts[1].id, protocol: 'smpp', remote: '198.51.100.17:40112', detail: 'bind_transceiver · interface_version 34', since: at - 3 * hour },
  ];
  const ops = [
    ['sip', 'REGISTER', 'in', 'ok', null, accounts[0], null], ['sip', 'INVITE', 'in', 'ok', null, accounts[0], '+12025550151'],
    ['sip', 'BYE', 'in', 'ok', 'remote_hangup', accounts[0], '+12025550151'], ['smpp', 'bind_transceiver', 'in', 'ok', null, accounts[1], null],
    ['smpp', 'submit_sm', 'in', 'ok', null, accounts[1], '+12025550162'], ['smpp', 'deliver_sm', 'out', 'ok', null, accounts[1], '+12025550162'],
    ['sip', 'auth_failure', 'in', 'error', 'ChallengeResponseFailed', null, null], ['smpp', 'submit_sm', 'in', 'error', '0x00000014', accounts[1], '+12025550170'],
    ['sip', 'MESSAGE', 'in', 'ok', null, accounts[0], '+12025550133'], ['sip', 'INVITE', 'in', 'error', 'INVALID_NUMBER', accounts[0], '110'],
  ];
  const records = ops.map(([protocol, operation, direction, result, resultCode, account, peer], i) => ({
    id: fixtureId('rec', i + 1), occurredAt: at - (i * 17 + 3) * 60_000, accountId: account?.id ?? null, accountName: account?.name ?? null,
    attemptedLogin: account ? null : 'guest', protocol, operation, direction, sourceIp: protocol === 'sip' ? '203.0.113.24' : '198.51.100.17',
    sourcePort: protocol === 'sip' ? 51744 : 40112, peerNumber: peer, simId: peer ? sims[0]?.id ?? null : null, result, resultCode,
    smsTaskId: null, smsMessageId: null, callSessionId: null, durationMs: operation === 'BYE' ? 154_000 : null, detail: operation === 'REGISTER' ? 'sip:1001@203.0.113.24:51744;ob' : null }));
  const recordings = [
    { id: fixtureId('ses', 81), kind: 'platform_out', platform: 'sip', peer: '+12025550151', deviceId: state.devices[0].id, deviceName: state.devices[0].name,
      simId: sims[0]?.id ?? null, startedAt: at - 50 * 60_000, answeredAt: at - 49 * 60_000, endedAt: at - 46 * 60_000, bytes: 11_520_044, complete: true, durationSec: 180, apiAccount: 'MicroSIP' },
    { id: fixtureId('ses', 82), kind: 'platform_in', platform: 'sip', peer: '+12025550144', deviceId: state.devices[0].id, deviceName: state.devices[0].name,
      simId: sims[0]?.id ?? null, startedAt: at - 5 * hour, answeredAt: at - 5 * hour + 9000, endedAt: at - 5 * hour + 75_000, bytes: 4_224_044, complete: true, durationSec: 66, apiAccount: 'MicroSIP' },
  ];
  state.access = {
    accounts, sessions, records, recordings,
    routes: sims.map(s => ({ simId: s.id, deviceId: s.deviceId, deviceName: s.deviceName, slot: s.slot, number: s.number ?? null, callTargetAccountId: s === sims[0] ? accounts[0].id : null })),
    settings: { smsQueueLimit: 10, recordRetentionDays: 90, recordingEnabled: true },
    info: { host: 'sip-core.example.org', smppPort: 47870, sipPort: 47880, rtpStart: 47900, rtpEnd: 47939, realm: 'sip-core.example.org', smppEnabled: true, sipEnabled: true },
  };
  state.platformConfig = { telegram: { enabled: false, apiId: null, apiHashSet: false, accountId: null, textEnabled: false, smsCommandsEnabled: false, smsForwardEnabled: false, alertPushEnabled: false },
    qq: { enabled: true, smsCommandsEnabled: true, smsForwardEnabled: true } };
}

/** Read-only access routes for the demo; writes are refused like other risky demo actions. */
export function accessRoute(state, method, path, query, now, data, fail) {
  if (!state.access) seedAccess(state, now());
  const a = state.access;
  if (method === 'GET' && path === '/api/dashboard/series') return data(demoSeries(state, now(), query.get('range') ?? '24h', Number(query.get('tz') ?? 0)) ?? fail(400, 'BAD_REQUEST'));
  if (method === 'GET' && path === '/api/platform-config') return data(state.platformConfig);
  if (method === 'GET' && path === '/api/access/accounts') return data(a.accounts);
  if (method === 'GET' && path === '/api/access/sessions') return data(a.sessions);
  if (method === 'GET' && path === '/api/access/routes') return data(a.routes);
  if (method === 'GET' && path === '/api/access/settings') return data(a.settings);
  if (method === 'GET' && path === '/api/access/info') return data(a.info);
  if (method === 'GET' && path === '/api/access/records') {
    let rows = a.records;
    for (const key of ['protocol', 'result', 'accountId', 'operation']) { const v = query.get(key); if (v) rows = rows.filter(r => r[key] === v); }
    const number = query.get('number'); if (number) rows = rows.filter(r => (r.peerNumber ?? '').includes(number));
    return { data: rows, nextCursor: null };
  }
  if (method === 'GET' && path === '/api/recordings') return { data: a.recordings, nextCursor: null };
  if (path.startsWith('/api/access/') || path.startsWith('/api/recordings') || path === '/api/platform-config') fail(403, 'DEMO_DISABLED');
  return undefined;
}
