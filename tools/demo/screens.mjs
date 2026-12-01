// Captures README screenshots of the admin console from the synthetic demo (no real data).
// Usage: node tools/demo/screens.mjs <chrome-or-edge executable> [output dir, default docs/media/admin]
// Start the demo first: npm --prefix web run build --workspaces=false && node tools/demo/server.mjs
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'http://127.0.0.1:41730';
const width = 1440, height = 900;
const [browserPath, outArg = 'docs/media/admin'] = process.argv.slice(2);
if (!browserPath) throw new Error('Usage: node tools/demo/screens.mjs <chrome-or-edge executable> [output dir]');
const out = resolve(root, outArg);
await mkdir(out, { recursive: true });
const page = await fetch(origin + '/', { signal: AbortSignal.timeout(3000) });
if (!(await page.text()).includes('voip-demo-banner')) throw new Error('Refusing to capture a non-demo application');

const work = await mkdtemp(join(tmpdir(), 'sip2im-screens-'));
const child = spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + work,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--no-proxy-server', '--lang=zh-CN',
  '--hide-scrollbars', '--window-size=' + width + ',' + height, 'about:blank'], { stdio: 'ignore', windowsHide: true });

async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out: ' + label); await delay(100); }
}
const raw = await until(async () => { try { return await readFile(join(work, 'DevToolsActivePort'), 'utf8'); } catch { return null; } }, 'browser start');
const [port, path] = raw.trim().split(/\r?\n/);
const socket = new WebSocket('ws://127.0.0.1:' + port + path);
await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Error('CDP connect failed')); });
let next = 0; const pending = new Map();
socket.onmessage = e => { const m = JSON.parse(String(e.data)); const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.no(new Error(m.error.message)) : p.ok(m.result); };
const cdp = (method, params = {}, sessionId) => new Promise((ok, no) => { const id = ++next; pending.set(id, { ok, no }); socket.send(JSON.stringify({ id, method, params, sessionId })); });
const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
const send = (m, p) => cdp(m, p, sessionId);
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const evaluate = async (fn, ...args) => { const r = await send('Runtime.evaluate', { expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
const go = async url => { await send('Page.navigate', { url: origin + url }); await delay(400); };
const settle = async () => { await until(() => evaluate(() => !document.querySelector('[role=status][aria-label], .skeleton') && document.readyState === 'complete'), 'settle').catch(() => {}); await delay(900); };
const hideBanner = () => evaluate(() => { const b = document.getElementById('voip-demo-banner'); if (b) b.remove(); document.body.style.paddingTop = '0'; return true; });
let view = { width, height };
async function viewport(w, h, mobile) {
  view = { width: w, height: h };
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
}
async function shot(name) {
  await hideBanner(); await delay(200);
  const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: view.width, height: view.height, scale: 1 } });
  await writeFile(join(out, name + '.png'), Buffer.from(data, 'base64'));
  console.log('saved', name);
}
const clickText = (selector, text) => until(() => evaluate((sel, t) => { const el = [...document.querySelectorAll(sel)].find(n => (n.textContent ?? '').trim() === t); if (!el) return false; el.click(); return true; }, selector, text), 'click ' + text);
async function type(selector, value) {
  await until(() => evaluate(sel => { const el = document.querySelector(sel); if (!el) return false; el.focus(); el.select?.(); return true; }, selector), 'focus ' + selector);
  await send('Input.insertText', { text: value });
}

async function signIn(theme) {
  await go('/login');
  await evaluate(t => { localStorage.clear(); localStorage.setItem('voip.theme', t); return true; }, theme);
  await go('/login'); await settle();
}
async function submitLogin() {
  await type('input[autocomplete=username]', 'demo');
  await type('input[autocomplete=current-password]', 'demo');
  await evaluate(() => { document.querySelector('form').requestSubmit(); return true; });
  await until(() => evaluate(() => location.pathname !== '/login'), 'login');
}

try {
  const only = process.env.SCREENS_ONLY;
  for (const theme of only === 'mobile' ? [] : ['dark', 'light']) {
    await viewport(width, height, false);
    await signIn(theme);
    await shot(theme + '-login');
    await submitLogin();
    const pages = [['dashboard', '/dashboard'], ['devices', '/devices'], ['sms', '/sms'], ['calls', '/calls'], ['channels', '/channels'], ['alerts', '/alerts'], ['settings', '/settings']];
    for (const [name, url] of pages) { await go(url); await settle(); await shot(theme + '-' + name); }
    await go('/devices'); await settle();
    const detail = await evaluate(() => { const a = [...document.querySelectorAll('main a[href^="/devices/"]')][0]; return a ? a.getAttribute('href') : null; });
    if (detail) { await go(detail); await settle(); await shot(theme + '-device-detail'); }
    await go('/sms'); await settle();
    const thread = await evaluate(() => { const a = document.querySelector('.thread-list a'); return a ? a.getAttribute('href') : null; });
    if (thread) { await go(thread); await settle(); await shot(theme + '-sms-thread'); }
    await go('/access'); await settle(); await shot(theme + '-access-accounts');
    for (const [tab, name] of [['调用记录', 'access-records'], ['录音管理', 'access-recordings'], ['来电分配', 'access-routes'], ['接入信息', 'access-info']]) {
      await clickText('[role=tab]', tab); await settle(); await shot(theme + '-' + name);
    }
    await go('/dashboard'); await settle();
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 });
    await delay(600); await shot(theme + '-palette');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
  // Russian interface: switch the header language select like a user would.
  if (only !== 'mobile') {
    await viewport(width, height, false);
    await signIn('dark');
    await submitLogin();
    await evaluate(() => {
      const select = document.querySelector('.topbar-locale select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'ru');
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    });
    await until(() => evaluate(() => document.documentElement.lang === 'ru'), 'russian');
    for (const [name, url] of [['dashboard', '/dashboard'], ['channels', '/channels'], ['settings', '/settings']]) { await go(url); await settle(); await shot('ru-dark-' + name); }
    await evaluate(() => {
      const select = document.querySelector('.topbar-locale select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'zh-CN');
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    });
    await until(() => evaluate(() => document.documentElement.lang === 'zh-CN'), 'chinese again');
  }
  for (const theme of only === 'desktop' ? [] : ['dark', 'light']) {
    await viewport(390, 844, true);
    await signIn(theme);
    await shot('mobile-' + theme + '-login');
    await submitLogin();
    for (const [name, url] of [['dashboard', '/dashboard'], ['sms', '/sms'], ['access', '/access'], ['settings', '/settings']]) { await go(url); await settle(); await shot('mobile-' + theme + '-' + name); }
    await go('/devices'); await settle();
    const detail = await evaluate(() => { const a = document.querySelector('main a[href^="/devices/"]'); return a ? a.getAttribute('href') : null; });
    if (detail) { await go(detail); await settle(); await shot('mobile-' + theme + '-device-detail'); }
    await go('/dashboard'); await settle();
    await evaluate(() => { document.querySelector('.sidebar-nav-toggle')?.click(); return true; }); await delay(400);
    await shot('mobile-' + theme + '-navigation');
  }
} finally {
  socket.close(); child.kill(); await delay(500);
  await rm(work, { recursive: true, force: true }).catch(() => {});
}
