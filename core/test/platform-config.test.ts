import Fastify from 'fastify';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registerPlatformConfig } from '../src/channels/platform-config-routes.js';
import { loadConfig } from '../src/config/load.js';
import { mergePlatformOverlay, readPlatformOverlay } from '../src/config/platforms.js';

const mainToml = `[server]
host = "127.0.0.1"
port = 47862
public_host = "sip.example.test"
[database]
host = "127.0.0.1"
port = 47861
database = "db"
user = "u"
password = "p"
[paths]
assets = "/a"
web = "/w"
run = "/r"
[adapters.qq]
enabled = false
socket = "/r/qq.sock"
[adapters.telegram]
enabled = false
socket = "/r/tg.sock"
api_id = 0
api_hash = ""
[test]
probe_api = false
probe_answer_inbound = false
`;
const headers = { authorization: 'Bearer ok' };
const full = { telegram: { enabled: true, apiId: 12345, apiHash: 'fixture-hash', accountId: 777,
  textEnabled: true, smsCommandsEnabled: true, smsForwardEnabled: true, alertPushEnabled: false }, qq: { enabled: true } };

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'voipgw-platform-'));
  const main = join(dir, 'config.toml');
  await writeFile(main, mainToml, { mode: 0o600 });
  const onSaved = vi.fn();
  const app = Fastify();
  registerPlatformConfig(app, { authenticate: async token => token === 'ok' ? 'adm' : null, mainConfigPath: main, onSaved });
  return { dir, main, app, onSaved };
}

describe('platform account configuration (D10)', () => {
  it('requires authentication and starts with nothing configured', async () => {
    const f = await setup();
    expect((await f.app.inject({ method: 'GET', url: '/api/platform-config' })).statusCode).toBe(401);
    const res = await f.app.inject({ method: 'GET', url: '/api/platform-config', headers });
    expect(res.json().data).toEqual({ telegram: { enabled: false, apiId: null, apiHashSet: false, accountId: null,
      textEnabled: false, smsCommandsEnabled: false, smsForwardEnabled: false, alertPushEnabled: false }, qq: { enabled: false, smsCommandsEnabled: false, smsForwardEnabled: false } });
  });

  it('writes an owner-only overlay, never returns the hash, keeps it when omitted, and restarts', async () => {
    const f = await setup();
    const saved = await f.app.inject({ method: 'PUT', url: '/api/platform-config', headers, payload: full });
    expect(saved.statusCode).toBe(200);
    expect(JSON.stringify(saved.json())).not.toContain('fixture-hash');
    expect(saved.json().data.telegram).toMatchObject({ apiHashSet: true, accountId: 777, smsForwardEnabled: true });
    expect(f.onSaved).toHaveBeenCalledOnce();
    const overlay = join(f.dir, 'platforms.toml');
    if (process.platform !== 'win32') expect((await stat(overlay)).mode & 0o777).toBe(0o600);
    expect((await stat(join(f.dir, 'telegram-session'))).isDirectory()).toBe(true);
    const again = await f.app.inject({ method: 'PUT', url: '/api/platform-config', headers,
      payload: { ...full, telegram: { ...full.telegram, apiHash: '' } } });
    expect(again.statusCode).toBe(200);
    expect(await readFile(overlay, 'utf8')).toContain('api_hash = "fixture-hash"');
    const config = await loadConfig(f.main);
    expect(config.adapters.telegram).toMatchObject({ enabled: true, api_id: 12345, session_mode: 'persistent',
      account_id: 777, text_enabled: true, sms_commands_enabled: true, socket: '/r/tg.sock' });
    expect(config.adapters.qq).toEqual({ enabled: true, socket: '/r/qq.sock' });
  });

  it('rejects features without the text session, credentials or account ID', async () => {
    const f = await setup();
    for (const telegram of [
      { ...full.telegram, textEnabled: false },
      { ...full.telegram, apiId: null },
      { ...full.telegram, accountId: null },
    ]) {
      const res = await f.app.inject({ method: 'PUT', url: '/api/platform-config', headers, payload: { ...full, telegram } });
      expect(res.statusCode).toBe(400);
    }
    expect(f.onSaved).not.toHaveBeenCalled();
    expect((await f.app.inject({ method: 'PUT', url: '/api/platform-config', headers, payload: { ...full, extra: 1 } })).statusCode).toBe(400);
  });

  it('overlays only adapter account keys and keeps sockets from the main file', async () => {
    const f = await setup();
    await writeFile(join(f.dir, 'platforms.toml'), '[adapters.telegram]\nsocket = "/evil"\nenabled = true\n[server]\nport = 1\n');
    const merged = mergePlatformOverlay({ adapters: { telegram: { socket: '/r/tg.sock', enabled: false } }, server: { port: 2 } },
      await readPlatformOverlay(join(f.dir, 'platforms.toml'))) as { adapters: { telegram: Record<string, unknown> }; server: unknown };
    expect(merged.adapters.telegram).toEqual({ socket: '/r/tg.sock', enabled: true });
    expect(merged.server).toEqual({ port: 2 });
  });
});
