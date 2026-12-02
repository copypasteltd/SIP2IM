import type pg from 'pg';
import {businessScope, type BusinessScope} from '@voipgw/protocol';

export const SMS_FORWARD_REASONS = ['disabled','not_paired','not_ready','identity_changed','ownership_lost',
  'reauth_required','auth_failed','unsupported','upstream_rejected','transport_unknown','commit_unknown',
  'interrupted_before_handoff','interrupted_after_handoff','accepted','unknown'] as const;
export type SmsForwardPublicReason = typeof SMS_FORWARD_REASONS[number];
export type SmsForwardState = 'not_observed'|'suppressed'|'rejected'|'unknown'|'accepted';
export type SmsForwardStage = 'admission'|'handoff'|'settled'|'recovery';
export interface SmsForwardPublicProjection {
  schemaVersion: 1; state: SmsForwardState; reason: SmsForwardPublicReason|null;
  stage: SmsForwardStage|null; settledAt: string|null; noRetry: true;
}
/** Captured by the caller for a NEW inbound transaction; never reconstructed from old rows. */
export interface SmsForwardIntentScope {accountId:string; authEpoch:string|null; scope:BusinessScope|null; blockedReason?:'reauth_required'|'not_ready'}
export type SmsForwardIntent=SmsForwardIntentScope|{suppressedReason:SmsForwardPublicReason}|null;
export interface SmsForwardScope extends SmsForwardIntentScope {pairId:string|null; policyRevision:string|null}
export interface SmsForwardResult {
  schemaVersion:1; state:SmsForwardState|'prepared'|'handoff'; scope:SmsForwardScope|null;
  attemptId:string|null; reason:SmsForwardPublicReason|null; stage:SmsForwardStage|null;
  settledAt:string|null; noRetry:true;
}
const reasons = new Set<string>(SMS_FORWARD_REASONS);
const states = new Set<string>(['not_observed','suppressed','rejected','unknown','accepted','prepared','handoff']);
const stages = new Set<string>(['admission','handoff','settled','recovery']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const safeId = (value:unknown):value is string => typeof value==='string' && value.length>0 && value.length<=256 && !/[\u0000-\u001f\u007f]/.test(value);
function iso(value:unknown):string|null {
  if(typeof value!=='string'||value.length>64||!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00(?::00)?)$/.test(value))return null;
  const time=Date.parse(value);if(!Number.isFinite(time))return null;
  const normalized=new Date(time).toISOString();return normalized.slice(0,10)===value.slice(0,10)?normalized:null;
}
/** Strict internal readback: do not accept arbitrary JSON or unbounded/free-text fields. */
export function readSmsForwardResult(value:unknown):SmsForwardResult|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const r=value as Record<string,unknown>;
  try{if(Buffer.byteLength(JSON.stringify(r),'utf8')>2048)return null;}catch{return null;}
  if(Object.keys(r).sort().join(',')!=='attemptId,noRetry,reason,schemaVersion,scope,settledAt,stage,state'||r.schemaVersion!==1||r.noRetry!==true||typeof r.state!=='string'||!states.has(r.state)
    || !(r.reason===null||typeof r.reason==='string'&&reasons.has(r.reason))
    || !(r.stage===null||typeof r.stage==='string'&&stages.has(r.stage))
    || !(r.attemptId===null||typeof r.attemptId==='string'&&uuid.test(r.attemptId))
    || !(r.settledAt===null||iso(r.settledAt)!==null))return null;
  if((r.state==='prepared'||r.state==='handoff')&&r.settledAt!==null)return null;
  if(r.state==='handoff'&&r.attemptId===null)return null;
  if(['suppressed','rejected','unknown','accepted'].includes(r.state)&&r.settledAt===null)return null;
  if(r.scope===null&&['prepared','handoff','accepted','rejected'].includes(r.state))return null;
  if(r.scope!==null){
    if(typeof r.scope!=='object'||Array.isArray(r.scope))return null;
    const s=r.scope as Record<string,unknown>;
    if(Object.keys(s).sort().join(',')!=='accountId,authEpoch,pairId,policyRevision,scope'||!safeId(s.accountId)
      || !(s.authEpoch===null||typeof s.authEpoch==='string'&&uuid.test(s.authEpoch))
      || !(s.pairId===null||safeId(s.pairId))||!(s.policyRevision===null||iso(s.policyRevision)!==null)
      || !(s.scope===null||businessScope.safeParse(s.scope).success))return null;
    if(s.scope===null&&s.authEpoch!==null)return null;
    if(s.scope!==null&&((s.scope as BusinessScope).accountId!==s.accountId||(s.scope as BusinessScope).authEpoch!==s.authEpoch))return null;
  }
  return r as unknown as SmsForwardResult;
}
/** API allowlist; legacy NULL never becomes pending, an intent, or evidence of delivery. */
export function projectSmsForwardResult(value:unknown):SmsForwardPublicProjection|null {
  const r=readSmsForwardResult(value); if(!r)return null;
  const state=r.state==='prepared'?'not_observed':r.state==='handoff'?'unknown':r.state;
  return {schemaVersion:1,state,reason:r.state==='prepared'?null:r.state==='handoff'?'transport_unknown':r.reason,
    stage:r.stage,settledAt:r.settledAt===null?null:iso(r.settledAt),noRetry:true};
}
export function sameSmsForwardScope(a:SmsForwardIntentScope,b:SmsForwardIntentScope):boolean {
  if(a.accountId!==b.accountId||a.authEpoch!==b.authEpoch)return false;
  const x=a.scope,y=b.scope;
  return x===null?y===null:y!==null&&x.instanceId===y.instanceId&&x.connectionId===y.connectionId&&x.accountId===y.accountId&&x.authEpoch===y.authEpoch;
}
export function settledSmsForwardResult(original:SmsForwardResult,state:SmsForwardState,reason:SmsForwardPublicReason,
  stage:SmsForwardStage='settled'):SmsForwardResult {
  return {...original,state,reason,stage,settledAt:new Date().toISOString(),noRetry:true};
}

