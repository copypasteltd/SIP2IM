import type pg from 'pg';
import { PairingService } from './pairing-service.js';
import { PairingRepository } from './pairing-repo.js';
import { normalizeNumber } from '../sms/create.js';
import {randomUUID} from 'node:crypto';
import {businessResult} from '@voipgw/protocol';
import {transaction,TransactionCommitUnknown,TransactionReleaseFailed} from '../db/pool.js';
import {AdapterAdmissionRejected,type AdapterAck,type AdapterQqTextAttachment} from './adapter-manager.js';
import {readSmsForwardResult,sameSmsForwardScope,settledSmsForwardResult,type SmsForwardPublicProjection,
  type SmsForwardPublicReason,type SmsForwardResult,type SmsForwardScope,projectSmsForwardResult} from './sms-forward-results.js';

/**
 * QQ private text (simple path, D05): pairing, SMS commands, call requests and SMS forwarding.
 * Replies and forwards are best effort; an unconfirmed send is never retried (C08). The only
 * records kept are the SMS and call records themselves (D08).
 */
export interface QqTextDeps {
  pool: pg.Pool;
  features: { smsCommands: boolean; smsForward: boolean };
  capture(): AdapterQqTextAttachment|null;
  /** Identity observation only: an auth latch caused by this ACK must not erase its result. */
  currentScope?(): import('./sms-forward-results.js').SmsForwardIntentScope|null;
  assertAdmission():void;
  assertOwnership():void;
  /** Invalidation only; no SMS contents or adapter exception text. */
  publish?():Promise<void>;
  maxInflight?:number;
  createSms(key: string, simId: string, to: string, body: string): Promise<{ deviceId: string; conflict: boolean } | null>;
  wakeDevice(deviceId: string): void;
  callCommand?(payload: unknown): boolean;
  /** Result follow-up polling; tests shorten it. */
  resultPoll?: { intervalMs: number; timeoutMs: number };
}
type Message = { senderId?: unknown; senderName?: unknown; text?: unknown; chatType?: unknown; forwarded?: unknown; platformMessageId?: unknown };

const smsCommand = /^\s*(?:发短信|短信|发送|sms)[ \t\r\n]+(\+?[0-9()（）－\- ]{3,32}?)(?:[/／](\+?[0-9()（）－\- ]{3,32}?))?[ \t\r\n]+(\S[\s\S]*)$/iu;

const QQ_HELP = '未识别的指令。可用指令：\n短信 号码 内容（也可写“发送 号码 内容”）\n短信 本机号码/对方号码 内容（指定发送卡）\n拨打 号码';

export class QqText {
  private readonly pairing: PairingService;
  private readonly inflight=new Set<Promise<unknown>>();
  private readonly polls=new Set<ReturnType<typeof setTimeout>>();
  private readonly forwarding=new Set<string>();
  private accepting=true;
  private lastReply:SmsForwardPublicProjection|null=null;
  constructor(private readonly deps: QqTextDeps) { this.pairing = new PairingService(new PairingRepository(deps.pool)); }

  private async pairedUser(): Promise<string | null> {
    const r = await this.deps.pool.query<{ id: string }>("SELECT platform_user_id AS id FROM paired_user WHERE platform='qq' AND revoked_at IS NULL LIMIT 1");
    return r.rows[0]?.id ?? null;
  }

