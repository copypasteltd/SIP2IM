import Fastify, {type FastifyReply,type FastifyRequest} from 'fastify';
import { z } from 'zod';
import { adminRequests } from '@voipgw/protocol';
import { registerBindingRoutes, type BindingHttpDeps } from './binding-routes.js';
import {normalizeNumber} from '../sms/create.js';
import {parseSmsThreadKey, type SmsFilters, type SmsThreadIdentity} from '../sms/history.js';
import type {CallFilters} from '../calls/read-repo.js';
import type {HistoryOptionFilters} from '../sms/history-options.js';
import {tokenHash} from '../auth/service.js';
import {DeviceRenameSessionChanged,DeviceRevokeTeardownUnconfirmed,type DevicePatch,type DeviceRenameAuthority} from '../devices/admin-operations.js';
import {DeviceRevokeSessionChanged,type DeviceRevokeAuthority} from '../devices/device-revocation.js';
import {transactionOutcome} from '../settings/transaction-outcome.js';
import {SimWriteSessionChanged,type SimWriteAuthority} from '../devices/sim-repo.js';
export interface HttpDeps extends BindingHttpDeps { inspectSmsIdempotency?(key:string):Promise<unknown|null>; historyDevices?(filters:HistoryOptionFilters):Promise<{data:unknown[];nextCursor:string|null}>; historySims?(filters:HistoryOptionFilters):Promise<{data:unknown[];nextCursor:string|null}>; login(username:string,password:string):Promise<{token:string;expiresAt:number}|{locked:true;retryAfterMs?:number}|null>; authenticate(token:string):Promise<string|null>; admin(id:string):Promise<{username:string;locale:string}|null>; logout(token:string):Promise<void>; changePassword(username:string,oldPassword:string,newPassword:string):Promise<boolean>; setLocale(id:string,locale:string):Promise<void>; health():Promise<boolean>; readiness?():Promise<boolean>; liveness?():boolean; adapterHealth?():Record<'qq'|'telegram','online'|'offline'|'unknown'>; getSettings():Promise<Record<string,unknown>>; listChannels():Promise<unknown[]>; listCalls(filters:CallFilters):Promise<{data:unknown[];nextCursor:string|null}>; callDetail?(id:string):Promise<unknown|null>; callSummary?(id:string):Promise<unknown|null>; callEvents?(id:string,limit:number,cursor?:string):Promise<{data:unknown[];nextCursor:string|null}|null>; findSmsThread?(thread:SmsThreadIdentity):Promise<unknown|null>; listSms(filters:SmsFilters):Promise<{data:unknown[];nextCursor:string|null}>; listThreads(deviceId:string|undefined,limit:number,cursor?:string):Promise<{data:unknown[];nextCursor:string|null}>; createSms(key:string,simId:string,to:string,body:string):Promise<{message:unknown;conflict:boolean}|null>; listDevices(filters:{online?:boolean;q?:string;limit:number;cursor?:string}):Promise<{data:unknown[];nextCursor:string|null}>; deviceDetail(id:string):Promise<unknown|null>; probeDevice(id:string):Promise<'ok'|'DEVICE_OFFLINE'|'DEVICE_DISABLED'|'TIMEOUT_UNKNOWN'|'CAPABILITY_UNSUPPORTED'|'CONFLICT'|'BAD_MESSAGE'|'SMS_PERMISSION_MISSING'|'INTERNAL'>; revokeDevice(id:string,authority:DeviceRevokeAuthority):Promise<boolean>; setSimNumber(id:string,number:string,kind:'e164'|'short',expectedNumber:string|null|undefined,authority:SimWriteAuthority):Promise<unknown|null>; reviewSim(id:string,authority:SimWriteAuthority):Promise<unknown|null>; updateDevice(id:string,patch:DevicePatch,authority?:DeviceRenameAuthority):Promise<unknown|null>; }
const loginSchema=z.object({username:z.string().min(1),password:z.string().min(1)});
const unconditionalSimNumberSchema=z.object({number:z.string().max(64)}).transform(({number})=>({number,expectedNumber:undefined}));
export function createServer(deps:HttpDeps) {
 // Runtime logging is disabled by decision D03/D08: no request, error or diagnostic logs are kept.
 const app=Fastify({bodyLimit:65536,disableRequestLogging:true,requestIdHeader:false,logger:false});
 const error=(code:string)=>({error:{code,message:code,details:null}});
 app.addHook('onRequest',async(req,reply)=>{const origin=req.headers.origin;if(origin)reply.header('Access-Control-Allow-Origin',origin).header('Vary','Origin');reply.header('Access-Control-Allow-Headers','Authorization, Content-Type, Idempotency-Key').header('Access-Control-Allow-Methods','GET,POST,PUT,PATCH,DELETE,OPTIONS');if(req.method==='OPTIONS')return reply.code(204).send();});
 app.setErrorHandler((cause:{code?:string},_req,reply)=>{
   switch(cause.code){
     case 'FST_ERR_CTP_INVALID_JSON_BODY':
     case 'FST_ERR_CTP_EMPTY_JSON_BODY':
     case 'FST_ERR_CTP_INVALID_CONTENT_LENGTH':
     case 'FST_ERR_VALIDATION': void reply.code(400).send(error('BAD_REQUEST'));return;
     case 'FST_ERR_CTP_BODY_TOO_LARGE': void reply.code(413).send(error('BAD_REQUEST'));return;
     case 'FST_ERR_CTP_INVALID_MEDIA_TYPE': void reply.code(415).send(error('BAD_REQUEST'));return;
     default: void reply.code(500).send(error('INTERNAL'));
   }
 });
 app.get('/api/health',async(_req,reply)=>{reply.header('Cache-Control','no-store').header('X-SIP2IM-Health-Scope','legacy-db-ipc');const ok=await deps.health();return {data:{ok,db:ok?'ok':'error',adapters:deps.adapterHealth?.()??{qq:'unknown',telegram:'unknown'}}};});
 app.get('/livez',async(_req,reply)=>{reply.header('Cache-Control','no-store');const ok=deps.liveness?.()??true;return reply.code(ok?200:503).send({data:{ok,scope:'process'}});});
 app.get('/readyz',async(_req,reply)=>{reply.header('Cache-Control','no-store');let ok=false;try{ok=(deps.liveness?.()??true)&&(deps.readiness?await deps.readiness():await deps.health());}catch{/* bounded non-sensitive readiness */}return reply.code(ok?200:503).send({data:{ok,scope:'core'}});});
 app.post('/api/auth/login',async(req,reply)=>{reply.header('Cache-Control','no-store');const parsed=loginSchema.safeParse(req.body);if(!parsed.success)return reply.code(400).send(error('BAD_REQUEST'));const result=await deps.login(parsed.data.username,parsed.data.password);if(!result)return reply.code(401).send(error('UNAUTHORIZED'));if('locked' in result){const remaining=result.retryAfterMs;const details=typeof remaining==='number'&&Number.isSafeInteger(remaining)&&remaining>0?{retryAfterMs:remaining}:null;return reply.code(423).send({error:{code:'LOGIN_LOCKED',message:'LOGIN_LOCKED',details}});}const id=await deps.authenticate(result.token); const admin=id ? await deps.admin(id) : null; if(!admin)return reply.code(401).send(error('UNAUTHORIZED')); return {data:{...result,admin}};});
 async function requireAuth(header:string|undefined){const match=/^Bearer (.+)$/.exec(header??'');if(!match)return null;const id=await deps.authenticate(match[1]!);return id?{id,token:match[1]!}:null;}
 registerBindingRoutes(app,deps,requireAuth);
 app.get('/api/business-health',async(req,reply)=>{reply.header('Cache-Control','no-store');const session=await requireAuth(req.headers.authorization);if(!session)return reply.code(401).send(error('UNAUTHORIZED'));const channels=await deps.listChannels();if(await deps.authenticate(session.token)!==session.id)return reply.code(401).send(error('UNAUTHORIZED'));return {data:{schemaVersion:1,generatedAt:Date.now(),channels}};});
 app.get('/api/channels', async (req, reply) => {
   reply.header('Cache-Control', 'no-store');
   const session = await requireAuth(req.headers.authorization);
   if (!session) return reply.code(401).send(error('UNAUTHORIZED'));
   const data = await deps.listChannels();
   if (await deps.authenticate(session.token) !== session.id) return reply.code(401).send(error('UNAUTHORIZED'));
   return { data };
 });
 app.get('/api/calls',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const q=z.object({kind:z.enum(['web_out','platform_in','platform_out']).optional(),deviceId:z.string().max(128).optional(),active:z.enum(['true','false']).transform(v=>v==='true').optional(),limit:z.coerce.number().int().min(1).max(200).default(50),cursor:z.string().max(2048).optional()}).strict().safeParse(req.query);if(!q.success)return reply.code(400).send(error('BAD_REQUEST'));try{return await deps.listCalls(q.data);}catch(e){if(e instanceof Error&&e.message==='BAD_CURSOR')return reply.code(400).send(error('BAD_REQUEST'));throw e;}});
 app.get<{Params:{id:string}}>('/api/calls/:id',async(req,reply)=>{reply.header('Cache-Control','no-store');if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));if(!/^ses_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(req.params.id))return reply.code(400).send(error('BAD_REQUEST'));if(!deps.callDetail)throw new Error('unavailable');const call=await deps.callDetail(req.params.id);if(!call)return reply.code(404).send(error('NOT_FOUND'));return {data:call};});
 app.get<{Params:{id:string}}>('/api/calls/:id/summary',async(req,reply)=>{reply.header('Cache-Control','no-store');if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));if(!/^ses_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(req.params.id)||!z.object({}).strict().safeParse(req.query).success)return reply.code(400).send(error('BAD_REQUEST'));if(!deps.callSummary)throw new Error('unavailable');const call=await deps.callSummary(req.params.id);if(!call)return reply.code(404).send(error('NOT_FOUND'));return {data:call};});
 app.get<{Params:{id:string}}>('/api/calls/:id/events',async(req,reply)=>{reply.header('Cache-Control','no-store');if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));if(!/^ses_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(req.params.id))return reply.code(400).send(error('BAD_REQUEST'));const q=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),cursor:z.string().min(1).max(8192).optional()}).strict().safeParse(req.query);if(!q.success)return reply.code(400).send(error('BAD_REQUEST'));if(!deps.callEvents)throw new Error('unavailable');try{const page=await deps.callEvents(req.params.id,q.data.limit,q.data.cursor);if(!page)return reply.code(404).send(error('NOT_FOUND'));return page;}catch(e){if(e instanceof Error&&e.message==='BAD_CURSOR')return reply.code(400).send(error('BAD_REQUEST'));if(e instanceof Error&&e.message==='EVENT_TOO_LARGE')return reply.code(422).send(error('EVENT_TOO_LARGE'));throw e;}});
 app.get('/api/settings',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));return {data:await deps.getSettings()};});
 app.get('/api/devices',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const q=z.object({online:z.enum(['true','false']).transform(v=>v==='true').optional(),q:z.string().max(200).optional(),limit:z.coerce.number().int().min(1).max(200).default(50),cursor:z.string().max(512).optional()}).strict().safeParse(req.query);if(!q.success)return reply.code(400).send(error('BAD_REQUEST'));try{return await deps.listDevices(q.data);}catch(e){if(e instanceof Error&&e.message==='BAD_CURSOR')return reply.code(400).send(error('BAD_REQUEST'));throw e;}});
 app.get<{Params:{id:string}}>('/api/devices/:id',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const device=await deps.deviceDetail(req.params.id);if(!device)return reply.code(404).send(error('NOT_FOUND'));return {data:device};});
 app.post<{Params:{id:string}}>('/api/devices/:id/probe',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const result=await deps.probeDevice(req.params.id);if(result!=='ok')return reply.code(result==='TIMEOUT_UNKNOWN'?504:result==='INTERNAL'?500:409).send(error(result));return {data:{}};});
 async function patchDevice(req:FastifyRequest<{Params:{id:string}}>,reply:FastifyReply,conditional:boolean) {
   const session=await requireAuth(req.headers.authorization);
   if(!session)return reply.code(401).send(error('UNAUTHORIZED'));
   const input=conditional
     ? z.object({name:z.string().min(1).max(200).refine(value=>!value.includes('\0')),expectedName:z.string().max(200).refine(value=>!value.includes('\0'))}).strict().safeParse(req.body)
     : z.object({name:z.string().min(1).max(200).optional(),enabled:z.boolean().optional(),callEnabled:z.boolean().optional(),defaultSimId:z.string().regex(/^sim_[0-9A-HJKMNP-TV-Z]{26}$/).nullable().optional()}).safeParse(req.body);
   if(!input.success||Object.keys(input.data).length===0)return reply.code(400).send(error('BAD_REQUEST'));
   const authority=input.data.name===undefined ? undefined : {actor:session.id,tokenHash:tokenHash(session.token),ip:req.ip};
   try {
     const result=await deps.updateDevice(req.params.id,input.data,authority);
     if(!result)return reply.code(404).send(error('NOT_FOUND'));
     if(conditional&&typeof result==='object'&&'error' in result&&result.error==='DEVICE_NAME_CONFLICT')return reply.code(409).send(error('CONFLICT'));
     
     return {data:result};
   } catch(cause) {
     if(cause instanceof DeviceRenameSessionChanged)return reply.code(401).send(error('UNAUTHORIZED'));
     throw cause;
   }
 }
 app.patch<{Params:{id:string}}>('/api/devices/:id',(req,reply)=>patchDevice(req,reply,false));
 app.patch<{Params:{id:string}}>('/api/devices/:id/name',(req,reply)=>patchDevice(req,reply,true));
 app.delete<{Params:{id:string}}>('/api/devices/:id',async(req,reply)=>{
   reply.header('Cache-Control','no-store');
   const session=await requireAuth(req.headers.authorization);
   if(!session)return reply.code(401).send(error('UNAUTHORIZED'));
   try {
     const authority:DeviceRevokeAuthority={actor:session.id,tokenHash:tokenHash(session.token),ip:req.ip};
     if(!await deps.revokeDevice(req.params.id,authority))return reply.code(404).send(error('NOT_FOUND'));
     return {data:{}};
   } catch(cause) {
     if(cause instanceof DeviceRevokeSessionChanged)return reply.code(401).send(error('UNAUTHORIZED'));
     if(cause instanceof DeviceRevokeTeardownUnconfirmed||transactionOutcome(cause))return reply.code(503).send(error('TIMEOUT_UNKNOWN'));
     throw cause;
   }
 });
 async function writeSim(req:FastifyRequest<{Params:{id:string}}>,reply:FastifyReply,operation:'review'|'number'|'conditional-number') {
   const session=await requireAuth(req.headers.authorization);
   if(!session)return reply.code(401).send(error('UNAUTHORIZED'));
   const authority:SimWriteAuthority={actor:session.id,tokenHash:tokenHash(session.token),ip:req.ip};
   try {
     let sim:unknown;
     if(operation==='review')sim=await deps.reviewSim(req.params.id,authority);
     else {
       const parsed=operation==='conditional-number'
         ? adminRequests.simNumberConditional.safeParse(req.body)
         : unconditionalSimNumberSchema.safeParse(req.body);
       if(!parsed.success)return reply.code(400).send(error('BAD_REQUEST'));
       const number=normalizeNumber(parsed.data.number);
       if(!number)return reply.code(400).send(error('NUMBER_INVALID'));
       sim=await deps.setSimNumber(req.params.id,number.number,number.kind,parsed.data.expectedNumber,authority);
     }
     if(!sim)return reply.code(404).send(error('SIM_NOT_FOUND'));
     if(operation==='conditional-number'&&typeof sim==='object'&&'conflict' in sim&&sim.conflict===true)
       return reply.code(409).send({error:{code:'CONFLICT',message:'CONFLICT',details:{currentNumber:'currentNumber' in sim?sim.currentNumber:null}}});
     return {data:sim};
   } catch(cause) {
     if(cause instanceof SimWriteSessionChanged)return reply.code(401).send(error('UNAUTHORIZED'));
     // Preserve INTERNAL for other failures, including an unconfirmed COMMIT. Never replay the write.
     throw cause;
   }
 }
 app.post<{Params:{id:string}}>('/api/sims/:id/review',(req,reply)=>writeSim(req,reply,'review'));
 app.put<{Params:{id:string}}>('/api/sims/:id/number',(req,reply)=>writeSim(req,reply,'number'));
 app.put<{Params:{id:string}}>('/api/sims/:id/number/conditional',(req,reply)=>writeSim(req,reply,'conditional-number'));
 app.post('/api/sms',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const key=req.headers['idempotency-key'];if(typeof key!=='string'||!key.trim())return reply.code(400).send(error('IDEMPOTENCY_KEY_REQUIRED'));if(key.length>256)return reply.code(400).send(error('BAD_REQUEST'));const input=z.object({simId:z.string().regex(/^sim_[0-9A-HJKMNP-TV-Z]{26}$/),to:z.string().max(64),body:z.string().min(1).max(10000).refine(value=>!value.includes('\0'))}).safeParse(req.body);if(!input.success)return reply.code(400).send(error('BAD_REQUEST'));const number=normalizeNumber(input.data.to);if(!number)return reply.code(400).send(error('NUMBER_INVALID'));const result=await deps.createSms(key,input.data.simId,number.number,input.data.body);if(!result)return reply.code(404).send(error('SIM_NOT_FOUND'));if(result.conflict)return reply.code(409).send(error('CONFLICT'));return {data:result.message};});
 app.get('/api/sms/idempotency',async(req,reply)=>{reply.header('Cache-Control','no-store');if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));if(!z.object({}).strict().safeParse(req.query).success)return reply.code(400).send(error('BAD_REQUEST'));const key=req.headers['idempotency-key'];if(typeof key!=='string'||!key.trim())return reply.code(400).send(error('IDEMPOTENCY_KEY_REQUIRED'));if(key.length>256||key.includes('\0'))return reply.code(400).send(error('BAD_REQUEST'));if(!deps.inspectSmsIdempotency)throw new Error('unavailable');return {data:await deps.inspectSmsIdempotency(key)};});
 const historyQuery=z.object({q:z.string().max(200).refine(value=>!value.includes('\0')).optional(),limit:z.coerce.number().int().min(1).max(200).default(50),cursor:z.string().min(1).max(512).optional()});
 app.get('/api/sms/history/devices',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const q=historyQuery.strict().safeParse(req.query);if(!q.success)return reply.code(400).send(error('BAD_REQUEST'));try{if(!deps.historyDevices)throw new Error('unavailable');return await deps.historyDevices(q.data);}catch(e){if(e instanceof Error&&e.message==='BAD_CURSOR')return reply.code(400).send(error('BAD_REQUEST'));throw e;}});
 app.get('/api/sms/history/sims',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const q=historyQuery.extend({deviceId:z.string().min(1).max(128).refine(value=>!value.includes('\0')).optional()}).strict().safeParse(req.query);if(!q.success)return reply.code(400).send(error('BAD_REQUEST'));try{if(!deps.historySims)throw new Error('unavailable');return await deps.historySims(q.data);}catch(e){if(e instanceof Error&&e.message==='BAD_CURSOR')return reply.code(400).send(error('BAD_REQUEST'));throw e;}});
 app.get('/api/sms/threads',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const q=z.object({deviceId:z.string().max(128).optional(),limit:z.coerce.number().int().min(1).max(200).default(50),cursor:z.string().max(100000).optional()}).strict().safeParse(req.query);if(!q.success)return reply.code(400).send(error('BAD_REQUEST'));try{return await deps.listThreads(q.data.deviceId,q.data.limit,q.data.cursor);}catch(e){if(e instanceof Error&&e.message==='BAD_CURSOR')return reply.code(400).send(error('BAD_REQUEST'));throw e;}});
 app.get('/api/sms/thread',async(req,reply)=>{
   reply.header('Cache-Control','no-store');
   const authority=await requireAuth(req.headers.authorization);
   if(!authority)return reply.code(401).send(error('UNAUTHORIZED'));
   const q=z.object({threadKey:z.string().max(65_794)}).strict().safeParse(req.query);
   const identity=q.success?parseSmsThreadKey(q.data.threadKey):null;
   if(!identity)return reply.code(400).send(error('BAD_REQUEST'));
   if(!deps.findSmsThread)throw new Error('unavailable');
   const thread=await deps.findSmsThread(identity);
   if(await deps.authenticate(authority.token)!==authority.id)return reply.code(401).send(error('UNAUTHORIZED'));
   if(thread===null)return reply.code(404).send(error('NOT_FOUND'));
   return {data:thread};
 });
 app.get('/api/sms',async(req,reply)=>{if(!await requireAuth(req.headers.authorization))return reply.code(401).send(error('UNAUTHORIZED'));const q=z.object({deviceId:z.string().max(128).optional(),simId:z.string().max(128).optional(),peer:z.string().max(65536).optional(),from:z.coerce.number().int().min(0).max(8640000000000000).optional(),to:z.coerce.number().int().min(0).max(8640000000000000).optional(),toExclusive:z.coerce.number().int().min(0).max(8640000000000000).optional(),cursor:z.string().max(100000).optional(),limit:z.coerce.number().int().min(1).max(200).default(50)}).strict().safeParse(req.query);if(!q.success)return reply.code(400).send(error('BAD_REQUEST'));try{return await deps.listSms(q.data);}catch(e){if(e instanceof Error&&e.message==='BAD_CURSOR')return reply.code(400).send(error('BAD_REQUEST'));throw e;}});
 app.post('/api/auth/logout',async(req,reply)=>{const auth=await requireAuth(req.headers.authorization);if(!auth)return reply.code(401).send(error('UNAUTHORIZED'));await deps.logout(auth.token);return {data:{}};});
 app.put('/api/auth/password',async(req,reply)=>{const auth=await requireAuth(req.headers.authorization);if(!auth)return reply.code(401).send(error('UNAUTHORIZED'));const body=z.object({oldPassword:z.string(),newPassword:z.string().min(10)}).safeParse(req.body);if(!body.success)return reply.code(400).send(error('BAD_REQUEST'));const admin=await deps.admin(auth.id);if(!admin)return reply.code(401).send(error('UNAUTHORIZED'));if(!await deps.changePassword(admin.username,body.data.oldPassword,body.data.newPassword))return reply.code(403).send(error('OLD_PASSWORD_INVALID'));return {data:{}};});
 app.put('/api/auth/locale',async(req,reply)=>{const auth=await requireAuth(req.headers.authorization);if(!auth)return reply.code(401).send(error('UNAUTHORIZED'));const body=z.object({locale:z.enum(['zh-CN','zh-HK','en','ru'])}).safeParse(req.body);if(!body.success)return reply.code(400).send(error('BAD_REQUEST'));await deps.setLocale(auth.id,body.data.locale);return {data:body.data};});
 return app; }
