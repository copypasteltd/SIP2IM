import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailConfigConflict, EmailConfigInvalid, EmailConfigUnauthorized, EmailConfigUnknown, type EmailConfigStore } from '../src/email/config.js';
import { emailCommandInputSchema, registerEmailRoutes, type EmailCommandInput } from '../src/email/routes.js';
import { defaultEmailConfig, emptyEmailHealth, type EmailCapture, type EmailReadback, type GeneratedEmailCommand } from '../src/email/types.js';

const scope = { installationId: 'a476acbe-2ef2-4a84-996c-afb5820b0a11', epoch: 'b476acbe-2ef2-4a84-996c-afb5820b0a22',
  keyId: 'c476acbe-2ef2-4a84-996c-afb5820b0a33', revision: 2 };
const deviceId = 'dev_01JAAA00000000000000000001';
const simId = 'sim_01JAAA00000000000000000002';
const requestId = 'd476acbe-2ef2-4a84-996c-afb5820b0a44';
const commandInput = (): EmailCommandInput => ({ deviceId, simId, to: '+8613800138000', body: 'synthetic SMS body', requestId, expiresInSec: 60 });
const putInput = () => ({ expectedRevision: 2, config: defaultEmailConfig(), secrets: { smtpPassword: 'fixture-only-secret' } });
const failureBody = (code: string) => ({ error: { code, message: code, details: null } });
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });
function fixture() {
  let actor: string | null = 'admin-fixture';
  let admitted = true, current = true, available = true;
  const controller = new AbortController();
  const view: EmailReadback = { schemaVersion: 1, revision: 2, scope: { ...scope }, config: defaultEmailConfig(),
    secrets: { smtpPasswordSet: true, pop3PasswordSet: false, commandKeySet: true }, health: emptyEmailHealth() };
  const capture: EmailCapture = { scope: { ...scope }, config: defaultEmailConfig(),
    secrets: { smtpPassword: 'fixture-only-secret', pop3Password: null, commandKey: Buffer.alloc(32, 4).toString('base64url') },
    signal: controller.signal, isCurrent: () => current, assertCurrent: () => { if (!current) throw new EmailConfigConflict(); } };
  const generated: GeneratedEmailCommand = { requestId, expiresAt: 60000, to: 'commands@fixture.test', subject: 'SIP2IM SMS command',
    body: 'SIP2IM-SMS/1\nsynthetic-signed-envelope\nsynthetic-mac' };
  const read = vi.fn(async () => structuredClone(view));
  const save = vi.fn(async () => structuredClone(view));
  const captureFn = vi.fn(() => available ? capture : null);
  const store = { read, save, capture: captureFn } as unknown as EmailConfigStore;
  const authenticate = vi.fn(async (_token: string) => actor);
  const assertAdmission = vi.fn(() => { if (!admitted) throw new Error('synthetic private admission reason'); });
  const generate = vi.fn(async (_input: EmailCommandInput, _capture: EmailCapture) => generated);
  const check = vi.fn(async (_capture: EmailCapture) => emptyEmailHealth());
  const app = Fastify({ logger: false }); apps.push(app);
  registerEmailRoutes(app, store, { authenticate, assertAdmission, generate, check });
  const request = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => app.inject({ method, url, payload,
    headers: { authorization: 'Bearer original-fixture-token' } });
  return { app, request, read, save, generate, check, authenticate, assertAdmission, capture, view,
    logout: () => { actor = null; }, actor: (value: string) => { actor = value; },
    retire: () => { current = false; controller.abort(); }, unavailable: () => { available = false; }, stop: () => { admitted = false; } };
}

