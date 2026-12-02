import { z } from 'zod';
import { ERROR_CODES } from './errors.js';
import { id, timestamp, numberKind, callCause, probes, permission, networkState, shizukuState } from './device.js';
import { loginStep, platform, accountState, capabilities } from './adapter-control.js';
const locale=z.enum(['zh-CN','zh-HK','en']);
// These codes are HTTP-only. Do not add them to the shared device/adapter ACK vocabulary.
export const ADMIN_ERROR_CODES = [
  ...ERROR_CODES, 'INTERNAL_ERROR', 'OLD_PASSWORD_INVALID', 'SETTINGS_CONFLICT',
  'SETTINGS_WRITE_OUTCOME_UNKNOWN', 'SETTINGS_WRITE_COMMITTED_EFFECTS_UNKNOWN',
] as const;
export type AdminErrorCode = (typeof ADMIN_ERROR_CODES)[number];
export const apiError=z.object({error:z.object({code:z.enum(ADMIN_ERROR_CODES),message:z.string(),details:z.unknown().optional()})});

export const adminUuidV4=z.string().length(36).regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
// 16 bytes encode to 22 unpadded base64url characters with four zero tail bits.
// This is equivalent to canonical Node base64url round trip, without a Buffer dependency in the browser package.
const adminBindAttemptId=z.string().length(22).regex(/^[A-Za-z0-9_-]{21}[AQgw]$/);
const bindText=(max:number)=>z.string().max(max).refine(value=>!/[\u0000\uD800-\uDFFF]/u.test(value));
export const adminDeviceBindV2=z.object({
  protocolVersion:z.literal(2),attemptId:adminBindAttemptId,code:z.string().length(6).regex(/^[0-9]{6}$/),
  manufacturer:bindText(128),model:bindText(128),apkVersion:bindText(64),locale:bindText(64),
  apiLevel:z.number().int().min(1).max(2147483647),apkCode:z.number().int().min(0).max(2147483647),
}).strict();
export const adminDeviceBoundV2=z.object({protocolVersion:z.literal(2),attemptId:adminBindAttemptId,deviceId:id('dev')}).strict();
export const adminLoginPrompt=z.object({step:loginStep,qrPngBase64:z.string().nullable(),hint:z.string().nullable(),challengeId:adminUuidV4});
export const apiData=<T extends z.ZodTypeAny>(data:T) => z.object({data});
export const apiList=<T extends z.ZodTypeAny>(item:T) => z.object({data:z.array(item),nextCursor:z.string().nullable()});
export const adminRequests={
 login:z.object({username:z.string(),password:z.string()}), password:z.object({oldPassword:z.string(),newPassword:z.string().min(10)}),
 locale:z.object({locale}), deviceBind:z.object({code:z.string().regex(/^\d{6}$/),manufacturer:z.string(),model:z.string(),apiLevel:z.number().refine(Number.isInteger),apkVersion:z.string(),apkCode:z.number().refine(Number.isInteger),locale}),
 deviceBindV2:adminDeviceBindV2,
 updateDevice:z.object({name:z.string().optional(),enabled:z.boolean().optional(),callEnabled:z.boolean().optional(),defaultSimId:id('sim').nullable().optional()}),
 simNumber:z.object({number:z.string()}),simNumberConditional:z.object({number:z.string().max(64),expectedNumber:z.string().max(64).refine(value=>!value.includes('\0')).nullable()}).strict(),sendSms:z.object({simId:id('sim'),to:z.string(),body:z.string()}),
 createCall:z.object({simId:id('sim'),to:z.string()}),dtmf:z.object({digits:z.string().regex(/^[0-9*#]+$/)}),
 inboundPlatform:z.object({platform}),loginSubmit:z.object({step:loginStep,value:z.string().min(1).max(4096),challengeId:adminUuidV4}).strict(),voiceVerified:z.object({verified:z.boolean()}),
} as const;
export const adminAuth=z.object({type:z.literal('auth'),token:z.string()});
export const adminEventTypes=['device.updated','device.invalidated','device.online','device.offline','sms.new','sms.forward.updated','telegram.notification.updated','sms.task.updated','call.updated','channel.updated','channel.login.step','pairing.updated','alert.raised','alert.resolved','settings.updated'] as const;
const nullableString = z.string().nullable();
const observed = <T extends z.ZodTypeAny>(value:T) => z.object({value:value.nullable(),observedAt:timestamp.nullable(),stale:z.boolean()});
export const adminSim=z.object({id:id('sim'),deviceId:id('dev'),slot:z.number().nonnegative().refine(Number.isInteger),subId:z.number().refine(Number.isInteger).nullable(),carrier:nullableString,state:z.enum(['ready','absent','locked','unknown']),number:nullableString,numberKind,numberSource:z.enum(['reported','manual']).nullable(),needsReview:z.boolean(),lastSeenAt:timestamp});
export const adminDevice=z.object({id:id('dev'),name:z.string(),enabled:z.boolean(),paused:z.boolean(),callEnabled:z.boolean(),online:z.boolean(),lastSeenAt:timestamp.nullable(),manufacturer:nullableString,model:nullableString,apiLevel:z.number().refine(Number.isInteger).nullable(),capabilityLevel:z.enum(['L1','L2','L3','L4','L5']).nullable(),apkVersion:nullableString,defaultSimId:id('sim').nullable(),sims:z.array(adminSim),status:z.object({battery:observed(z.number().min(0).max(100)),charging:observed(z.boolean()),network:observed(networkState),signalDbm:observed(z.number().refine(Number.isInteger)),shizuku:observed(shizukuState)}),inCall:z.boolean()});
export const adminDeviceEvent=z.object({id:id('evt'),deviceId:id('dev'),type:z.string(),payload:z.unknown().refine(v=>v!==undefined),deviceTs:timestamp.nullable(),receivedAt:timestamp});
export const adminDeviceDetail=adminDevice.extend({probes,permissions:z.array(permission),recentEvents:z.array(adminDeviceEvent).max(50),usbAutostart:z.object({serial:z.string(),lastResult:z.string(),lastAt:timestamp}).nullable()});
export const adminSmsTask=z.object({id:id('tsk'),state:z.enum(['queued','dispatched','accepted','sent','delivered','failed','unknown']),errorCode:nullableString,origin:z.enum(['admin','command','api','email']),updatedAt:timestamp});
export const adminSmsMessage=z.object({id:id('sms'),deviceId:id('dev'),simId:id('sim').nullable(),direction:z.enum(['in','out']),peer:z.string(),peerKind:numberKind,body:z.string(),parts:z.number().positive().refine(Number.isInteger),occurredAt:timestamp,task:adminSmsTask.nullable()});
export const adminSmsThread=z.object({key:z.string(),deviceId:id('dev'),simId:id('sim').nullable(),peer:z.string(),peerKind:numberKind,lastBody:z.string(),lastAt:timestamp,count:z.number().nonnegative().refine(Number.isInteger),lastDirection:z.enum(['in','out']).optional(),device:z.object({id:id('dev'),name:z.string(),revoked:z.boolean()}).nullable().optional(),sim:z.object({id:id('sim'),deviceId:id('dev'),slot:z.number().int().nonnegative(),number:nullableString,retired:z.boolean()}).nullable().optional()});
export const adminCallLeg=z.object({id:id('leg'),type:z.enum(['cellular','platform','browser']),state:z.enum(['created','dialing','ringing','connected','ended','failed','unknown']),connectedAt:timestamp.nullable(),endedAt:timestamp.nullable(),endCause:callCause.nullable()});
export const adminCallSession=z.object({id:id('ses'),kind:z.enum(['web_out','platform_in','platform_out']),state:z.enum(['cell_ringing','notifying','platform_dialing','answering','bridged','rejecting','ending','ended','unknown','reserving','cell_dialing','waiting_user','waiting_callee','awaiting_browser']),deviceId:id('dev'),simId:id('sim').nullable(),peer:nullableString,peerKind:numberKind.nullable(),platform:platform.nullable(),startedAt:timestamp,answeredAt:timestamp.nullable(),endedAt:timestamp.nullable(),endCause:callCause.nullable(),promptPlayed:z.boolean(),earlyMediaForwarded:z.boolean(),legs:z.array(adminCallLeg)});
export const adminCallEvent=z.object({id:z.string(),sessionId:id('ses'),legId:id('leg').nullable(),event:z.string(),payload:z.unknown().refine(v=>v!==undefined),ts:timestamp});
export const adminCallSessionDetail=adminCallSession.extend({events:z.array(adminCallEvent)});
export const adminCallEventMetadata=adminCallEvent.omit({payload:true});
export const adminCallEventPage=apiList(adminCallEventMetadata);
export const adminPairedUser=z.object({id:z.string(),platform,platformUserId:z.string(),displayName:nullableString,pairedAt:timestamp});
export const adminPairingHistoryItem=z.object({id:z.string(),platform,displayName:nullableString,pairedAt:timestamp,revokedAt:timestamp.nullable(),revokeReason:nullableString});
export const adminChannel=z.object({platform,state:accountState,selfId:nullableString,alias:nullableString,capabilities,voiceVerified:z.boolean(),isInbound:z.boolean(),busy:z.boolean(),pairedUser:adminPairedUser.nullable(),stateDetail:nullableString.optional(),stateSince:timestamp.nullable().optional()});
export const adminOutboundRequest=z.object({id:id('req'),kind:z.enum(['call','sms']),platform,pairedUserId:z.string(),rawText:z.string(),fromNumber:nullableString,fromSimId:id('sim').nullable(),toNumber:nullableString,toKind:numberKind.nullable(),body:nullableString,state:z.enum(['received','rejected','dialing','bridged','ended','failed','unknown','queued','dispatched','accepted','sent','delivered']),rejectCode:nullableString,sessionId:id('ses').nullable(),smsTaskId:id('tsk').nullable(),replies:z.array(z.object({text:z.string(),ts:timestamp})).optional(),createdAt:timestamp});
export const adminAlert=z.object({id:id('alr'),type:z.string(),subjectType:z.string(),subjectId:z.string(),severity:z.enum(['info','warning','critical']),state:z.enum(['open','acked','resolved']),detail:z.unknown().refine(v=>v!==undefined),firstAt:timestamp,lastAt:timestamp,pushedAt:timestamp.nullable(),resolvedAt:timestamp.nullable()});
export const adminTelegramNotificationState=z.enum(['pending','sending','accepted','failed','unknown','suppressed']);
export const adminSmsListMessage=adminSmsMessage.extend({telegramForwardState:adminTelegramNotificationState.nullable().optional()});
export const adminAlertListItem=adminAlert.extend({telegramPushState:adminTelegramNotificationState.nullable().optional()});
export const adminAuditLog=z.object({id:id('aud'),action:z.string(),targetType:nullableString,targetId:nullableString,detail:z.unknown().refine(v=>v!==undefined),ip:nullableString,ts:timestamp});
export const adminSettings=z.object({inboundPlatform:platform,inboundRingTimeoutSec:z.number().refine(Number.isInteger),outboundUserAnswerTimeoutSec:z.number().refine(Number.isInteger),outboundCalleeAnswerTimeoutSec:z.number().refine(Number.isInteger),outboundCallbackRingTimeoutSec:z.number().refine(Number.isInteger),smsForward:z.boolean(),smsRatePerMin:z.number().refine(Number.isInteger).nullable(),defaultDeviceId:id('dev').nullable(),botLocale:locale,heartbeatSec:z.number().refine(Number.isInteger),offlineAfterSec:z.number().refine(Number.isInteger),alertPushIntervalSec:z.number().refine(Number.isInteger),earlyMediaThresholdDbfs:z.number()});
export const adminEventPayloads={'device.updated':adminDevice,'device.invalidated':z.object({deviceId:id('dev')}),'device.online':adminDevice,'device.offline':adminDevice,'sms.new':adminSmsMessage,'sms.forward.updated':z.object({platform:z.enum(['qq','telegram','email'])}).strict(),'telegram.notification.updated':z.object({kind:z.enum(['sms','alert'])}),'sms.task.updated':z.object({smsMessageId:id('sms'),task:adminSmsTask}),'call.updated':adminCallSession,'channel.updated':adminChannel,'channel.login.step':adminLoginPrompt.extend({platform}),'pairing.updated':z.object({platform,pairedUser:adminPairedUser.nullable()}),'alert.raised':adminAlert,'alert.resolved':adminAlert,'settings.updated':adminSettings} as const;
export const adminEvent=z.object({type:z.enum(adminEventTypes),ts:timestamp,data:z.unknown()}).transform((value,ctx)=>{const parsed=adminEventPayloads[value.type].safeParse(value.data); if (!parsed.success) {for(const issue of parsed.error.issues) ctx.addIssue({...issue,path:['data',...issue.path]}); return z.NEVER;} return {...value,data:parsed.data};});
export const adminPing=z.object({type:z.enum(['ping','pong'])});