/** One statement snapshot under ingress's device lock; no channel/pair locks and no body copy. */
export async function prepareQqSmsForward(client:pg.PoolClient,smsId:string,intent:Exclude<SmsForwardIntent,null>):Promise<void> {
  if('suppressedReason' in intent){
    if(!reasons.has(intent.suppressedReason))throw new Error('QQ_FORWARD_INTENT_INVALID');
    const projection:SmsForwardResult={schemaVersion:1,state:'suppressed',scope:null,attemptId:null,reason:intent.suppressedReason,
      stage:'admission',settledAt:new Date().toISOString(),noRetry:true};
    const changed=await client.query("UPDATE sms_message SET qq_forward_result=$2::jsonb WHERE id=$1 AND direction='in' AND qq_forward_result IS NULL",[smsId,JSON.stringify(projection)]);
    if(changed.rowCount!==1)throw new Error('QQ_FORWARD_INTENT_NOT_WRITTEN');return;
  }
  if(!safeId(intent.accountId)||(intent.authEpoch!==null&&!uuid.test(intent.authEpoch))
    || (intent.scope!==null&&(!businessScope.safeParse(intent.scope).success||intent.scope.accountId!==intent.accountId||intent.scope.authEpoch!==intent.authEpoch)))throw new Error('QQ_FORWARD_INTENT_INVALID');
  const scope:SmsForwardScope={accountId:intent.accountId,authEpoch:intent.authEpoch,scope:intent.scope,pairId:null,policyRevision:null};
  const changed=await client.query(`WITH eligibility AS (
    SELECT (SELECT p.id FROM paired_user p WHERE p.platform='qq' AND p.revoked_at IS NULL
      AND (p.account_id IS NULL OR p.account_id=$2) LIMIT 1) AS pair_id,
      (SELECT to_char(s.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00' FROM setting s
        WHERE s.key='sms_forward' AND s.value='true'::jsonb) AS policy_revision,
      EXISTS(SELECT 1 FROM channel c WHERE c.platform='qq' AND c.state='logged_in' AND c.self_id=$2) AS account_current
  ) UPDATE sms_message m SET qq_forward_result=jsonb_build_object(
      'schemaVersion',1,'state',CASE WHEN e.pair_id IS NOT NULL AND e.policy_revision IS NOT NULL AND e.account_current AND $4::text IS NULL THEN 'prepared' ELSE 'suppressed' END,
      'scope',$3::jsonb||jsonb_build_object('pairId',e.pair_id,'policyRevision',e.policy_revision),
      'attemptId',NULL,'reason',CASE WHEN e.pair_id IS NOT NULL AND e.policy_revision IS NOT NULL AND e.account_current AND $4::text IS NULL THEN NULL::text ELSE COALESCE($4::text,'not_ready') END,
      'stage','admission','settledAt',CASE WHEN e.pair_id IS NOT NULL AND e.policy_revision IS NOT NULL AND e.account_current AND $4::text IS NULL THEN NULL::text ELSE to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
      'noRetry',true) FROM eligibility e WHERE m.id=$1 AND m.direction='in' AND m.qq_forward_result IS NULL`,
    [smsId,intent.accountId,JSON.stringify(scope),intent.blockedReason??null]);
  if(changed.rowCount!==1)throw new Error('QQ_FORWARD_INTENT_NOT_WRITTEN');
}

