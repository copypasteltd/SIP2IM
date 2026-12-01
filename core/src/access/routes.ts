import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AccessError, accountCreateSchema, accountPatchSchema, accountUsable, settingsPatchSchema,
  type AccessRepository, type CredentialKind,
} from './repo.js';
import type { AccessSessions } from './sessions.js';
import { recordQuerySchema, toCsv, type ApiCallRecords } from './records.js';

export interface AccessInfo {
  host: string; smppPort: number; sipPort: number; rtpStart: number; rtpEnd: number; realm: string;
  smppEnabled: boolean; sipEnabled: boolean;
}
export interface AccessRouteDeps {
  authenticate(token: string): Promise<string | null>;
  repo: AccessRepository;
  sessions: AccessSessions;
  records: ApiCallRecords;
  info: AccessInfo;
  /** Called after any account, credential or route change (SIP configuration sync, session enforcement). */
  onChanged?(): void;
  /** In-memory media diagnostics of live and recent calls. */
  diagnostics?(): Promise<unknown>;
}

const error = (code: string) => ({ error: { code, message: code, details: null } });
const accountId = z.string().regex(/^acc_[0-9A-HJKMNP-TV-Z]{26}$/);
const simId = z.string().regex(/^sim_[0-9A-HJKMNP-TV-Z]{26}$/);
const kind = z.enum(['smpp', 'sip']);
const statusFor: Record<AccessError['code'], number> = { NOT_FOUND: 404, NAME_TAKEN: 409, LOGIN_TAKEN: 409, BAD_REQUEST: 400 };

/** Admin console management of external SIP / SMPP access (docs/20261201 §5). */
export function registerAccessRoutes(app: FastifyInstance, deps: AccessRouteDeps): void {
  const changed = async () => {
    const accounts = await deps.repo.list();
    const usable = new Set(accounts.filter(a => accountUsable(a)).map(a => a.id));
    deps.sessions.enforce(id => usable.has(id));
    deps.onChanged?.();
  };
  const guard = (handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token || !await deps.authenticate(token)) return reply.code(401).send(error('UNAUTHORIZED'));
    try { return await handler(req, reply); }
    catch (e) {
      if (e instanceof AccessError) return reply.code(statusFor[e.code]).send(error(e.code));
      throw e;
    }
  };
  const param = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new AccessError('BAD_REQUEST');
    return parsed.data;
  };
  const params = (req: FastifyRequest) => req.params as Record<string, string>;

  app.get('/api/access/info', guard(async () => ({ data: deps.info })));
  app.get('/api/access/accounts', guard(async () => ({ data: await deps.repo.list() })));
  app.post('/api/access/accounts', guard(async (req, reply) => {
    const account = await deps.repo.create(param(accountCreateSchema, req.body));
    await changed();
    return reply.code(201).send({ data: account });
  }));
  app.get('/api/access/accounts/:id', guard(async req => {
    const account = await deps.repo.get(param(accountId, params(req).id));
    if (!account) throw new AccessError('NOT_FOUND');
    return { data: account };
  }));
  app.patch('/api/access/accounts/:id', guard(async req => {
    const account = await deps.repo.update(param(accountId, params(req).id), param(accountPatchSchema, req.body));
    await changed();
    return { data: account };
  }));
  app.delete('/api/access/accounts/:id', guard(async req => {
    if (!await deps.repo.remove(param(accountId, params(req).id))) throw new AccessError('NOT_FOUND');
    await changed();
    return { data: { deleted: true } };
  }));
  app.post('/api/access/accounts/:id/credentials/:kind/reset', guard(async req => {
    const body = param(z.object({ login: z.string().optional() }).strict().optional(), req.body ?? undefined);
    const credential = await deps.repo.resetCredential(param(accountId, params(req).id), param(kind, params(req).kind) as CredentialKind,
      deps.info.realm, body?.login);
    // Existing sessions keep running until they reconnect; the old secret no longer authenticates.
    await changed();
    return { data: credential };
  }));
  app.delete('/api/access/accounts/:id/credentials/:kind', guard(async req => {
    const id = param(accountId, params(req).id), k = param(kind, params(req).kind) as CredentialKind;
    if (!await deps.repo.revokeCredential(id, k)) throw new AccessError('NOT_FOUND');
    for (const s of deps.sessions.list()) if (s.accountId === id && s.protocol === k) deps.sessions.kick(s.id);
    await changed();
    return { data: { revoked: true } };
  }));
  app.get('/api/access/sessions', guard(async () => ({ data: deps.sessions.list() })));
  app.post('/api/access/sessions/:id/kick', guard(async req => {
    if (!deps.sessions.kick(param(z.string().max(40), params(req).id))) throw new AccessError('NOT_FOUND');
    return { data: { kicked: true } };
  }));
  app.get('/api/access/routes', guard(async () => ({ data: await deps.repo.routes() })));
  app.put('/api/access/routes/:simId', guard(async req => {
    const body = param(z.object({ callTargetAccountId: accountId.nullable() }).strict(), req.body);
    await deps.repo.setRoute(param(simId, params(req).simId), body.callTargetAccountId);
    await changed();
    return { data: await deps.repo.routes() };
  }));
  app.get('/api/access/records', guard(async req => {
    try { return await deps.records.list(param(recordQuerySchema, req.query)); }
    catch (e) { if (e instanceof Error && e.message === 'BAD_CURSOR') throw new AccessError('BAD_REQUEST'); throw e; }
  }));
  app.get('/api/access/records/export', guard(async (req, reply) => {
    const query = param(recordQuerySchema.omit({ cursor: true, limit: true }), req.query);
    const rows = [];
    let cursor: string | undefined;
    // Bounded export: at most 50 000 rows per file.
    for (let page = 0; page < 250; page++) {
      const result = await deps.records.list({ ...query, limit: 200, ...(cursor ? { cursor } : {}) });
      rows.push(...result.data);
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    return reply.header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="sip2im-api-records.csv"').send(toCsv(rows));
  }));
  app.get('/api/access/diagnostics', guard(async () => ({ data: await deps.diagnostics?.() ?? null })));
  app.get('/api/access/settings', guard(async () => ({ data: await deps.repo.settings() })));
  app.put('/api/access/settings', guard(async req => ({ data: await deps.repo.updateSettings(param(settingsPatchSchema, req.body)) })));
}
