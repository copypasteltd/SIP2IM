import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emailApi, readEmailForwardProjection, readEmailReadback, type EmailReadback } from '../../api/email';
import type { EmailReadback as FrozenReadback, EmailForwardProjection as FrozenForwardProjection } from '../../../../core/src/email/types';
import type { EmailForwardProjection } from '../../api/email';
import { useSession } from '../../stores/session';
import { emailFixture, signedFixture } from './fixtures.test-support';

// Compile-only mutual contract checks do not add a runtime dependency on Core.
const freezeReadback = (value: EmailReadback): FrozenReadback => value;
const freezeProjection = (value: EmailForwardProjection): FrozenForwardProjection => value;
beforeEach(() => { useSession.getState().setSession({ token: 'synthetic-email-api', username: 'fixture', expiresAt: Date.now() + 60_000 }); });
afterEach(() => { vi.unstubAllGlobals(); useSession.getState().setSession(null); });
it('matches the frozen public contracts and strips every unexpected response field', () => {
  const input = { ...emailFixture(), rawMail: 'private-mail', secrets: { ...emailFixture().secrets, smtpPassword: 'private-password' } };
  const result = readEmailReadback(input);
  expect(freezeReadback(result)).toEqual(emailFixture());
  expect(JSON.stringify(result)).not.toMatch(/private|rawMail|smtpPassword"/);
  const value = { schemaVersion: 1, state: 'accepted', reason: 'UPSTREAM_ACCEPTED', stage: 'settled', settledAt: '2026-12-03T00:00:00.000Z', noRetry: true } as const;
  expect(freezeProjection(readEmailForwardProjection(value)!)).toEqual(value);
});
it.each([
  { schemaVersion: 2 }, { revision: 2 }, { health: { ...emailFixture().health, smtp: { state: 'delivered', reason: 'READY', observedAt: null } } },
  { config: { ...emailFixture().config, smtp: { ...emailFixture().config.smtp, security: 'plain' } } },
])('rejects incompatible configuration or health instead of assuming success (%o)', patch => {
  expect(() => readEmailReadback({ ...emailFixture(), ...patch })).toThrow('INVALID_RESPONSE');
});
it('reads no-store and transmits exact CAS and write-only secret patches', async () => {
  const fetcher = vi.fn(async () => Response.json({ data: emailFixture() })); vi.stubGlobal('fetch', fetcher);
  await emailApi.read(); await emailApi.save({ expectedRevision: 1, config: emailFixture().config, secrets: { smtpPassword: null, pop3Password: 'synthetic-replacement' } }); await emailApi.check(1);
  expect(fetcher.mock.calls).toHaveLength(3);
  const calls = fetcher.mock.calls as unknown as [string, RequestInit][];
  expect(calls.map(([url]) => url)).toEqual(['/api/email', '/api/email', '/api/email/check']);
  expect(calls.every(([, options]) => options.cache === 'no-store')).toBe(true);
  expect(JSON.parse(String(calls[1][1].body))).toEqual({ expectedRevision: 1, config: emailFixture().config, secrets: { smtpPassword: null, pop3Password: 'synthetic-replacement' } });
  expect(JSON.parse(String(calls[2][1].body))).toEqual({ expectedRevision: 1 });
});
it('generates only via the documented command endpoint and rejects extra or malformed body lines', async () => {
  const generated = signedFixture(), fetcher = vi.fn(async () => Response.json({ data: generated })); vi.stubGlobal('fetch', fetcher);
  const input = { deviceId: 'device-fixture', simId: 'sim-fixture', to: '10086', body: 'Synthetic SMS', expiresInSec: 300 };
  expect(await emailApi.command(input)).toEqual(generated);
  const [url, options] = (fetcher.mock.calls as unknown as [string, RequestInit][])[0];
  expect(url).toBe('/api/email/command'); expect(JSON.parse(String(options.body))).toEqual(input);
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...generated, body: generated.body + '\nextra' } }));
  await expect(emailApi.command(input)).rejects.toThrow('INVALID_RESPONSE');
});
it('treats absent history as unobserved, malformed states as unknown and never displays arbitrary reasons', () => {
  expect(readEmailForwardProjection(null)).toBeNull();
  expect(readEmailForwardProjection(undefined)).toBeNull();
  expect(readEmailForwardProjection({ schemaVersion: 1, state: 'accepted', noRetry: false })).toMatchObject({ state: 'unknown' });
  expect(readEmailForwardProjection({ schemaVersion: 1, state: 'accepted', noRetry: true, reason: 'auth_failed', stage: 'settled', settledAt: 'invalid' })).toMatchObject({ reason: null, settledAt: null });
});
it('retires late readback across a session version change and clears an active 401 session', async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(done => { resolve = done; })));
  const old = emailApi.read(); useSession.getState().setSession({ token: 'synthetic-new', username: 'other', expiresAt: Date.now() + 60_000 }); resolve(Response.json({ data: emailFixture() }));
  await expect(old).rejects.toThrow('SESSION_CHANGED');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 })));
  await expect(emailApi.read()).rejects.toThrow('UNAUTHORIZED'); expect(useSession.getState().session).toBeNull();
});