/** Only NEW SMS rows with an actual newly-enqueued notification get a versioned intent. */
export async function prepareTelegramSmsForward(client:pg.PoolClient,smsId:string):Promise<void> {
  const changed=await client.query(`UPDATE sms_message m SET telegram_forward_result=jsonb_build_object(
    'schemaVersion',1,'state','prepared','scope',jsonb_build_object('accountId',n.account_id,'authEpoch',NULL,
      'scope',NULL,'pairId',n.paired_user_id,'policyRevision',NULL),'attemptId',NULL,'reason',NULL,
    'stage','admission','settledAt',NULL,'noRetry',true) FROM telegram_notification n
    WHERE m.id=$1 AND m.direction='in' AND m.telegram_forward_result IS NULL AND n.sms_message_id=m.id AND n.kind='sms'`,[smsId]);
  if(changed.rowCount!==0&&changed.rowCount!==1)throw new Error('TELEGRAM_FORWARD_INTENT_NOT_WRITTEN');
}

/** The existing notification claim owns this one-way marker; no legacy NULL discovery. */
export async function handoffTelegramSmsForward(client:pg.PoolClient,notificationId:string,attemptId:string):Promise<void> {
  const changed=await client.query(`UPDATE sms_message m SET telegram_forward_result=m.telegram_forward_result||jsonb_build_object(
    'state','handoff','attemptId',$2::text,'stage','handoff') FROM telegram_notification n
    WHERE n.id=$1::bigint AND n.kind='sms' AND n.sms_message_id=m.id
      AND m.telegram_forward_result->>'schemaVersion'='1' AND m.telegram_forward_result->>'state'='prepared'
      AND m.telegram_forward_result->'scope'->>'accountId'=n.account_id
      AND m.telegram_forward_result->'scope'->>'pairId'=n.paired_user_id`,[notificationId,attemptId]);
  if(changed.rowCount!==0&&changed.rowCount!==1)throw new Error('TELEGRAM_FORWARD_CLAIM_UNCONFIRMED');
}

/** Settle only a pre-existing versioned intent. Never backfill legacy notification rows. */
export async function settleTelegramSmsForward(client:pg.PoolClient,notificationId:string,state:SmsForwardState,
  reason:SmsForwardPublicReason,stage:SmsForwardStage='settled'):Promise<void> {
  const changed=await client.query(`UPDATE sms_message m SET telegram_forward_result=m.telegram_forward_result||jsonb_build_object(
    'state',$2::text,'reason',$3::text,'stage',$4::text,
    'settledAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'noRetry',true)
    FROM telegram_notification n WHERE n.id=$1::bigint AND n.kind='sms' AND n.sms_message_id=m.id
      AND m.telegram_forward_result->>'schemaVersion'='1' AND m.telegram_forward_result->>'state' IN ('prepared','handoff')
      AND m.telegram_forward_result->'scope'->>'accountId'=n.account_id
      AND m.telegram_forward_result->'scope'->>'pairId'=n.paired_user_id`,[notificationId,state,reason,stage]);
  if(changed.rowCount!==0&&changed.rowCount!==1)throw new Error('TELEGRAM_FORWARD_SETTLEMENT_UNCONFIRMED');
}
