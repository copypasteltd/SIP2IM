import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SettingsService } from '../settings/service.js';
import { SettingsSessionChanged } from '../settings/repo.js';
import { tokenHash } from '../auth/service.js';
import { transactionOutcome } from '../settings/transaction-outcome.js';
import {BadPairingHistoryCursor,type PairingHistoryPage} from './pairing-history.js';
import {TelegramPairingAccountUnavailable,TelegramPairingSessionChanged} from './telegram-pairing-store.js';

const error = (code: string) => ({ error: { code, message: code, details: null } });
const platform = z.enum(['qq', 'telegram']);
const pairingHistoryQuery=z.object({limit:z.coerce.number().int().min(1).max(100).default(25),cursor:z.string().min(1).max(512).optional()}).strict();
export interface ChannelManagement {
  pairedUser(platform: 'qq' | 'telegram'): Promise<unknown | null>;
  pairingHistory?(platform: 'qq' | 'telegram',limit:number,cursor?:string):Promise<PairingHistoryPage>;
  revokePairedUser(platform: 'qq' | 'telegram'): Promise<void>;
}

export interface PairingIssuer {
  available(platform: 'qq' | 'telegram'): boolean;
  issue(platform: 'qq' | 'telegram', authority: {actor:string; tokenHash:Buffer}): Promise<{code:string;expiresAt:number}>;
}

export function registerChannelRoutes(app: FastifyInstance, settings: SettingsService, channels: ChannelManagement, authenticate: (token: string) => Promise<string | null>, pairing?: PairingIssuer): void {
  async function authorized(header: string | undefined): Promise<boolean> {
    const match = /^Bearer (.+)$/.exec(header ?? '');
    return !!match && !!await authenticate(match[1]!);
  }
  app.put('/api/channels/inbound', async (req, reply) => {
    const token=/^Bearer (.+)$/.exec(req.headers.authorization??'')?.[1];
    const actor=token?await authenticate(token):null;
    if (!token || !actor) return reply.code(401).send(error('UNAUTHORIZED'));
    const input = z.object({ platform }).strict().safeParse(req.body);
    if (!input.success) return reply.code(400).send(error('BAD_REQUEST'));
    try {
      return { data: await settings.update({inboundPlatform:input.data.platform},undefined,{action:'channel.inbound.update',actor,tokenHash:tokenHash(token),ip:req.ip}) };
    } catch (cause) {
      if (cause instanceof SettingsSessionChanged) return reply.header('Cache-Control','no-store').code(401).send(error('UNAUTHORIZED'));
      const outcome = transactionOutcome(cause);
      if (outcome) {
        const code = outcome === 'unknown' ? 'SETTINGS_WRITE_OUTCOME_UNKNOWN' : 'SETTINGS_WRITE_COMMITTED_EFFECTS_UNKNOWN';
        return reply.header('Cache-Control', 'no-store').code(503).send(error(code));
      }
      return reply.code(500).send(error('INTERNAL_ERROR'));
    }
  });
  app.get<{Params:{platform:string}}>('/api/channels/:platform/paired-user', async (req, reply) => {
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    const parsed = platform.safeParse(req.params.platform);
    if (!parsed.success) return reply.code(400).send(error('BAD_REQUEST'));
    return { data: await channels.pairedUser(parsed.data) };
  });
  app.get<{Params:{platform:string}}>('/api/channels/:platform/pairing-history', async (req, reply) => {
    reply.header('Cache-Control','no-store');
    const token=/^Bearer (.+)$/.exec(req.headers.authorization??'')?.[1];
    const actor=token?await authenticate(token):null;
    if(!token||!actor)return reply.code(401).send(error('UNAUTHORIZED'));
    const selected=platform.safeParse(req.params.platform),query=pairingHistoryQuery.safeParse(req.query);
    if(!selected.success||!query.success)return reply.code(400).send(error('BAD_REQUEST'));
    if(!channels.pairingHistory)return reply.code(409).send(error('CAPABILITY_UNSUPPORTED'));
    try {
      const history=await channels.pairingHistory(selected.data,query.data.limit,query.data.cursor);
      if(await authenticate(token)!==actor)return reply.code(401).send(error('UNAUTHORIZED'));
      return history;
    } catch(cause) {
      if(cause instanceof BadPairingHistoryCursor)return reply.code(400).send(error('BAD_REQUEST'));
      throw cause;
    }
  });
  app.delete<{Params:{platform:string}}>('/api/channels/:platform/paired-user', async (req, reply) => {
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    const parsed = platform.safeParse(req.params.platform);
    if (!parsed.success) return reply.code(400).send(error('BAD_REQUEST'));
    await channels.revokePairedUser(parsed.data);
    return { data: {} };
  });
  app.get<{Params:{platform:string}}>('/api/channels/:platform/pairing-availability',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    const selected=platform.safeParse(req.params.platform);
    if (!selected.success || !z.object({}).strict().safeParse(req.query).success) return reply.code(400).send(error('BAD_REQUEST'));
    return {data:{available:pairing?.available(selected.data)===true}};
  });
  app.post<{Params:{platform:string}}>('/api/channels/:platform/pairing-code',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const bearer=/^Bearer (.+)$/.exec(req.headers.authorization??'')?.[1];
    const actor=bearer?await authenticate(bearer):null;
    if (!bearer || !actor) return reply.code(401).send(error('UNAUTHORIZED'));
    const selected=platform.safeParse(req.params.platform);
    const empty=z.object({}).strict();
    if (!selected.success || !empty.safeParse(req.query).success || !empty.safeParse(req.body??{}).success)
      return reply.code(400).send(error('BAD_REQUEST'));
    if (!pairing?.available(selected.data)) return reply.code(409).send(error('CAPABILITY_UNSUPPORTED'));
    try {
      const data=await pairing.issue(selected.data,{actor,tokenHash:tokenHash(bearer)});
      if (await authenticate(bearer)!==actor) return reply.code(401).send(error('UNAUTHORIZED'));
      return {data};
    } catch(cause) {
      if (transactionOutcome(cause)) return reply.code(504).send(error('TIMEOUT_UNKNOWN'));
      if (cause instanceof TelegramPairingSessionChanged) return reply.code(401).send(error('UNAUTHORIZED'));
      if (cause instanceof TelegramPairingAccountUnavailable) return reply.code(409).send(error('CHANNEL_UNAVAILABLE'));
      throw cause;
    }
  });
  for (const [method, url] of [['PUT', '/api/channels/:platform/voice-verified']] as const) {
    app.route({ method, url, handler: async (req, reply) => {
      if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
      if (!platform.safeParse((req.params as {platform:string}).platform).success) return reply.code(400).send(error('BAD_REQUEST'));
      return reply.code(409).send(error('CAPABILITY_UNSUPPORTED'));
    }});
  }
}
