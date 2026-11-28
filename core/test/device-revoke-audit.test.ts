import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { tokenHash } from '../src/auth/service.js';
import { createDeviceAdminOperations } from '../src/devices/admin-operations.js';
import { DeviceAdminRepository } from '../src/devices/admin-repo.js';
import { registerAudit } from '../src/http/audit.js';
import { createServer } from '../src/http/server.js';

const id = 'dev_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const actor = 'fixture-admin';
const bearer = 'fixture-session-revoke';
const ip = '192.0.2.8';
const initial = { device: 'active', credential: 'active', defaultDeviceId: id as string | null, audit: [] as unknown[][] };
type Options = { device?: 'missing'; session?: 'missing' | 'expired'; audit?: 'failed' | 'empty'; commit?: 'lost'; close?: 'failed'; loseAdmission?: boolean };

function fixture(options: Options = {}) {
  const history: string[] = [];
  let state = structuredClone(initial);
  const admission = vi.fn(() => {
    if (options.loseAdmission && history.includes('audit')) throw new Error('fixture ownership lost');
  });
  const connect = vi.fn(async () => {
    let draft = structuredClone(state);
    const emit = (label: string, rowCount = 0, rows: unknown[] = [], command?: string) => {
      history.push(label);
      return { rowCount, rows, command };
    };
    const query = async (sql: string, args: unknown[] = []) => {
      if (sql === 'BEGIN' || sql.startsWith('SET TRANSACTION') || sql.startsWith('SET LOCAL')) return emit(sql);
      if (sql === 'COMMIT') {
        state = draft;
        const result = emit('COMMIT', 0, [], 'COMMIT');
        if (options.commit === 'lost') throw new Error('fixture COMMIT reply lost');
        return result;
      }
      if (sql === 'ROLLBACK') {
        draft = structuredClone(state);
        return emit('ROLLBACK', 0, [], 'ROLLBACK');
      }
      if (sql.includes('FROM binding_code WHERE used_by_device=')) {
        expect(args).toEqual([id]); return emit('linked-code', 1, [{ code_hash: Buffer.alloc(32, 3) }]);
      }
      if (sql.includes('FROM binding_code WHERE code_hash=') && sql.endsWith('FOR UPDATE')) {
        expect(args).toEqual([Buffer.alloc(32, 3)]); return emit('lock-code', 1);
      }
      if (sql.includes('FROM device WHERE id=') && sql.endsWith('FOR UPDATE')) {
        expect(args).toEqual([id]);
        const rows = options.device === 'missing' ? [] : [{ revoked_at: draft.device === 'revoked' ? new Date(1) : null }];
        return emit('lock-device', rows.length, rows);
      }
      if (sql.includes('FROM device_credential') && sql.endsWith('ORDER BY token_hash FOR UPDATE')) {
        expect(args).toEqual([id]); return emit('lock-credential', 1);
      }
      if (sql.startsWith('SELECT pg_advisory_xact_lock')) return emit('lock-settings');
      if (sql.startsWith('SELECT 1 FROM admin_session')) {
        expect(args).toEqual([tokenHash(bearer), actor]);
        if (sql.endsWith('FOR SHARE')) return emit('lock-session', options.session === 'missing' ? 0 : 1);
        expect(sql).toContain('expires_at>clock_timestamp()');
        return emit('check-session-expiry', options.session === 'expired' ? 0 : 1);
      }
      if (sql.startsWith('UPDATE device SET revoked_at=')) {
        expect(args).toEqual([id]); draft.device = 'revoked'; return emit('write-device', 1);
      }
      if (sql.startsWith('UPDATE device_credential SET revoked_at=')) {
        expect(args).toEqual([id]); draft.credential = 'revoked'; return emit('write-credential', 1);
      }
      if (sql.startsWith('UPDATE setting SET value=')) {
        expect(args).toEqual([id]); draft.defaultDeviceId = null; return emit('clear-default', 1);
      }
      if (sql.startsWith('INSERT INTO audit_log')) {
        expect(sql).toContain("'device.revoke','device'");
        expect(args).toEqual([expect.stringMatching(/^aud_[0-7][0-9A-HJKMNP-TV-Z]{25}$/), id, actor, ip]);
        if (options.audit === 'failed') { emit('audit'); throw new Error('fixture audit write failed'); }
        if (options.audit === 'empty') return emit('audit');
        draft.audit.push(args);
        return emit('audit', 1);
      }
      throw new Error('Unexpected revocation fixture SQL');
    };
    return { query, release() {} };
  });
  const repo = new DeviceAdminRepository({ connect } as unknown as pg.Pool);
  const session = vi.fn(() => { if (options.close === 'failed') throw new Error('fixture socket failure'); });
  const media = vi.fn();
  const ops = createDeviceAdminOperations({
    update: async () => false,
    revoke: (target, authority) => repo.revoke(target, authority, admission),
    get: async () => null, revokeSession: session, revokeMedia: media,
  });
  const app = createServer({
    login: async () => null, authenticate: async token => token === bearer ? actor : null, admin: async () => null,
    logout: async () => {}, changePassword: async () => false, setLocale: async () => {}, health: async () => true,
    createCode: async () => ({ code: '000000', expiresAt: 0 }), bind: async () => ({ error: 'BINDING_INVALID' }),
    publicHost: 'fixture.invalid', port: 1, getSettings: async () => ({}), listChannels: async () => [],
    listCalls: async () => ({ data: [], nextCursor: null }), listSms: async () => ({ data: [], nextCursor: null }),
    listThreads: async () => ({ data: [], nextCursor: null }), createSms: async () => null,
    listDevices: async () => ({ data: [], nextCursor: null }), deviceDetail: async () => null,
    probeDevice: async () => 'ok', updateDevice: ops.updateDevice, revokeDevice: ops.revokeDevice,
    reviewSim: async () => null, setSimNumber: async () => null,
  });
  const legacyAudit = vi.fn(async () => {});
  registerAudit(app, legacyAudit, vi.fn());
  let responded = () => {};
  app.addHook('onResponse', async () => { responded(); });
  async function remove(auth = true) {
    const done = new Promise<void>(resolve => { responded = resolve; });
    const response = await app.inject({ method: 'DELETE', url: '/api/devices/' + id, remoteAddress: ip,
      headers: auth ? { authorization: 'Bearer ' + bearer } : {} });
    await done;
    return response;
  }
  return { app, remove, history, connect, session, media, legacyAudit, admission, read: () => state };
}