  private current(attachment:AdapterQqTextAttachment):void {
    this.deps.assertOwnership();this.deps.assertAdmission();
    if(!this.accepting||!attachment.isCurrent())throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
  }
  private identityCurrent(attachment:AdapterQqTextAttachment):void {
    this.deps.assertOwnership();this.deps.assertAdmission();
    if(!this.accepting||!(attachment.isIdentityCurrent?.() ?? attachment.isCurrent()))throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
  }
  private async stableCurrent(attachment:AdapterQqTextAttachment):Promise<void> {
    this.identityCurrent(attachment);
    if(attachment.awaitStableCurrent && !await attachment.awaitStableCurrent(1000))throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    this.current(attachment);
  }
  private capacity():boolean {return this.inflight.size<Math.max(1,Math.min(this.deps.maxInflight??64,256));}
  private track<T>(work:Promise<T>):Promise<T> {
    this.inflight.add(work);
    void work.then(()=>this.inflight.delete(work),()=>this.inflight.delete(work));
    return work;
  }
  private async transact<T>(work:(client:pg.PoolClient)=>Promise<T>,fence:()=>void):Promise<T> {
    fence();
    return transaction(this.deps.pool,async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await client.query('SET LOCAL synchronous_commit = on');
      await client.query("SET LOCAL lock_timeout='2s'");
      fence();return work(client);
    },fence);
  }
  private async hint():Promise<void> {try{await this.deps.publish?.();}catch{/* REST remains authoritative. */}}
  /** Last fixed-size process-local outcome, never a message log or permission to retry. */
  replyResult():SmsForwardPublicProjection|null {return this.lastReply&&{...this.lastReply};}
  private reply(userId:string,text:string,attachment:AdapterQqTextAttachment|null,requirePair=true,forwardPolicy=false):void {
    if(!this.accepting||!this.capacity()||!attachment){
      this.lastReply={schemaVersion:1,state:'suppressed',reason:'not_ready',stage:'admission',settledAt:new Date().toISOString(),noRetry:true};return;
    }
    const work=(async()=>{
      let result:SmsForwardResult={schemaVersion:1,state:'unknown',scope:{accountId:attachment.accountId,authEpoch:attachment.authEpoch,
        scope:attachment.scope,pairId:null,policyRevision:null},attemptId:null,reason:'transport_unknown',stage:'handoff',settledAt:null,noRetry:true};
      try{
        const ack=await attachment.send(userId,text,async()=>{
          this.current(attachment);
          await this.transact(async client=>{
            const channel=await client.query("SELECT 1 FROM channel WHERE platform='qq' AND state='logged_in' AND self_id=$1 FOR SHARE",[attachment.accountId]);
            if(channel.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
            if(requirePair){
              const pair=await client.query("SELECT 1 FROM paired_user WHERE platform='qq' AND platform_user_id=$1 AND revoked_at IS NULL AND (account_id IS NULL OR account_id=$2) FOR SHARE",[userId,attachment.accountId]);
              if(pair.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
            }
            if(forwardPolicy){
              if(!this.deps.features.smsForward)throw new AdapterAdmissionRejected('CAPABILITY_UNSUPPORTED');
              const policy=await client.query("SELECT 1 FROM setting WHERE key='sms_forward' AND value='true'::jsonb FOR SHARE");
              if(policy.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
            }
          },()=>this.current(attachment));
          this.current(attachment);
        });
        const classified=this.classify(ack,attachment);
        result=settledSmsForwardResult(result,classified.state,classified.reason);
      }catch(error){
        result=settledSmsForwardResult(result,error instanceof AdapterAdmissionRejected?'suppressed':'unknown',
          error instanceof AdapterAdmissionRejected?'not_ready':this.commitUnknown(error)?'commit_unknown':'transport_unknown');
      }
      this.lastReply=projectSmsForwardResult(result);
    })();
    this.track(work);
  }
  private commitUnknown(error:unknown):boolean {
    return error instanceof TransactionCommitUnknown||error instanceof TransactionReleaseFailed
      ||error instanceof AggregateError&&error.errors.some(e=>this.commitUnknown(e));
  }
  private classify(ack:AdapterAck,attachment:AdapterQqTextAttachment):{state:'accepted'|'rejected'|'unknown'|'suppressed';reason:SmsForwardPublicReason} {
    const parsed=businessResult.safeParse(ack.result);
    const observed=this.deps.currentScope?.();
    if(this.deps.currentScope ? !observed||!sameSmsForwardScope(attachment,observed) : !attachment.isCurrent())return {state:'unknown',reason:'identity_changed'};
    if(!parsed.success)return {state:'unknown',reason:'transport_unknown'};
    const r=parsed.data;
    if(r.operationId!==ack.refId||!sameSmsForwardScope(attachment,{accountId:r.scope.accountId,authEpoch:r.scope.authEpoch,scope:r.scope}))return {state:'unknown',reason:'identity_changed'};
    if(r.outcome==='accepted'&&ack.ok&&ack.error===null&&r.dispatch==='accepted')return {state:'accepted',reason:'accepted'};
    if(!ack.ok&&r.outcome==='rejected'&&r.dispatch==='none')return {state:'rejected',reason:r.errorClass==='auth_required'?'auth_failed':'upstream_rejected'};
    if(!ack.ok&&r.outcome==='suppressed'&&r.dispatch==='none')return {state:'suppressed',reason:r.reason==='QQ_AUTH_REQUIRED'||r.reason==='AUTH_LATCHED'?'reauth_required':'not_ready'};
    return {state:'unknown',reason:'transport_unknown'};
  }

  async accept(input: unknown): Promise<boolean> {
    const m = input as Message;
    if (!m || typeof m.text !== 'string' || typeof m.senderId !== 'string' || m.chatType !== 'private' || m.forwarded === true) return false;
    if (!/^[1-9][0-9]{4,12}$/.test(m.senderId) || m.text.length > 5000) return false;
    if(!this.accepting)return false;
    const attachment=this.deps.capture();
    const pairing = /^\s*(?:绑定\s*)?([0-9]{8})\s*$/.exec(m.text);
    if (pairing) {
      const result = await this.pairing.redeem('qq', pairing[1]!, m.senderId, typeof m.senderName === 'string' ? m.senderName.slice(0, 64) : null);
      this.reply(m.senderId, result.status === 'paired' ? '配对成功。' : result.status === 'locked' ? '尝试次数过多，请稍后再试。' : '配对码无效或已过期。',attachment,result.status==='paired');
      return true;
    }
    if (await this.pairedUser() !== m.senderId) return false;
    if (this.deps.callCommand?.(m)) return true;
    const sms = smsCommand.exec(m.text);
    if (!sms || !this.deps.features.smsCommands) {
      // The paired user always gets an answer, so a mistyped or disabled command is never silently dropped.
      this.reply(m.senderId, !this.deps.features.smsCommands && sms ? '短信指令未开启，请在后台“平台账号配置”中开启 QQ 短信指令。' : QQ_HELP,attachment);
      return true;
    }
    const [, first, second, body] = sms;
    const to = normalizeNumber(second ?? first!);
    const from = second === undefined ? null : normalizeNumber(first!);
    if (!to || to.kind !== 'e164' || (second !== undefined && !from)) { this.reply(m.senderId, '短信请求未获受理：号码无效。',attachment); return true; }
    const simId = await this.selectSim(from?.number ?? null);
    if (!simId) { this.reply(m.senderId, '短信请求未获受理：没有可用的 SIM。',attachment); return true; }
    const key = 'qq-sms:' + m.senderId + ':' + String(m.platformMessageId ?? '');
    const created = await this.deps.createSms(key, simId, to.number, body!).catch(() => null);
    if (!created) { this.reply(m.senderId, '短信请求未获受理：设备或 SIM 未就绪。',attachment); return true; }
    if (!created.conflict) this.deps.wakeDevice(created.deviceId);
    this.reply(m.senderId, '短信请求已排队，尚未确认发送。',attachment);
    if (!created.conflict) this.followResult(m.senderId as string,key,attachment);
    return true;
  }

  /** Tell the sender the device's final answer for this request (read-only polling; nothing is resent). */
  private followResult(userId:string,key:string,attachment:AdapterQqTextAttachment|null):void {
    if(!this.accepting||!attachment||this.polls.size>=256)return;
    const { intervalMs, timeoutMs } = this.deps.resultPoll ?? { intervalMs: 3000, timeoutMs: 180_000 };
    const deadline = Date.now() + timeoutMs;
    const schedule=()=>{
      if(!this.accepting)return;
      const timer=setTimeout(()=>{this.polls.delete(timer);if(this.accepting)this.track(tick());},intervalMs);
      this.polls.add(timer);timer.unref?.();
    };
    const tick = async (): Promise<void> => {
      if(!this.accepting||!attachment.isCurrent())return;
      const r = await this.deps.pool.query<{ state: string; error_code: string | null }>(
        'SELECT state, error_code FROM sms_task WHERE idempotency_key=$1', [key]).catch(() => null);
      const row = r?.rows[0];
      const text = !row ? null
        : row.state === 'delivered' ? '短信已送达。'
        : row.state === 'sent' ? '短信已发出。'
        : row.state === 'failed' ? '短信发送失败' + (row.error_code ? '（' + row.error_code + '）' : '') + '，未重发。'
        : row.state === 'unknown' ? '短信发送结果未知，为避免重复未重发，请在后台查看。'
        : null;
      if (text) { this.reply(userId,text,attachment); return; }
      if (Date.now() >= deadline) { this.reply(userId,'短信仍未得到设备确认，请在后台查看结果。',attachment); return; }
      schedule();
    };
    schedule();
  }

  private async selectSim(fromNumber: string | null): Promise<string | null> {
    if (fromNumber) {
      const r = await this.deps.pool.query<{ id: string }>(`SELECT s.id FROM sim_number n JOIN sim s ON s.id=n.sim_id
        WHERE n.number=$1 AND s.retired_at IS NULL AND s.state='ready' LIMIT 2`, [fromNumber]);
      return r.rows.length === 1 ? r.rows[0]!.id : null;
    }
    const r = await this.deps.pool.query<{ id: string }>(`SELECT s.id FROM setting x JOIN device d ON d.id=x.value #>> '{}'
      JOIN sim s ON s.id=d.default_sim_id WHERE x.key='default_device_id' AND d.enabled AND d.revoked_at IS NULL
      AND s.retired_at IS NULL AND s.state='ready'`);
    return r.rows[0]?.id ?? null;
  }

  /** Missed-call reminder to the paired QQ user (when SMS forwarding to QQ is on). */
  async notifyCall(kind: 'incoming' | 'missed', from: string | null): Promise<void> {
    if (kind !== 'missed' || !this.deps.features.smsForward) return;
    const attachment=this.deps.capture();
    const user = await this.pairedUser();
    if (user) this.reply(user,'【未接来电】'+(from??'未知号码'),attachment,true,true);
  }

  /** Only the caller's NEW/inserted event may trigger this path. NULL is never claimable. */
  forward(eventId:string):Promise<void> {
    if(!this.accepting||this.forwarding.has(eventId))return Promise.resolve();
    // Overload never creates an unbounded background SQL queue or a second attempt.
    // Its persisted prepared intent stays unobserved and is conservatively suppressed on restart.
    if(!this.capacity())return Promise.resolve();
    this.forwarding.add(eventId);
    const work=this.track(this.forwardOnce(eventId));
    void work.then(()=>this.forwarding.delete(eventId),()=>this.forwarding.delete(eventId));
    return work;
  }
  private async claim(eventId:string):Promise<{id:string;projection:SmsForwardResult}|null> {
    const attemptId=randomUUID();
    try{
      return await this.transact(async client=>{
        const r=await client.query<{id:string;projection:unknown}>(`UPDATE sms_message SET qq_forward_result=
          jsonb_set(qq_forward_result,'{attemptId}',to_jsonb($2::text))
          WHERE event_id=$1 AND direction='in' AND qq_forward_result->>'schemaVersion'='1'
            AND qq_forward_result->>'state'='prepared' AND qq_forward_result->'attemptId'='null'::jsonb
          RETURNING id,qq_forward_result AS projection`,[eventId,attemptId]);
        if(r.rowCount===0)return null;
        const row=r.rowCount===1?r.rows[0]:undefined;
        const projection=readSmsForwardResult(row?.projection);
        if(!row||!projection||!projection.scope||projection.attemptId!==attemptId)throw new Error('QQ_FORWARD_CLAIM_INVALID');
        return {id:row.id,projection};
      },()=>{this.deps.assertOwnership();this.deps.assertAdmission();if(!this.accepting)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');});
    }catch(error){
      if(this.commitUnknown(error)){
        // The original attempt remains one-way even if COMMIT applied but its response was lost.
        await this.transact(async client=>{
          await client.query(`UPDATE sms_message SET qq_forward_result=qq_forward_result||jsonb_build_object(
            'state','unknown','attemptId',$2::text,'reason','commit_unknown','stage','settled','settledAt',
            to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
            WHERE event_id=$1 AND (qq_forward_result->>'attemptId'=$2 OR qq_forward_result->'attemptId'='null'::jsonb) AND qq_forward_result->>'state'='prepared'`,[eventId,attemptId]);
        },this.deps.assertOwnership);
        await this.hint();return null;
      }
      throw error;
    }
  }
  private async settle(claim:{id:string;projection:SmsForwardResult},state:'accepted'|'rejected'|'unknown'|'suppressed',reason:SmsForwardPublicReason):Promise<void> {
    const projection=settledSmsForwardResult(claim.projection,state,reason);
    try{
      await this.transact(async client=>{
        const changed=await client.query(`UPDATE sms_message SET qq_forward_result=$3::jsonb WHERE id=$1
          AND qq_forward_result->>'attemptId'=$2 AND qq_forward_result->>'state' IN ('prepared','handoff')`,
          [claim.id,claim.projection.attemptId,JSON.stringify(projection)]);
        if(changed.rowCount!==0&&changed.rowCount!==1)throw new Error('QQ_FORWARD_SETTLEMENT_UNCONFIRMED');
      },this.deps.assertOwnership);
    }catch(error){
      if(!this.commitUnknown(error))throw error;
      // A possibly committed acceptance is not reliable evidence until reconciled; never retry send.
      await this.transact(async client=>{
        await client.query(`UPDATE sms_message SET qq_forward_result=$3::jsonb WHERE id=$1
          AND qq_forward_result->>'attemptId'=$2`,[claim.id,claim.projection.attemptId,
          JSON.stringify(settledSmsForwardResult(claim.projection,'unknown','commit_unknown'))]);
      },this.deps.assertOwnership);
    }
    await this.hint();
  }
  private async forwardOnce(eventId:string):Promise<void> {
    const claim=await this.claim(eventId);if(!claim)return;
    const original=claim.projection.scope as SmsForwardScope;
    const attachment=this.deps.capture();
    if(!this.deps.features.smsForward){await this.settle(claim,'suppressed','disabled');return;}
    if(!attachment){await this.settle(claim,'suppressed','not_ready');return;}
    if(!sameSmsForwardScope(original,attachment)){await this.settle(claim,'suppressed','identity_changed');return;}
    try { await this.stableCurrent(attachment); } catch { await this.settle(claim,'suppressed','not_ready');return; }
    // Read original content only after the one-way claim; there is never a copied body in projection.
    const stored=await this.deps.pool.query<{peer:string;body:string;device:string|null;slot:number|null}>(`SELECT m.peer,m.body,d.name AS device,s.slot
      FROM sms_message m JOIN device d ON d.id=m.device_id LEFT JOIN sim s ON s.id=m.sim_id AND s.device_id=m.device_id
      WHERE m.id=$1 AND m.direction='in'`,[claim.id]);
    const sms=stored.rows[0];
    if(!sms){await this.settle(claim,'suppressed','not_ready');return;}
    const target=await this.deps.pool.query<{userId:string}>(`SELECT platform_user_id AS "userId" FROM paired_user
      WHERE id=$1 AND platform='qq' AND revoked_at IS NULL AND (account_id IS NULL OR account_id=$2)`,[original.pairId,attachment.accountId]);
    const user=target.rowCount===1?target.rows[0]?.userId:undefined;
    if(!user||!/^[1-9][0-9]{4,12}$/.test(user)){await this.settle(claim,'suppressed','not_paired');return;}
    let handoffConfirmed=false;
    try{
      const head='【短信】来自 '+sms.peer+(sms.device?'（'+sms.device+(sms.slot===null?'':' 卡'+(sms.slot+1))+'）':'');
      // Admission commits a durable one-way handoff BEFORE runtime may write; no SQL locks cross the ACK.
      const validate=async(markHandoff:boolean)=>{
        // Never await a health report while holding the channel/pair/device SQL locks.
        await this.stableCurrent(attachment);
        if(!this.deps.features.smsForward)throw new AdapterAdmissionRejected('CAPABILITY_UNSUPPORTED');
        await this.transact(async client=>{
          const device=await client.query(`SELECT 1 FROM sms_message m JOIN device d ON d.id=m.device_id
            WHERE m.id=$1 AND m.direction='in' AND d.enabled AND d.revoked_at IS NULL FOR SHARE OF d`,[claim.id]);
          if(device.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
          const setting=await client.query(`SELECT 1 FROM setting WHERE key='sms_forward' AND value='true'::jsonb
            AND updated_at=$1::timestamptz FOR SHARE`,[original.policyRevision]);
          if(setting.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
          const channel=await client.query("SELECT 1 FROM channel WHERE platform='qq' AND state='logged_in' AND self_id=$1 FOR SHARE",[attachment.accountId]);
          if(channel.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
          const pair=await client.query(`SELECT 1 FROM paired_user WHERE id=$1 AND platform='qq' AND platform_user_id=$2
            AND revoked_at IS NULL AND (account_id IS NULL OR account_id=$3) FOR SHARE`,[original.pairId,user,attachment.accountId]);
          if(pair.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
          this.identityCurrent(attachment);
          if(!this.deps.features.smsForward)throw new AdapterAdmissionRejected('CAPABILITY_UNSUPPORTED');
          if(!markHandoff)return;
          const handoff={...claim.projection,state:'handoff',stage:'handoff'};
          const changed=await client.query(`UPDATE sms_message SET qq_forward_result=$3::jsonb WHERE id=$1
            AND qq_forward_result->>'attemptId'=$2 AND qq_forward_result->>'state'='prepared'
            AND qq_forward_result->'scope'=$4::jsonb`,[claim.id,claim.projection.attemptId,JSON.stringify(handoff),JSON.stringify(original)]);
          if(changed.rowCount!==1)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
        },()=>this.identityCurrent(attachment));
      };
      const ack=await attachment.send(user,head+'\n'+sms.body,async()=>{
        await validate(true);handoffConfirmed=true;
      },()=>validate(false));
      if(!handoffConfirmed){await this.settle(claim,'unknown','transport_unknown');return;}
      const result=this.classify(ack,attachment);
      await this.settle(claim,result.state,result.reason);
    }catch(error){
      const uncertain=this.commitUnknown(error);
      await this.settle(claim,uncertain?'unknown':error instanceof AdapterAdmissionRejected?'suppressed':'unknown',
        uncertain?'commit_unknown':error instanceof AdapterAdmissionRejected?'not_ready':'transport_unknown');
    }
  }
  /** Called once before new device events. No legacy NULL discovery or automatic continuation. */
  async recoverInterrupted():Promise<void> {
    await this.transact(async client=>{
      await client.query(`UPDATE sms_message SET qq_forward_result=qq_forward_result||jsonb_build_object(
        'state',CASE WHEN qq_forward_result->>'state'='prepared' THEN 'suppressed' ELSE 'unknown' END,
        'reason',CASE WHEN qq_forward_result->>'state'='prepared' THEN 'interrupted_before_handoff' ELSE 'interrupted_after_handoff' END,
        'stage','recovery','settledAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'noRetry',true)
        WHERE direction='in' AND qq_forward_result->>'schemaVersion'='1' AND qq_forward_result->>'state' IN ('prepared','handoff')`);
    },this.deps.assertOwnership);
  }
  async stop():Promise<void> {
    this.accepting=false;for(const timer of this.polls)clearTimeout(timer);this.polls.clear();
    while(this.inflight.size)await Promise.allSettled([...this.inflight]);
  }
}