describe('email administration routes', () => {
  it.each([
    ['GET', '/api/email', undefined], ['PUT', '/api/email', putInput()],
    ['POST', '/api/email/command', commandInput()], ['POST', '/api/email/check', { expectedRevision: 2 }],
  ] as const)('authenticates before %s %s and uses no-store for rejection', async (method, url, payload) => {
    const f = fixture(); f.logout(); const response = await f.request(method, url, payload);
    expect(response.statusCode).toBe(401); expect(response.json()).toEqual(failureBody('UNAUTHORIZED'));
    expect(response.headers['cache-control']).toBe('no-store');
    expect(f.read).not.toHaveBeenCalled(); expect(f.save).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled(); expect(f.check).not.toHaveBeenCalled();
  });
  it('GET returns only masked readback and rechecks the original session after reading', async () => {
    const f = fixture(); const response = await f.request('GET', '/api/email');
    expect(response.statusCode).toBe(200); expect(response.json()).toEqual({ data: f.view });
    expect(response.headers['cache-control']).toBe('no-store'); expect(response.body).not.toContain('fixture-only-secret');
    expect(response.body).not.toContain(f.capture.secrets.commandKey!);
    expect(f.authenticate.mock.calls).toEqual([['original-fixture-token'], ['original-fixture-token']]);
  });
  it.each(['logout', 'replacement', 'scope-change'])('does not publish a GET after %s while read was pending', async kind => {
    const f = fixture(); f.read.mockImplementationOnce(async () => {
      if (kind === 'logout') f.logout(); else if (kind === 'replacement') f.actor('other-admin'); else f.retire();
      return structuredClone(f.view);
    });
    const response = await f.request('GET', '/api/email');
    expect(response.statusCode).toBe(kind === 'scope-change' ? 409 : 401);
    expect(response.body).not.toContain('schemaVersion'); expect(response.body).not.toContain('fixture-only-secret');
  });
  it('PUT passes the original token hash and exact expected revision with secrets write-only', async () => {
    const f = fixture(); const response = await f.request('PUT', '/api/email', putInput());
    expect(response.statusCode).toBe(200); expect(response.json()).toEqual({ data: f.view });
    expect(f.save).toHaveBeenCalledOnce();
    expect(f.save.mock.calls[0]).toEqual([putInput(), { actor: 'admin-fixture',
      tokenHash: createHash('sha256').update('original-fixture-token').digest() }]);
    expect(response.body).not.toContain('fixture-only-secret');
    expect(f.generate).not.toHaveBeenCalled(); expect(f.check).not.toHaveBeenCalled();
  });
  it('rechecks authority immediately before PUT and does not write after logout', async () => {
    const f = fixture(); f.authenticate.mockResolvedValueOnce('admin-fixture').mockResolvedValueOnce(null);
    const response = await f.request('PUT', '/api/email', putInput());
    expect(response.statusCode).toBe(401); expect(f.save).not.toHaveBeenCalled();
  });
  it('does not return a committed PUT readback to a logged-out session', async () => {
    const f = fixture(); f.save.mockImplementationOnce(async () => { f.logout(); return f.view; });
    const response = await f.request('PUT', '/api/email', putInput());
    expect(response.statusCode).toBe(401); expect(f.save).toHaveBeenCalledOnce(); expect(response.body).not.toContain('schemaVersion');
  });
  it.each([
    [new EmailConfigConflict(), 409, 'EMAIL_CONFIG_CONFLICT'],
    [new EmailConfigUnknown(), 503, 'EMAIL_CONFIG_UNKNOWN'],
    [new EmailConfigInvalid(), 400, 'EMAIL_CONFIG_INVALID'],
    [new EmailConfigUnauthorized(), 401, 'UNAUTHORIZED'],
    [new Error('private database password and SQL'), 500, 'INTERNAL_ERROR'],
  ] as const)('maps fixed store errors without retry or raw exception disclosure', async (failure, status, code) => {
    const f = fixture(); f.save.mockRejectedValueOnce(failure);
    const response = await f.request('PUT', '/api/email', putInput());
    expect(response.statusCode).toBe(status); expect(response.json()).toEqual(failureBody(code));
    expect(response.headers['cache-control']).toBe('no-store'); expect(f.save).toHaveBeenCalledOnce();
    expect(response.body).not.toContain('private'); expect(response.body).not.toContain('fixture-only-secret');
  });
  it('rejects invalid PUT and check envelopes before invoking the store or connection checks', async () => {
    const f = fixture();
    for (const payload of [{ ...putInput(), unexpected: true }, { ...putInput(), expectedRevision: -1 },
      { ...putInput(), config: { ...defaultEmailConfig(), smtp: { ...defaultEmailConfig().smtp, security: 'plain' } } },
      { ...putInput(), secrets: { smtpPassword: '' } }]) {
      const response = await f.request('PUT', '/api/email', payload);
      expect(response.statusCode).toBe(400); expect(response.json()).toEqual(failureBody('EMAIL_CONFIG_INVALID'));
    }
    for (const payload of [{}, { expectedRevision: 2, send: true }, { expectedRevision: '2' }])
      expect((await f.request('POST', '/api/email/check', payload)).statusCode).toBe(400);
    expect(f.save).not.toHaveBeenCalled(); expect(f.check).not.toHaveBeenCalled();
  });
  it('generates only from validated input and the original capture without sending or saving', async () => {
    const f = fixture(); const response = await f.request('POST', '/api/email/command', commandInput());
    expect(response.statusCode).toBe(200); expect(response.json().data.subject).toBe('SIP2IM SMS command');
    expect(f.generate).toHaveBeenCalledWith(commandInput(), f.capture);
    expect(f.save).not.toHaveBeenCalled(); expect(f.check).not.toHaveBeenCalled();
    expect(response.body).not.toContain('fixture-only-secret'); expect(response.body).not.toContain(f.capture.secrets.commandKey!);
  });
  it.each(['logout', 'scope-change', 'admission-stop'])('discards generated command after %s', async kind => {
    const f = fixture(); f.generate.mockImplementationOnce(async () => {
      if (kind === 'logout') f.logout(); else if (kind === 'scope-change') f.retire(); else f.stop();
      return { requestId, expiresAt: 60000, to: 'commands@fixture.test', subject: 'SIP2IM SMS command', body: 'MUST-NOT-PUBLISH' };
    });
    const response = await f.request('POST', '/api/email/command', commandInput());
    expect(response.statusCode).toBe(kind === 'logout' ? 401 : kind === 'scope-change' ? 409 : 503);
    expect(response.body).not.toContain('MUST-NOT-PUBLISH');
  });
  it.each([
    ['EMAIL_DISABLED', 409], ['EMAIL_BASELINE_REQUIRED', 409], ['EMAIL_CONFIG_CONFLICT', 409],
    ['EMAIL_COMMAND_REJECTED', 400], ['EMAIL_NOT_CONFIGURED', 409],
  ])('maps runtime fixed code %s without forwarding its arbitrary message', async (code, status) => {
    const f = fixture(); f.generate.mockRejectedValueOnce(Object.assign(new Error('private recipient and body'), { code }));
    const response = await f.request('POST', '/api/email/command', commandInput());
    expect(response.statusCode).toBe(status); expect(response.json()).toEqual(failureBody(code)); expect(response.body).not.toContain('private');
  });
  it('check uses expected revision, returns a complete current readback, never creates baseline or SMS', async () => {
    const f = fixture();
    expect((await f.request('POST', '/api/email/check', { expectedRevision: 1 })).statusCode).toBe(409);
    expect(f.check).not.toHaveBeenCalled();
    const response = await f.request('POST', '/api/email/check', { expectedRevision: 2 });
    expect(response.statusCode).toBe(200); expect(response.json()).toEqual({ data: f.view });
    expect(f.check).toHaveBeenCalledWith(f.capture); expect(f.read).toHaveBeenCalledOnce();
    expect(f.save).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled();
  });
  it('does not publish health after scope changes or logout during check', async () => {
    const f = fixture(); f.check.mockImplementationOnce(async () => { f.retire(); return emptyEmailHealth(); });
    expect((await f.request('POST', '/api/email/check', { expectedRevision: 2 })).statusCode).toBe(409);
    expect(f.read).not.toHaveBeenCalled();
    const g = fixture(); g.check.mockImplementationOnce(async () => { g.logout(); return emptyEmailHealth(); });
    expect((await g.request('POST', '/api/email/check', { expectedRevision: 2 })).statusCode).toBe(401);
  });
  it('fenced stores cannot serve any endpoint', async () => {
    const f = fixture(); f.unavailable();
    for (const [method, url, body] of [['GET', '/api/email', undefined], ['POST', '/api/email/check', { expectedRevision: 2 }],
      ['POST', '/api/email/command', commandInput()]] as const) {
      const response = await f.request(method, url, body);
      expect(response.statusCode).toBe(503); expect(response.json()).toEqual(failureBody('EMAIL_CONFIG_UNKNOWN'));
    }
    expect(f.check).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled(); expect(f.read).not.toHaveBeenCalled();
  });
  it('rejects duplicate authorization and sanitizes malformed or oversized JSON with no-store', async () => {
    const f = fixture();
    const duplicate = await f.app.inject({ method: 'GET', url: '/api/email', headers: { authorization: ['Bearer a', 'Bearer b'] as unknown as string } });
    expect(duplicate.statusCode).toBe(401); expect(f.authenticate).not.toHaveBeenCalled();
    for (const payload of ['{"secrets":{"smtpPassword":"private-malformed"}', '{"private":"' + 'x'.repeat(66000) + '"}']) {
      const response = await f.app.inject({ method: 'PUT', url: '/api/email', headers: { authorization: 'Bearer original-fixture-token',
        'content-type': 'application/json' }, payload });
      expect(response.statusCode).toBe(400); expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual(failureBody('EMAIL_CONFIG_INVALID')); expect(response.body).not.toContain('private');
    }
  });
  it('ignores hostile exception properties without leaking or crashing route execution', async () => {
    const f = fixture(); const hostile = Object.create(null);
    Object.defineProperty(hostile, 'code', { get: () => { throw new Error('private getter'); } });
    f.generate.mockRejectedValueOnce(hostile);
    const response = await f.request('POST', '/api/email/command', commandInput());
    expect(response.statusCode).toBe(500); expect(response.json()).toEqual(failureBody('INTERNAL_ERROR'));
  });
});

describe('email command endpoint input boundary', () => {
  it('accepts valid IDs, exact body Unicode and existing CN/HK destinations', () => {
    for (const to of ['+8613800138000', '13800138000', '+85223456789', '106900'])
      expect(emailCommandInputSchema.safeParse({ ...commandInput(), to, body: 'text\n短信 🙂' }).success).toBe(true);
  });
  it.each([
    { deviceId: 'dev-not-an-id' }, { simId: '' }, { to: '110' }, { to: '999' }, { to: '+12025550123' }, { to: '13800138000\n' },
    { body: 'x'.repeat(1001) }, { body: 'bad\0body' }, { body: '\ud800' }, { body: '\udfff' },
    { expiresInSec: 59 }, { expiresInSec: 601 }, { requestId: 'bad' }, { send: true },
  ])('rejects malformed command input before dependency invocation', async patch => {
    const f = fixture(); const response = await f.request('POST', '/api/email/command', { ...commandInput(), ...patch });
    expect(response.statusCode).toBe(400); expect(f.generate).not.toHaveBeenCalled();
  });
});