describe('transaction-bound administrative device revoke (synthetic)', () => {
  it('requires auth and commits exactly one sanitized audit after the original locks', async () => {
    const f = fixture();
    try {
      expect((await f.remove(false)).statusCode).toBe(401);
      expect(f.connect).not.toHaveBeenCalled();
      const response = await f.remove();
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ data: {} });
      expect(f.history).toEqual(['BEGIN','SET TRANSACTION ISOLATION LEVEL READ COMMITTED','SET LOCAL synchronous_commit = on',
        'linked-code','lock-code','lock-device','linked-code','lock-credential','lock-settings','lock-session','check-session-expiry',
        'write-device','write-credential','clear-default','audit','COMMIT']);
      expect(f.admission).toHaveBeenCalledTimes(2);
      expect(f.read()).toMatchObject({ device: 'revoked', credential: 'revoked', defaultDeviceId: null });
      expect(f.session).toHaveBeenCalledWith(id, 4010);
      expect(f.media).toHaveBeenCalledWith(id);
      expect((await f.remove()).statusCode).toBe(404);
      expect(f.read().audit).toHaveLength(1);
      expect(f.legacyAudit).not.toHaveBeenCalled();
    } finally { await f.app.close(); }
  });

  const preCommitFailures: Options[] = [{ session: 'missing' }, { session: 'expired' }, { audit: 'failed' }, { audit: 'empty' }, { loseAdmission: true }];
  it.each(preCommitFailures)(
    'does not revoke, audit or tear down on a known pre-commit failure %j', async options => {
      const f = fixture(options);
      try {
        const response = await f.remove();
        expect(response.statusCode).toBe(options.session ? 401 : 500);
        expect(f.history.at(-1)).toBe('ROLLBACK');
        if (options.session) expect(f.history).not.toContain('write-device');
        expect(f.read()).toEqual(initial);
        expect(f.session).not.toHaveBeenCalled(); expect(f.media).not.toHaveBeenCalled();
        expect(f.legacyAudit).not.toHaveBeenCalled();
      } finally { await f.app.close(); }
    });

  it('never replays a lost COMMIT; returns uncertainty and fences the original handles', async () => {
    const f = fixture({ commit: 'lost' });
    try {
      const response = await f.remove();
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe('TIMEOUT_UNKNOWN');
      expect(f.history.slice(-2)).toEqual(['COMMIT','ROLLBACK']);
      expect(f.connect).toHaveBeenCalledTimes(1);
      expect(f.history.filter(label => label === 'write-device')).toHaveLength(1);
      expect(f.read().audit).toHaveLength(1);
      expect(f.session).toHaveBeenCalledTimes(1);
      expect(f.session).toHaveBeenCalledWith(id, 4010);
      expect(f.media).toHaveBeenCalledTimes(1);
      expect(f.media).toHaveBeenCalledWith(id);
      expect(f.legacyAudit).not.toHaveBeenCalled();
    } finally { await f.app.close(); }
  });

  it('does not convert unconfirmed close into success or duplicate audit on a later read of the revoked row', async () => {
    const f = fixture({ close: 'failed' });
    try {
      const first = await f.remove();
      const second = await f.remove();
      for (const res of [first, second]) {
        expect(res.statusCode).toBe(503);
        expect(res.json().error.code).toBe('TIMEOUT_UNKNOWN');
      }
      expect(f.read().audit).toHaveLength(1);
      expect(f.session).toHaveBeenCalledTimes(1);
      expect(f.media).toHaveBeenCalledTimes(1);
    } finally { await f.app.close(); }
  });

  it('does not disconnect or audit a missing target', async () => {
    const f = fixture({ device: 'missing' });
    try {
      expect((await f.remove()).statusCode).toBe(404);
      expect(f.history).not.toContain('audit');
      expect(f.session).not.toHaveBeenCalled(); expect(f.media).not.toHaveBeenCalled();
    } finally { await f.app.close(); }
  });
});
