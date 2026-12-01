import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { AccessError, type AccessAccount, type AccessRepository } from '../src/access/repo.js';
import { registerAccessRoutes } from '../src/access/routes.js';
import { AccessSessions } from '../src/access/sessions.js';
import type { ApiCallRecords } from '../src/access/records.js';

const ID = 'acc_01M8Q0000000000000000000AA';
const SIM = 'sim_01M8NVCJEM7A85C9GP0NJMNCFF';
const account = (over: Partial<AccessAccount> = {}): AccessAccount => ({
  id: ID, name: 'erp', enabled: true, expiresAt: null, note: null,
  permissions: { smsSend: true, smsReceive: false, callOut: false, callIn: false, sipMessage: false },
  allSims: true, simIds: [], ipAllow: [], defaultSimId: null, longSmsMode: 'udh',
  credentials: { smpp: null, sip: null }, createdAt: 1, updatedAt: 1, ...over,
});

function setup() {
  let stored: AccessAccount | null = null;
  const repo = {
    list: vi.fn(async () => stored ? [stored] : []),
    get: vi.fn(async (id: string) => stored?.id === id ? stored : null),
    create: vi.fn(async (input: { name: string }) => (stored = account({ name: input.name }))),
    update: vi.fn(async (id: string, patch: Partial<AccessAccount>) => {
      if (stored?.id !== id) throw new AccessError('NOT_FOUND');
      return (stored = { ...stored, ...patch });
    }),
    remove: vi.fn(async (id: string) => { const hit = stored?.id === id; stored = null; return hit; }),
    resetCredential: vi.fn(async (_id: string, _kind: string, _realm: string, login?: string) => ({ login: login ?? 'smabc', password: 'Secret123' })),
    revokeCredential: vi.fn(async () => true),
    routes: vi.fn(async () => [{ simId: SIM, deviceId: 'dev', deviceName: 'Phone', slot: 0, number: '+861', callTargetAccountId: null }]),
    setRoute: vi.fn(async () => {}),
    settings: vi.fn(async () => ({ smsQueueLimit: 10, recordRetentionDays: 90, recordingEnabled: false })),
    updateSettings: vi.fn(async (p: object) => ({ smsQueueLimit: 10, recordRetentionDays: 90, recordingEnabled: false, ...p })),
  };
  const sessions = new AccessSessions();
  const onChanged = vi.fn();
  const records = { list: vi.fn(async (q: { cursor?: string }) => q.cursor === 'bad' ? Promise.reject(new Error('BAD_CURSOR'))
    : ({ data: [{ id: 'rec_1', occurredAt: 0, protocol: 'smpp', operation: 'submit_sm', direction: 'in', accountName: 'erp', peerNumber: '=cmd', result: 'ok' }], nextCursor: null })) };
  const app = Fastify();
  registerAccessRoutes(app, {
    authenticate: async t => t === 'ok' ? 'adm' : null, repo: repo as unknown as AccessRepository, sessions, onChanged, records: records as unknown as ApiCallRecords,
    info: { host: 'sip-core.example.test', smppPort: 47870, sipPort: 47880, rtpStart: 47900, rtpEnd: 47939, realm: 'sip-core.example.test', smppEnabled: false, sipEnabled: false },
  });
  return { app, repo, sessions, onChanged };
}
const auth = { authorization: 'Bearer ok' };

describe('access routes', () => {
  it('requires an administrator for every route', { timeout: 30_000 }, async () => {
    const { app } = setup();
    for (const [method, url] of [['GET', '/api/access/accounts'], ['POST', '/api/access/accounts'], ['GET', '/api/access/info'], ['GET', '/api/access/settings']] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    }
  });

  it('creates, edits and deletes an account and enforces sessions after each change', async () => {
    const { app, sessions, onChanged } = setup();
    expect((await app.inject({ method: 'POST', url: '/api/access/accounts', headers: auth, payload: { name: '' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/access/accounts', headers: auth, payload: { name: 'erp', extra: 1 } })).statusCode).toBe(400);
    const created = await app.inject({ method: 'POST', url: '/api/access/accounts', headers: auth, payload: { name: 'erp', permissions: { smsSend: true } } });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.id).toBe(ID);
    const close = vi.fn();
    sessions.open({ accountId: ID, protocol: 'smpp', remote: '1.2.3.4', detail: 'transceiver', close });
    const disabled = await app.inject({ method: 'PATCH', url: '/api/access/accounts/' + ID, headers: auth, payload: { enabled: false } });
    expect(disabled.json().data.enabled).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    expect(sessions.list()).toEqual([]);
    expect((await app.inject({ method: 'PATCH', url: '/api/access/accounts/acc_bad', headers: auth, payload: { enabled: true } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: '/api/access/accounts/' + ID, headers: auth })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/access/accounts/' + ID, headers: auth })).statusCode).toBe(404);
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

  it('returns a reset secret once and passes the realm and requested login', async () => {
    const { app, repo } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/access/accounts/' + ID + '/credentials/sip/reset', headers: auth, payload: { login: '1001' } });
    expect(res.json().data).toEqual({ login: '1001', password: 'Secret123' });
    expect(repo.resetCredential).toHaveBeenCalledWith(ID, 'sip', 'sip-core.example.test', '1001');
    expect((await app.inject({ method: 'POST', url: '/api/access/accounts/' + ID + '/credentials/ftp/reset', headers: auth })).statusCode).toBe(400);
    repo.resetCredential.mockRejectedValueOnce(new AccessError('LOGIN_TAKEN'));
    expect((await app.inject({ method: 'POST', url: '/api/access/accounts/' + ID + '/credentials/smpp/reset', headers: auth })).statusCode).toBe(409);
  });

  it('kicks sessions, edits routes and validates settings', async () => {
    const { app, sessions, repo } = setup();
    const id = sessions.open({ accountId: ID, protocol: 'sip', remote: null, detail: 'sip:1001@x', close: () => {} });
    expect((await app.inject({ method: 'GET', url: '/api/access/sessions', headers: auth })).json().data).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: '/api/access/sessions/' + id + '/kick', headers: auth })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/access/sessions/' + id + '/kick', headers: auth })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: '/api/access/routes/' + SIM, headers: auth, payload: { callTargetAccountId: ID } })).statusCode).toBe(200);
    expect(repo.setRoute).toHaveBeenCalledWith(SIM, ID);
    expect((await app.inject({ method: 'PUT', url: '/api/access/settings', headers: auth, payload: { smsQueueLimit: 0 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/access/settings', headers: auth, payload: { smsQueueLimit: 25 } })).json().data.smsQueueLimit).toBe(25);
    expect((await app.inject({ method: 'GET', url: '/api/access/info', headers: auth })).json().data.smppPort).toBe(47870);
    expect((await app.inject({ method: 'GET', url: '/api/access/records?protocol=smpp&limit=10', headers: auth })).json().data).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/access/records?protocol=ftp', headers: auth })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/access/records?cursor=bad', headers: auth })).statusCode).toBe(400);
    const csv = await app.inject({ method: 'GET', url: '/api/access/records/export', headers: auth });
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('"\'=cmd"');
  });
});
