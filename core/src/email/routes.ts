import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { normalizeNumber } from '../sms/create.js';
import { EmailConfigConflict, EmailConfigInvalid, EmailConfigUnauthorized, EmailConfigUnknown,
  emailRevisionSchema, emailSaveSchema, type EmailConfigStore } from './config.js';
import type { EmailCapture, EmailHealth, GeneratedEmailCommand } from './types.js';

function validBody(value: string): boolean {
  if (value.includes('\0')) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
const id = (prefix: string) => z.string().length(30).regex(new RegExp('^' + prefix + '_[0-7][0-9A-HJKMNP-TV-Z]{25}$'));
export const emailCommandInputSchema = z.object({
  deviceId: id('dev'), simId: id('sim'),
  to: z.string().min(3).max(64).refine(value => !/[\x00-\x1f\x7f]/.test(value) && normalizeNumber(value) !== null),
  body: z.string().min(1).max(1000).refine(validBody),
  requestId: z.string().uuid().optional(), expiresInSec: z.number().int().min(60).max(600).optional(),
}).strict();
export type EmailCommandInput = z.infer<typeof emailCommandInputSchema>;
export interface EmailRouteDependencies {
  authenticate(token: string): Promise<string | null>;
  assertAdmission(): void;
  generate(input: EmailCommandInput, capture: EmailCapture): Promise<GeneratedEmailCommand>;
  check(capture: EmailCapture): Promise<EmailHealth>;
}
const checkInputSchema = z.object({ expectedRevision: emailRevisionSchema }).strict();
const errorBody = (code: string) => ({ error: { code, message: code, details: null } });
const deny = (reply: FastifyReply, status: number, code: string) => reply.code(status).send(errorBody(code));
const runtimeErrors: Readonly<Record<string, number>> = Object.freeze({
  EMAIL_DISABLED: 409, EMAIL_CONFIG_CONFLICT: 409, EMAIL_BASELINE_REQUIRED: 409,
  EMAIL_COMMAND_REJECTED: 400, EMAIL_NOT_CONFIGURED: 409,
});
function respondError(reply: FastifyReply, error: unknown): unknown {
  if (error instanceof EmailConfigUnauthorized) return deny(reply, 401, 'UNAUTHORIZED');
  if (error instanceof EmailConfigUnknown) return deny(reply, 503, 'EMAIL_CONFIG_UNKNOWN');
  if (error instanceof EmailConfigConflict) return deny(reply, 409, 'EMAIL_CONFIG_CONFLICT');
  if (error instanceof EmailConfigInvalid) return deny(reply, 400, 'EMAIL_CONFIG_INVALID');
  try {
    // Only this fixed allowlist is copied, never arbitrary messages, causes, SQL, or credentials.
    if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
      const code = error.code;
      if (Object.hasOwn(runtimeErrors, code)) return deny(reply, runtimeErrors[code]!, code);
    }
  } catch { /* Hostile exception getters remain opaque. */ }
  return deny(reply, 500, 'INTERNAL_ERROR');
}
function bearer(request: FastifyRequest): string | null {
  const authorization = request.headers.authorization;
  let count = 0;
  for (let i = 0; i < request.raw.rawHeaders.length; i += 2)
    if (request.raw.rawHeaders[i]?.toLowerCase() === 'authorization') count++;
  if (count !== 1 || typeof authorization !== 'string' || authorization.length > 4096) return null;
  return /^Bearer ([^\s]+)$/.exec(authorization)?.[1] ?? null;
}

/** The only generated message is an explicit response to the authenticated administrator. */
export function registerEmailRoutes(app: FastifyInstance, store: EmailConfigStore, deps: EmailRouteDependencies): void {
  type Session = { actor: string; token: string };
  const admit = () => { try { deps.assertAdmission(); } catch { throw new EmailConfigUnknown(); } };
  const authenticate = async (request: FastifyRequest): Promise<Session> => {
    const token = bearer(request);
    if (!token) throw new EmailConfigUnauthorized();
    const actor = await deps.authenticate(token);
    if (!actor) throw new EmailConfigUnauthorized();
    admit();
    return { actor, token };
  };
  const recheck = async (session: Session, capture?: EmailCapture) => {
    if (await deps.authenticate(session.token) !== session.actor) throw new EmailConfigUnauthorized();
    admit();
    capture?.assertCurrent();
  };
  const current = () => {
    const capture = store.capture();
    if (!capture) throw new EmailConfigUnknown();
    capture.assertCurrent();
    return capture;
  };
  // Route-local error handling also sanitizes malformed JSON before the handler runs.
  const routeOptions = {
    bodyLimit: 65_536,
    onRequest: async (_request: FastifyRequest, reply: FastifyReply) => { reply.header('Cache-Control', 'no-store'); },
    errorHandler: (_error: unknown, _request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
      return deny(reply, 400, 'EMAIL_CONFIG_INVALID');
    },
  };
  const handle = (execute: (request: FastifyRequest, session: Session) => Promise<unknown>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
      try { return { data: await execute(request, await authenticate(request)) }; }
      catch (error) { return respondError(reply, error); }
    };

  app.get('/api/email', routeOptions, handle(async (_request, session) => {
    const capture = current();
    const view = await store.read();
    await recheck(session, capture);
    return view;
  }));
  app.put('/api/email', routeOptions, handle(async (request, session) => {
    const parsed = emailSaveSchema.safeParse(request.body);
    if (!parsed.success) throw new EmailConfigInvalid();
    await recheck(session);
    const view = await store.save(parsed.data, { actor: session.actor,
      tokenHash: createHash('sha256').update(session.token).digest() });
    const capture = current();
    if (view.revision !== capture.scope.revision || view.scope.epoch !== capture.scope.epoch) throw new EmailConfigConflict();
    await recheck(session, capture);
    return view;
  }));
  app.post('/api/email/command', routeOptions, handle(async (request, session) => {
    const parsed = emailCommandInputSchema.safeParse(request.body);
    if (!parsed.success) throw new EmailConfigInvalid();
    const capture = current();
    await recheck(session, capture);
    const command = await deps.generate(parsed.data, capture);
    await recheck(session, capture);
    // No task creation, sending, or event broadcast exists in this route.
    return command;
  }));
  app.post('/api/email/check', routeOptions, handle(async (request, session) => {
    const parsed = checkInputSchema.safeParse(request.body);
    if (!parsed.success) throw new EmailConfigInvalid();
    const capture = current();
    if (parsed.data.expectedRevision !== capture.scope.revision) throw new EmailConfigConflict();
    await recheck(session, capture);
    await deps.check(capture);
    await recheck(session, capture);
    const view = await store.read();
    await recheck(session, capture);
    return view;
  }));
}
