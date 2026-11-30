import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  describeOverlay, PlatformConfigInvalid, platformConfigPath, readPlatformOverlay, renderPlatformOverlay,
  telegramSessionDir, writePlatformOverlay,
} from '../config/platforms.js';

const error = (code: string, details: unknown = null) => ({ error: { code, message: code, details } });
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable();
const body = z.object({
  telegram: z.object({
    enabled: z.boolean(), apiId: id, apiHash: z.string().max(128).optional(), accountId: id,
    textEnabled: z.boolean(), smsCommandsEnabled: z.boolean(), smsForwardEnabled: z.boolean(), alertPushEnabled: z.boolean(),
  }).strict(),
  qq: z.object({ enabled: z.boolean(), smsCommandsEnabled: z.boolean().default(false), smsForwardEnabled: z.boolean().default(false) }).strict(),
}).strict();

export type PlatformConfigDeps = {
  authenticate(token: string): Promise<string | null>;
  mainConfigPath: string;
  /** Called after the overlay is durably written; the Core and adapters restart to apply it. */
  onSaved(): void;
};

/** Admin console editing of platform accounts (D10). Secrets are write-only. */
export function registerPlatformConfig(app: FastifyInstance, deps: PlatformConfigDeps): void {
  const path = platformConfigPath(deps.mainConfigPath);
  const authorized = async (header?: string) => {
    const token = /^Bearer (.+)$/.exec(header ?? '')?.[1];
    return token ? await deps.authenticate(token) : null;
  };
  app.get('/api/platform-config', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    return { data: describeOverlay(await readPlatformOverlay(path)) };
  });
  app.put('/api/platform-config', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(error('BAD_REQUEST'));
    const sessionDir = telegramSessionDir(deps.mainConfigPath);
    let text: string;
    try { text = renderPlatformOverlay(parsed.data, await readPlatformOverlay(path), sessionDir); }
    catch (cause) {
      if (cause instanceof PlatformConfigInvalid) return reply.code(400).send(error('BAD_REQUEST', { field: cause.message }));
      throw cause;
    }
    await writePlatformOverlay(path, text, sessionDir);
    reply.raw.once('finish', () => deps.onSaved());
    return { data: { ...describeOverlay(await readPlatformOverlay(path)), restarting: true } };
  });
}
