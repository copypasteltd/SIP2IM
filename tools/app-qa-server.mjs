/**
 * Synthetic, loopback-only device fixture for native App QA. It never sends a device command and never
 * connects to production. Run: node tools/app-qa-server.mjs ; adb reverse tcp:41791 tcp:41791
 * Bind only the isolated -PuiPreview=true install to http://127.0.0.1:41791 with code 482917.
 * Fixture numbers use the reserved NANP 555-01xx range. State and credentials are in memory only.
 */
import http from 'node:http';
import { WebSocketServer } from '../core/node_modules/ws/wrapper.mjs';
import { randomBytes } from 'node:crypto';
const deviceId = 'dev_00000000000000000000000001';
const sessions = new Set();
const noStore = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const now = () => Date.now();
const server = http.createServer(async (req, res) => {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (req.method === 'POST' && req.url === '/api/device/bind-v2') {
    let body = '';
    for await (const b of req) { body += b; if (body.length > 8192) { res.writeHead(413, noStore); res.end('{}'); return; } }
    let input; try { input = JSON.parse(body); } catch { res.writeHead(400, noStore); res.end('{}'); return; }
    if (!token || input.code !== '482917' || input.protocolVersion !== 2 || typeof input.attemptId !== 'string') {
      res.writeHead(400, noStore); res.end('{}'); return;
    }
    sessions.add(token);
    res.writeHead(200, noStore);
    res.end(JSON.stringify({ data: { protocolVersion: 2, attemptId: input.attemptId, deviceId } })); return;
  }
  if (req.url?.startsWith('/api/device/overview')) {
    if (!sessions.has(token)) { res.writeHead(401, noStore); res.end('{}'); return; }
    const at = now();
    res.writeHead(200, noStore);
    res.end(JSON.stringify({ data: {
      deviceName: 'Studio handset', today: { smsIn: 12, smsOut: 8, calls: 5 },
      sms: [
        { peer: '+12025550144', direction: 'in', preview: 'SIP2IM synthetic SMS preview', occurredAt: at - 180000 },
        { peer: '+12025550151', direction: 'out', preview: 'Native UI fixture. No SMS was sent.', occurredAt: at - 360000 },
      ],
      calls: [
        { peer: '+12025550151', kind: 'platform_out', platform: 'sip', state: 'ended', startedAt: at - 360000, answeredAt: at - 350000, endedAt: at - 193000 },
        { peer: '+12025550144', kind: 'platform_in', platform: 'qq', state: 'ended', startedAt: at - 720000, answeredAt: null, endedAt: at - 690000 },
        { peer: '+12025550133', kind: 'platform_in', platform: 'sip', state: 'bridged', startedAt: at - 60000, answeredAt: at - 50000, endedAt: null },
      ],
    } })); return;
  }
  res.writeHead(404, noStore); res.end('{}');
});
const wss = new WebSocketServer({ server, path: '/ws/device' });
const cmdId = () => 'cmd_' + ('0' + randomBytes(25).toString('hex').slice(0,25).toUpperCase().replace(/[ILOU]/g,'A'));
wss.on('connection', ws => {
  let ready = false;
  ws.on('message', data => {
    let msg; try { msg = JSON.parse(String(data)); } catch { return; }
    if (!ready) {
      if (msg.type !== 'hello' || !sessions.has(msg.payload?.token)) { ws.close(4003); return; }
      ready = true;
      ws.send(JSON.stringify({ v: 1, type: 'hello.ok', id: cmdId(), ts: now(), payload: { deviceId, serverTime: now(), config: { heartbeatSec: 10, locale: 'zh-CN' } } })); return;
    }
    if (typeof msg.id === 'string') ws.send(JSON.stringify({ v: 1, type: 'ack', id: cmdId(), ts: now(), payload: { refId: msg.id, ok: true, error: null } }));
  });
});
server.listen(41791, '127.0.0.1');
function stop() { for (const ws of wss.clients) ws.terminate(); wss.close(); server.close(); }
process.on('SIGTERM', stop); process.on('SIGINT', stop);
