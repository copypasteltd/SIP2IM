import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, relative, isAbsolute, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const types: Record<string,string> = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.png':'image/png', '.ico':'image/x-icon', '.svg':'image/svg+xml', '.webp':'image/webp', '.woff2':'font/woff2', '.woff':'font/woff' };
const spa = /^\/(?:login|setup|install-guide|dashboard|devices(?:\/[A-Za-z0-9_-]+)?|sms(?:\/[A-Za-z0-9_.~-]+)?|calls(?:\/[A-Za-z0-9_-]+)?|channels|email|access|settings|commands|alerts)?\/?$/;
const asset = /^(?:assets\/[A-Za-z0-9_.-]+|favicon(?:-\d+)?\.(?:png|ico)|apple-touch-icon\.png|sip2im-(?:mark|icon-\d+)\.png)$/;

/** Only built public assets. Config, secrets and arbitrary filesystem paths never become routes. */
export async function registerStaticWeb(app: FastifyInstance, directory: string, installed = true): Promise<void> {
  const root = await realpath(directory);
  const read = async (name: string) => {
    let physical: string;
    try { physical = await realpath(join(root,name)); } catch { return null; }
    const sub = relative(root,physical);
    if (!sub || sub === '..' || sub.startsWith('..'+sep) || isAbsolute(sub)) return null;
    const info = await stat(physical);
    if (!info.isFile() || info.size > 16*1024*1024) return null;
    return readFile(physical);
  };
  const index = await read('index.html');
  if (!index) throw new Error('Built Web index is unavailable');
  if (installed) app.get('/api/setup/status', async (_req,reply) => {
    reply.header('Cache-Control','no-store');
    return {data:{required:false,phase:'complete',tokenRequired:false}};
  });
  app.get('/*', async (req,reply) => {
    let pathname: string;
    try { pathname = new URL(req.raw.url ?? '/', 'http://local.invalid').pathname; } catch { return reply.code(400).send(); }
    let smsThread = false;
    if (/^\/sms\/[^/]+$/.test(pathname)) {
      try { const key = decodeURIComponent(pathname.slice(5)); smsThread = key.length > 0 && key.length <= 1024 && !/[\x00-\x1f\x7f\\]/.test(key); } catch { /* malformed percent encoding */ }
    }
    if (spa.test(pathname) || smsThread) {
      reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff');
      return reply.type(types['.html']!).send(index);
    }
    if (/%|\\|\0/.test(pathname)) return reply.code(404).send();
    const name=pathname.slice(1);
    if (!asset.test(name)) return reply.code(404).send();
    const bytes=await read(name);
    if (!bytes) return reply.code(404).send();
    reply.header('X-Content-Type-Options','nosniff').header('Cache-Control',name.startsWith('assets/')?'public, max-age=31536000, immutable':'no-cache');
    return reply.type(types[extname(name)] ?? 'application/octet-stream').send(bytes);
  });
}
