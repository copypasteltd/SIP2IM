import {createHash, randomUUID} from 'node:crypto';
import type pg from 'pg';
import {ulid} from 'ulid';
import {transaction,TransactionCommitUnknown,TransactionReleaseFailed} from '../db/pool.js';
import {normalizeNumber} from '../sms/create.js';
import {enqueueSmsTaskInvalidation} from '../sms/task-invalidation.js';
import {emailReasons, type EmailCapture, type EmailCommand, type EmailForwardProjection, type EmailIntent,
  type EmailMailboxPublic, type EmailReason, type EmailResult, type EmailStage, type Pop3Item, type SmtpMessage} from './types.js';

export interface EmailDeliveryClaim {
  message:SmtpMessage;
  beforeHandoff():Promise<void>;
  settle(result:EmailResult):Promise<void>;
}
export interface EmailForwardResult {
  schemaVersion:1; state:'prepared'|'handoff'|'accepted'|'rejected'|'unknown'|'suppressed';
  scope:EmailIntent; attemptId:string|null; reason:EmailReason; stage:EmailStage; settledAt:string|null; createdAt:string;
}
type Client=pg.PoolClient;
type Kind='sms'|'alert';
type DeliveryRow={result:unknown;deviceId?:string;peer?:string;body?:string;occurredAt?:Date|string;
  type?:string;severity?:string;subjectType?:string;subjectId?:string;firstAt?:Date|string;lastAt?:Date|string;open?:boolean;due?:boolean};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const reasons=new Set<string>(emailReasons);
const stages=new Set(['admission','handoff','settled','recovery']);
const states=new Set(['prepared','handoff','accepted','rejected','unknown','suppressed']);
const digest=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
const scopeOf=(c:EmailCapture):EmailIntent=>({installationId:c.scope.installationId,epoch:c.scope.epoch,revision:c.scope.revision});
const scopeArgs=(c:EmailCapture)=>[c.scope.installationId,c.scope.epoch,c.scope.revision];
const bounded=(n:number)=>Number.isInteger(n)?Math.max(1,Math.min(64,n)):16;
function object(v:unknown):v is Record<string,unknown>{return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function keys(v:Record<string,unknown>,names:string[]):boolean{return Object.keys(v).sort().join(',')===[...names].sort().join(',');}
function intent(v:unknown):v is EmailIntent {
  return object(v)&&keys(v,['installationId','epoch','revision'])&&typeof v.installationId==='string'&&uuid.test(v.installationId)
    &&typeof v.epoch==='string'&&uuid.test(v.epoch)&&Number.isSafeInteger(v.revision)&&Number(v.revision)>=0;
}
function iso(v:unknown):string|null {
  if(typeof v!=='string'||v.length>32||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(v))return null;
  const t=Date.parse(v);if(!Number.isFinite(t))return null;
  const normalized=new Date(t).toISOString();return normalized.slice(0,19)===v.slice(0,19)?normalized:null;
}
export function readEmailForwardResult(value:unknown):EmailForwardResult|null {
  if(!object(value)||!keys(value,['schemaVersion','state','scope','attemptId','reason','stage','settledAt','createdAt']))return null;
  try{if(Buffer.byteLength(JSON.stringify(value),'utf8')>2048)return null;}catch{return null;}
  if(value.schemaVersion!==1||typeof value.state!=='string'||!states.has(value.state)||!intent(value.scope)
    ||typeof value.reason!=='string'||!reasons.has(value.reason)||typeof value.stage!=='string'||!stages.has(value.stage)
    ||!(value.attemptId===null||typeof value.attemptId==='string'&&uuid.test(value.attemptId))||!iso(value.createdAt))return null;
  if(value.state==='prepared'||value.state==='handoff'){if(value.settledAt!==null)return null;}
  else if(!iso(value.settledAt))return null;
  if(['handoff','accepted','rejected','unknown'].includes(value.state)&&value.attemptId===null)return null;
  return value as unknown as EmailForwardResult;
}
/** Fixed allowlist; NULL and malformed legacy values remain unobserved, never queue work. */
export function readEmailForwardProjection(value:unknown):EmailForwardProjection|null {
  const r=readEmailForwardResult(value);if(!r)return null;
  return {schemaVersion:1,state:r.state==='prepared'?'not_observed':r.state==='handoff'?'unknown':r.state,
    reason:r.state==='prepared'?null:r.state==='handoff'?'UNKNOWN_RESULT':r.reason,stage:r.stage,
    settledAt:r.settledAt===null?null:iso(r.settledAt),noRetry:true};
}
/** Called ONLY in the new inbound-SMS transaction. No lock-order inversion, body copy or backfill. */
export async function prepareEmailSmsForward(client:Client,smsId:string,captured:EmailIntent|null):Promise<void> {
  if(captured===null)return;
  if(!intent(captured))throw new Error('EMAIL_INTENT_INVALID');
  await client.query(
    `WITH eligibility AS (SELECT EXISTS(SELECT 1 FROM email_configuration c WHERE c.id=true
      AND c.installation_id=$2::uuid AND c.epoch=$3::uuid AND c.revision=$4
      AND c.config->'enabled'='true'::jsonb AND c.config->'smsForwardEnabled'='true'::jsonb) AS current)
    UPDATE sms_message m SET email_forward_result=jsonb_build_object('schemaVersion',1,
      'state',CASE WHEN e.current AND d.enabled AND d.revoked_at IS NULL AND p.value='true'::jsonb THEN 'prepared' ELSE 'suppressed' END,
      'scope',$5::jsonb,'attemptId',NULL,
      'reason',CASE WHEN NOT e.current THEN 'CONFIG_CHANGED' WHEN d.enabled AND d.revoked_at IS NULL AND p.value='true'::jsonb THEN 'READY' ELSE 'DISABLED' END,
      'stage','admission','settledAt',CASE WHEN e.current AND d.enabled AND d.revoked_at IS NULL AND p.value='true'::jsonb THEN NULL::text
        ELSE to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
      'createdAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    FROM eligibility e,device d LEFT JOIN setting p ON p.key='sms_forward'
    WHERE m.id=$1 AND m.direction='in' AND m.email_forward_result IS NULL AND d.id=m.device_id`,
    [smsId,captured.installationId,captured.epoch,captured.revision,JSON.stringify(captured)]);
}
const columns={sms:{table:'sms_message',field:'email_forward_result'},alert:{table:'alert',field:'email_result'}} as const;
const dbCurrent=`c.id=true AND c.installation_id=$1::uuid AND c.epoch=$2::uuid AND c.revision=$3
  AND c.config->'enabled'='true'::jsonb`;
function same(a:EmailIntent,b:EmailIntent):boolean{return a.installationId===b.installationId&&a.epoch===b.epoch&&a.revision===b.revision;}
function commitUncertain(error:unknown):boolean {return error instanceof TransactionCommitUnknown||error instanceof TransactionReleaseFailed
  ||error instanceof AggregateError&&error.errors.some(commitUncertain);}
function commandValid(c:EmailCapture,x:EmailCommand):boolean {
  if(!object(x)||!keys(x,['installationId','epoch','keyId','requestId','issuedAt','expiresAt','deviceId','simId','to','body']))return false;
  const to=typeof x.to==='string'?normalizeNumber(x.to):null;
  return x.installationId===c.scope.installationId&&x.epoch===c.scope.epoch&&x.keyId===c.scope.keyId
    &&uuid.test(x.requestId)&&/^dev_[0-9A-HJKMNP-TV-Z]{26}$/.test(x.deviceId)&&/^sim_[0-9A-HJKMNP-TV-Z]{26}$/.test(x.simId)
    &&Number.isSafeInteger(x.issuedAt)&&Number.isSafeInteger(x.expiresAt)&&x.issuedAt>=0
    &&x.expiresAt-x.issuedAt>=60000&&x.expiresAt-x.issuedAt<=600000&&to?.kind==='e164'&&to.number===x.to
    &&typeof x.body==='string'&&x.body.length>0&&x.body.length<=1000&&!x.body.includes('\0')
    &&!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(x.body);
}

export class EmailRepository {
  constructor(private readonly pool:pg.Pool,private readonly options:{assertOwnership:()=>void;now?:()=>number}){}
  private assert(c?:EmailCapture):void {this.options.assertOwnership();c?.assertCurrent();}
  private transact<T>(work:(client:Client)=>Promise<T>,c?:EmailCapture):Promise<T> {
    this.assert(c);
    return transaction(this.pool,async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await client.query('SET LOCAL synchronous_commit = on');this.assert(c);return work(client);
    },()=>this.assert(c));
  }
  private async current(client:Client,c:EmailCapture,feature:'smsForwardEnabled'|'smsCommandsEnabled'|'alertsEnabled'):Promise<boolean> {
    this.assert(c);
    const r=await client.query(`SELECT 1 FROM email_configuration c WHERE `+dbCurrent+` AND c.config->($4::text)='true'::jsonb FOR SHARE`,[...scopeArgs(c),feature]);
    this.assert(c);return r.rowCount===1;
  }
  private async smsAllowed(client:Client,c:EmailCapture,deviceId:string):Promise<boolean> {
    if(!await this.current(client,c,'smsForwardEnabled'))return false;
    const policy=await client.query("SELECT 1 FROM setting WHERE key='sms_forward' AND value='true'::jsonb FOR SHARE");this.assert(c);
    if(policy.rowCount!==1)return false;
    const device=await client.query('SELECT 1 FROM device WHERE id=$1 AND enabled AND revoked_at IS NULL FOR SHARE',[deviceId]);
    this.assert(c);return device.rowCount===1;
  }
  /** Must finish before runtime admits new work. Recovery settles only existing intents. */
  async recoverInterrupted():Promise<void> {
    await this.transact(async client=>{
      for(const {table,field} of Object.values(columns)){
        this.assert();
        await client.query(`UPDATE `+table+` SET `+field+`=`+field+`||jsonb_build_object(
          'state',CASE WHEN `+field+`->>'state'='handoff' THEN 'unknown' ELSE 'suppressed' END,
          'reason',CASE WHEN `+field+`->>'state'='handoff' THEN 'INTERRUPTED_AFTER_HANDOFF' ELSE 'INTERRUPTED_BEFORE_HANDOFF' END,
          'stage','recovery','settledAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          WHERE `+field+`->>'state' IN ('prepared','handoff')`);
      }
    });
  }
  async discoverSms(limit=16):Promise<string[]> {
    this.assert();
    const r=await this.pool.query<{id:string}>("SELECT id FROM sms_message WHERE direction='in' AND email_forward_result->>'state'='prepared' AND email_forward_result->'attemptId'='null'::jsonb ORDER BY created_at,id LIMIT $1",[bounded(limit)]);
    this.assert();return r.rows.map(x=>x.id);
  }
  async discoverAlerts(limit=16):Promise<string[]> {
    this.assert();
    const r=await this.pool.query<{id:string}>(`SELECT a.id FROM alert a WHERE a.state='open' AND (a.email_result->>'state'='prepared'
      AND a.email_result->'attemptId'='null'::jsonb OR a.email_result->>'state'='accepted' AND EXISTS(
        SELECT 1 FROM email_configuration c WHERE c.id=true AND c.config->'enabled'='true'::jsonb AND c.config->'alertsEnabled'='true'::jsonb
          AND a.email_result->'scope'=jsonb_build_object('installationId',c.installation_id,'epoch',c.epoch,'revision',c.revision)
          AND (a.email_result->>'settledAt')::timestamptz<=clock_timestamp()-make_interval(secs=>(c.config->'alerts'->>'reminderIntervalSec')::integer)))
      ORDER BY a.first_at,a.id LIMIT $1`,[bounded(limit)]);
    this.assert();return r.rows.map(x=>x.id);
  }
  claimSms(id:string,c:EmailCapture):Promise<EmailDeliveryClaim|null>{return this.claim('sms',id,c);}
  claimAlert(id:string,c:EmailCapture):Promise<EmailDeliveryClaim|null>{return this.claim('alert',id,c);}
  private async claim(kind:Kind,id:string,c:EmailCapture):Promise<EmailDeliveryClaim|null> {
    const meta=columns[kind];let claimed:EmailForwardResult|null=null;let row:DeliveryRow|undefined;
    const ok=await this.transact(async client=>{
      const current=await this.current(client,c,kind==='sms'?'smsForwardEnabled':'alertsEnabled');
      if(kind==='sms'){
        row=(await client.query<DeliveryRow>(`SELECT email_forward_result AS result,device_id AS "deviceId",peer,body,occurred_at AS "occurredAt" FROM sms_message WHERE id=$1 AND direction='in'`,[id])).rows[0];
        if(row&&current&&!await this.smsAllowed(client,c,row.deviceId!))return this.suppress(client,kind,id,'DISABLED');
      }
      const selected=kind==='sms'
        ? await client.query<DeliveryRow>("SELECT email_forward_result AS result,device_id AS \"deviceId\",peer,body,occurred_at AS \"occurredAt\" FROM sms_message WHERE id=$1 AND direction='in' FOR UPDATE",[id])
        : await client.query<DeliveryRow>(`SELECT email_result AS result,type,severity,subject_type AS "subjectType",subject_id AS "subjectId",
          first_at AS "firstAt",last_at AS "lastAt",state='open' AND resolved_at IS NULL AS open,
          (email_result->>'settledAt')::timestamptz<=clock_timestamp()-make_interval(secs=>$2::integer) AS due FROM alert WHERE id=$1 FOR UPDATE`,[id,c.config.alerts.reminderIntervalSec]);
      this.assert(c);row=selected.rows[0];const original=readEmailForwardResult(row?.result);
      if(!original)return false;
      if(!current||!same(original.scope,scopeOf(c)))return this.suppress(client,kind,id,'CONFIG_CHANGED');
      if(kind==='alert'&&(!row!.open||row!.severity==='info'||c.config.alerts.minSeverity==='critical'&&row!.severity!=='critical'))return this.suppress(client,kind,id,'DISABLED');
      if(original.state==='accepted'&&kind==='alert'&&row!.due){
        claimed={...original,state:'prepared',attemptId:randomUUID(),reason:'READY',stage:'admission',settledAt:null,createdAt:this.isoNow()};
      }else if(original.state==='prepared'&&original.attemptId===null){claimed={...original,attemptId:randomUUID()};}
      else return false;
      this.assert(c);
      const updated=await client.query(`UPDATE `+meta.table+` SET `+meta.field+`=$2::jsonb WHERE id=$1 AND `+meta.field+`=$3::jsonb`,[id,JSON.stringify(claimed),JSON.stringify(original)]);
      this.assert(c);return updated.rowCount===1;
    },c);
    if(!ok||!claimed||!row)return null;
    const original=claimed as EmailForwardResult;const message=this.message(kind,id,row,c,original.attemptId!);
    let gateStarted=false;let gateCommitted=false;let settled=false;
    return {message,beforeHandoff:async()=>{
      if(gateStarted||settled)throw new Error('EMAIL_HANDOFF_ALREADY_ATTEMPTED');gateStarted=true;
      const confirmed=await this.transact(async client=>{
        const allowed=kind==='sms'?await this.smsAllowed(client,c,row!.deviceId!):await this.current(client,c,'alertsEnabled');
        if(!allowed)return false;
        const state=kind==='alert'?" AND state='open' AND resolved_at IS NULL":"";
        const result=await client.query(`UPDATE `+meta.table+` SET `+meta.field+`=`+meta.field+`||'{"state":"handoff","stage":"handoff"}'::jsonb
          WHERE id=$1 AND `+meta.field+`=$2::jsonb`+state,[id,JSON.stringify(original)]);
        this.assert(c);return result.rowCount===1;
      },c);
      if(!confirmed)throw new Error('EMAIL_HANDOFF_REFUSED');gateCommitted=true;this.assert(c);
    },settle:async result=>{
      if(settled)return;settled=true;
      // Updating the original identity is safe even if its configuration was retired. This never authorizes another send.
      const valid=['accepted','rejected','unknown','suppressed'].includes(result.outcome)&&reasons.has(result.reason)&&stages.has(result.stage);
      const outcome=valid&&(['rejected','suppressed'].includes(result.outcome)||gateCommitted)?result.outcome:'unknown';
      const reason=valid?result.reason:'UNKNOWN_RESULT';
      this.assert();
      await transaction(this.pool,async client=>{
        await client.query('SET LOCAL synchronous_commit = on');this.assert();
        await client.query(`UPDATE `+meta.table+` SET `+meta.field+`=`+meta.field+`||jsonb_build_object(
          'state',CASE WHEN `+meta.field+`->>'state'='handoff' AND $3='suppressed' THEN 'unknown' ELSE $3::text END,
          'reason',CASE WHEN `+meta.field+`->>'state'='handoff' AND $3='suppressed' THEN 'UNKNOWN_RESULT' ELSE $4::text END,
          'stage',$5::text,'settledAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          WHERE id=$1 AND `+meta.field+`->>'attemptId'=$2 AND `+meta.field+`->'scope'=$6::jsonb
            AND `+meta.field+`->>'state' IN ('prepared','handoff')`,[id,original.attemptId,outcome,reason,valid?result.stage:'settled',JSON.stringify(original.scope)]);this.assert();
      },()=>this.assert());
    }};
  }
  private async suppress(client:Client,kind:Kind,id:string,reason:EmailReason):Promise<false> {
    const {table,field}=columns[kind];this.assert();
    await client.query(`UPDATE `+table+` SET `+field+`=`+field+`||jsonb_build_object('state','suppressed','reason',$2::text,
      'stage','admission','settledAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
      WHERE id=$1 AND `+field+`->>'state' IN ('prepared','accepted')`,[id,reason]);return false;
  }
  private isoNow():string{return new Date(this.options.now?.()??Date.now()).toISOString();}
  private message(kind:Kind,id:string,row:DeliveryRow,c:EmailCapture,attemptId:string):SmtpMessage {
    const when=(v:unknown)=>v instanceof Date?v.toISOString():typeof v==='string'&&iso(v)?iso(v)!:'unobserved';
    const text=kind==='sms'?['SIP2IM received SMS',`Device: `+row.deviceId,`From: `+row.peer,`Occurred: `+when(row.occurredAt),'',row.body??''].join('\n')
      :['SIP2IM active alert',`Type: `+row.type,`Severity: `+row.severity,`Subject: `+row.subjectType+':'+row.subjectId,`First: `+when(row.firstAt),`Last: `+when(row.lastAt),'Console: /alerts'].join('\n');
    return {from:c.config.smtp.from,to:[...c.config.smtp.recipients],subject:kind==='sms'?'SIP2IM received SMS':'SIP2IM active alert',text,
      messageId:'<'+digest(id+':'+attemptId)+'@sip2im.invalid>'};
  }

  async readMailbox():Promise<EmailMailboxPublic> {
    this.assert();
    const r=await this.pool.query<{initialized:boolean;blocked_reason:EmailReason|null;observedAt:string|null}>(`SELECT m.initialized,m.blocked_reason,
      floor(extract(epoch from m.observed_at)*1000) AS "observedAt" FROM email_mailbox_state m JOIN email_configuration c ON c.id=m.id AND c.epoch=m.epoch WHERE m.id=true`);
    this.assert();const row=r.rows[0];return !row?{state:'uninitialized',reason:'BASELINE_REQUIRED',observedAt:null}
      :{state:row.blocked_reason?'blocked':row.initialized?'ready':'uninitialized',reason:row.blocked_reason??(row.initialized?'READY':'BASELINE_REQUIRED'),
        observedAt:row.observedAt===null?null:Number(row.observedAt)};
  }
  async blockMailbox(c:EmailCapture,reason:EmailReason):Promise<void> {
    if(!reasons.has(reason))throw new Error('MAILBOX_INVALID');
    await this.transact(async client=>{
      if(!await this.current(client,c,'smsCommandsEnabled'))throw new Error('CONFIG_CHANGED');
      await client.query('UPDATE email_mailbox_state SET blocked_reason=$2,observed_at=clock_timestamp() WHERE id=true AND epoch=$1::uuid',[c.scope.epoch,reason]);
    },c);
  }
  async beginUidl(c:EmailCapture,list:Pop3Item[]):Promise<{baseline:boolean;activatedAt:number;newItems:Pop3Item[]}> {
    this.assert(c);const failure=this.listFailure(list);
    if(failure){await this.blockMailbox(c,failure);throw new Error(failure);}
    const hashes=list.map(x=>digest(x.uidl));
    return this.transact(async client=>{
      if(!await this.current(client,c,'smsCommandsEnabled'))throw new Error('CONFIG_CHANGED');
      const r=await client.query<{initialized:boolean;activatedAt:string|null;seen_uidls:string[];blocked_reason:EmailReason|null}>(`SELECT initialized,
        floor(extract(epoch from activated_at)*1000) AS "activatedAt",seen_uidls,blocked_reason FROM email_mailbox_state WHERE id=true AND epoch=$1::uuid FOR UPDATE`,[c.scope.epoch]);
      this.assert(c);const row=r.rows[0];if(!row)throw new Error('BASELINE_REQUIRED');if(row.blocked_reason)throw new Error(row.blocked_reason);
      if(!row.initialized){
        const result=await client.query<{activatedAt:string}>(`UPDATE email_mailbox_state SET initialized=true,activated_at=date_trunc('milliseconds',clock_timestamp()),
          seen_uidls=$2::jsonb,observed_at=clock_timestamp() WHERE id=true AND epoch=$1::uuid
          RETURNING floor(extract(epoch from activated_at)*1000) AS "activatedAt"`,[c.scope.epoch,JSON.stringify(hashes)]);
        return {baseline:true,activatedAt:Number(result.rows[0]!.activatedAt),newItems:[]};
      }
      const seen=new Set(row.seen_uidls);const retained=hashes.filter(x=>seen.has(x));
      // Never mark unprocessed candidates as seen: a 16-item poll cannot consume the rest of the listing.
      await client.query('UPDATE email_mailbox_state SET seen_uidls=$2::jsonb,observed_at=clock_timestamp() WHERE id=true AND epoch=$1::uuid',[c.scope.epoch,JSON.stringify(retained)]);
      return {baseline:false,activatedAt:Number(row.activatedAt),newItems:list.filter((_,i)=>!seen.has(hashes[i]!)).slice(0,16)};
    },c);
  }
  private listFailure(list:Pop3Item[]):EmailReason|null {
    if(!Array.isArray(list))return 'MAILBOX_INVALID';if(list.length>2048)return 'MAILBOX_LIMIT';
    const uidls=new Set<string>();const numbers=new Set<number>();
    for(const x of list){
      if(!object(x)||!Number.isSafeInteger(x.number)||x.number<1||numbers.has(x.number)||typeof x.uidl!=='string'
        ||!/^[\x21-\x7e]{1,70}$/.test(x.uidl)||uidls.has(x.uidl)||x.size!==undefined&&(!Number.isSafeInteger(x.size)||x.size<0))return 'MAILBOX_INVALID';
      if(x.size!==undefined&&x.size>131072)return 'MAILBOX_LIMIT';uidls.add(x.uidl);numbers.add(x.number);
    }
    return null;
  }
  async markUidl(c:EmailCapture,uidl:string):Promise<void> {
    if(!/^[\x21-\x7e]{1,70}$/.test(uidl))throw new Error('MAILBOX_INVALID');
    await this.transact(async client=>{
      if(!await this.current(client,c,'smsCommandsEnabled'))throw new Error('CONFIG_CHANGED');
      const r=await client.query<{seen_uidls:string[];initialized:boolean;blocked_reason:EmailReason|null}>(
        'SELECT seen_uidls,initialized,blocked_reason FROM email_mailbox_state WHERE id=true AND epoch=$1::uuid FOR UPDATE',[c.scope.epoch]);
      this.assert(c);const row=r.rows[0];if(!row?.initialized||row.blocked_reason)throw new Error(row?.blocked_reason??'BASELINE_REQUIRED');
      const hash=digest(uidl);if(row.seen_uidls.includes(hash))return;if(row.seen_uidls.length>=2048)throw new Error('MAILBOX_LIMIT');
      await client.query('UPDATE email_mailbox_state SET seen_uidls=$2::jsonb,observed_at=clock_timestamp() WHERE id=true AND epoch=$1::uuid',[c.scope.epoch,JSON.stringify([...row.seen_uidls,hash])]);
    },c);
  }

  async acceptCommand(c:EmailCapture,x:EmailCommand):Promise<{state:'queued'|'duplicate'|'rejected'|'conflict';deviceId?:string}> {
    this.assert(c);if(!commandValid(c,x))return {state:'rejected'};
    const key='email:'+x.installationId+':'+x.requestId.toLowerCase();
    const hash=digest(JSON.stringify([1,x.installationId,x.epoch,x.keyId,x.requestId,x.issuedAt,x.expiresAt,x.deviceId,x.simId,x.to,x.body]));
    const selectExisting=`SELECT t.payload_hash AS hash,m.device_id AS "deviceId",t.origin,t.state,t.local_failure AS "localFailure"
      FROM sms_task t JOIN sms_message m ON m.id=t.sms_message_id WHERE t.idempotency_key=$1`;
    type Existing={hash:string;deviceId:string;origin:string;state:string;localFailure:boolean};
    const replay=(r:Existing):{state:'duplicate'|'rejected'|'conflict';deviceId?:string}=>r.hash!==hash||r.origin!=='email'?{state:'conflict'}
      :r.state==='failed'&&r.localFailure?{state:'rejected',deviceId:r.deviceId}:{state:'duplicate',deviceId:r.deviceId};
    try{return await this.transact(async client=>{
      if(!await this.current(client,c,'smsCommandsEnabled'))return {state:'rejected'};
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[key]);this.assert(c);
      const existing=await client.query<Existing>(selectExisting,[key]);
      if(existing.rows[0])return replay(existing.rows[0]);
      // Preserve a verified, rejected request on its original outgoing SMS/task, not an inbox ledger.
      // Lock the exact identities even when currently offline/paused/unready; those conditions cannot turn a replay into a later send.
      const device=await client.query('SELECT id FROM device WHERE id=$1 FOR UPDATE',[x.deviceId]);
      this.assert(c);if(device.rowCount!==1)return {state:'rejected'};
      const sim=await client.query('SELECT id FROM sim WHERE id=$1 AND device_id=$2 FOR UPDATE',[x.simId,x.deviceId]);
      this.assert(c);if(sim.rowCount!==1)return {state:'rejected'};
      const fresh=await client.query(`SELECT 1 FROM sim s JOIN device d ON d.id=s.device_id JOIN email_mailbox_state m ON m.id=true AND m.epoch=$3::uuid
        WHERE s.id=$1 AND s.device_id=$2 AND s.retired_at IS NULL AND s.state='ready' AND NOT s.needs_review
        AND s.last_seen_at BETWEEN clock_timestamp()-interval '2 hours' AND clock_timestamp()
        AND d.online AND d.enabled AND NOT d.paused AND d.revoked_at IS NULL AND m.initialized AND m.blocked_reason IS NULL
        AND to_timestamp($4::double precision/1000)>=m.activated_at AND to_timestamp($4::double precision/1000)<=clock_timestamp()+interval '30 seconds'
        AND to_timestamp($5::double precision/1000)>clock_timestamp()`,[x.simId,x.deviceId,x.epoch,x.issuedAt,x.expiresAt]);
      this.assert(c);let refusal:string|null=fresh.rowCount===1?null:'SIM_NOT_READY';
      if(refusal===null){
        const cap=await client.query<{value:unknown}>("SELECT value FROM access_setting WHERE key='sms_queue_limit'");
        const value=cap.rows[0]?.value;const limit=typeof value==='number'&&Number.isInteger(value)&&value>0?Math.min(10,value):8;
        const count=await client.query<{n:number}>(`SELECT count(*)::integer AS n FROM sms_task t JOIN sms_message m ON m.id=t.sms_message_id
          WHERE m.sim_id=$1 AND m.direction='out' AND t.state IN ('queued','dispatched','accepted')`,[x.simId]);
        this.assert(c);if(!count.rows[0]||count.rows[0].n>=limit)refusal='QUEUE_FULL';
      }
      const messageId='sms_'+ulid();const taskId='tsk_'+ulid();
      this.assert(c);
      await client.query(`INSERT INTO sms_message(id,device_id,sim_id,direction,peer,peer_kind,body,occurred_at) VALUES($1,$2,$3,'out',$4,'e164',$5,clock_timestamp())`,[messageId,x.deviceId,x.simId,x.to,x.body]);
      this.assert(c);
      // Final database-clock expiry check is after every possible row-lock wait.
      const inserted=await client.query<{state:string}>(`INSERT INTO sms_task(id,sms_message_id,origin,origin_ref,state,idempotency_key,email_scope,email_request_id,payload_hash,expires_at,error_code,local_failure)
        SELECT $1,$2,'email',$3,CASE WHEN $9::text IS NULL AND to_timestamp($8::double precision/1000)>clock_timestamp() THEN 'queued' ELSE 'failed' END,
          $4,$5::jsonb,$6::uuid,$7,to_timestamp($8::double precision/1000),
          CASE WHEN to_timestamp($8::double precision/1000)<=clock_timestamp() THEN 'EXPIRED' ELSE $9::text END,
          ($9::text IS NOT NULL OR to_timestamp($8::double precision/1000)<=clock_timestamp()) RETURNING state`,
        [taskId,messageId,x.installationId,key,JSON.stringify(scopeOf(c)),x.requestId,hash,x.expiresAt,refusal]);
      if(inserted.rowCount!==1)throw new Error('EMAIL_COMMAND_NOT_RECORDED');
      await enqueueSmsTaskInvalidation(client,taskId);this.assert(c);
      return {state:inserted.rows[0]!.state==='queued'?'queued':'rejected',deviceId:x.deviceId};
    },c);}catch(error){
      if(!commitUncertain(error))throw error;
      // A missing readback cannot prove that an uncertain COMMIT did not happen; never submit another UUID or report safe failure.
      const existing=await this.pool.query<Existing>(selectExisting,[key]);
      if(!existing.rows[0])throw error;return replay(existing.rows[0]);
    }
  }
}
