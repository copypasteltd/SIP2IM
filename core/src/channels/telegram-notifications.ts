import type pg from 'pg';
import {transaction} from '../db/pool.js';
import {lockTelegramChannel} from '../sms/telegram-command-authority.js';
import {AdapterAdmissionRejected,type AdapterAck,type AdapterTextAttachment,type TelegramNotificationKind} from './adapter-manager.js';
import {enqueueTelegramAlertNotifications,matchesTelegramAlertText} from './telegram-notification-alert.js';
import {formatTelegramSmsForward} from './telegram-notification-sms.js';
import {randomUUID} from 'node:crypto';
import {handoffTelegramSmsForward,settleTelegramSmsForward,type SmsForwardState,type SmsForwardPublicReason} from './sms-forward-results.js';

type Kind=TelegramNotificationKind;
type Result='accepted'|'failed'|'unknown'|'suppressed';
type Pair={id:string;userId:string};
type Claim={id:string;paired_user_id:string};
type Original={sms_message_id:string|null;alert_id:string|null;ordinal:number;policy_epoch:string|null;text:string|null};
interface Options {
  accountId:string|null;
  sms:boolean;
  alert:boolean;
  capture(kind:Kind):AdapterTextAttachment|null;
  admit():void;
  assertOwnership():void;
  publish(kind:Kind):Promise<void>;
}
const knownRejection=new Set(['BAD_MESSAGE','CHANNEL_UNAVAILABLE','CAPABILITY_UNSUPPORTED']);
class AttachmentChanged extends Error {}

/** Single-Core workers. A confirmed, one-way claim is necessary, never sufficient to send. */
export class TelegramNotifications {
  constructor(private readonly pool:pg.Pool,private readonly options:Options) {}

  private transact<T>(work:(client:pg.PoolClient)=>Promise<T>,admit:()=>void):Promise<T> {
    admit();
    return transaction(this.pool,async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await client.query('SET LOCAL synchronous_commit = on');
      await client.query("SET LOCAL lock_timeout='2s'");
      admit();
      return work(client);
    },admit);
  }
  private current(attachment:AdapterTextAttachment):void {
    this.options.admit();
    if(!attachment.isCurrent() || attachment.accountId!==this.options.accountId)throw new AttachmentChanged();
  }
  private async pair(client:pg.PoolClient,accountId:string):Promise<Pair|null> {
    const state=await lockTelegramChannel(client);
    if(state.state!=='logged_in'||state.self_id!==accountId)return null;
    const r=await client.query<Pair>(`SELECT id,platform_user_id AS "userId" FROM paired_user
      WHERE platform='telegram' AND account_id=$1 AND revoked_at IS NULL AND platform_user_id<>$1
      FOR SHARE`,[accountId]);
    const pair=r.rowCount===1?r.rows[0]:undefined;
    return pair && /^[1-9][0-9]{0,18}$/.test(pair.userId) ? pair : null;
  }
  private async hint(kind:Kind):Promise<void> {
    try { await this.options.publish(kind); } catch { /* Only an invalidation; REST remains authoritative. */ }
  }

  async recoverInterrupted():Promise<void> {
    await this.transact(async client=>{
      const interrupted=await client.query<{id:string}>(`UPDATE telegram_notification SET state='unknown',settled_at=clock_timestamp()
        WHERE state='sending' RETURNING id::text AS id`);
      for(const row of interrupted.rows)if(row.id)await settleTelegramSmsForward(client,row.id,'unknown','interrupted_after_handoff','recovery');
      // An explicitly disabled kind or changed configured account cannot resurrect pending work
      // after a later re-enable, even if shutdown happens before the first maintenance pass.
      const suppressed=await client.query<{id:string}>(`UPDATE telegram_notification SET state='suppressed',settled_at=clock_timestamp()
        WHERE state='pending' AND (account_id IS DISTINCT FROM $1::text
          OR (kind='sms' AND NOT $2::boolean) OR (kind='alert' AND NOT $3::boolean)) RETURNING id::text AS id`,
        [this.options.accountId,this.options.sms,this.options.alert]);
      for(const row of suppressed.rows)if(row.id)await settleTelegramSmsForward(client,row.id,'suppressed','interrupted_before_handoff','recovery');
    },this.options.admit);
  }

  /** Ineligible pending rows retain history. Never mutate a claimed row here. */
  async suppressIneligible():Promise<void> {
    const changed=await this.transact(async client=>{
      const r=await client.query<{kind:Kind;id:string}>(`WITH stale AS (
        SELECT n.id FROM telegram_notification n
        WHERE n.state='pending' AND (
          n.account_id IS DISTINCT FROM $1::text OR
          NOT EXISTS (SELECT 1 FROM paired_user p WHERE p.id=n.paired_user_id AND p.platform='telegram'
            AND p.account_id=n.account_id AND p.revoked_at IS NULL) OR
          (n.kind='sms' AND (NOT $2::boolean OR NOT EXISTS (
            SELECT 1 FROM setting s JOIN sms_message m ON m.id=n.sms_message_id JOIN device d ON d.id=m.device_id
            WHERE s.key='sms_forward' AND s.value='true'::jsonb AND s.telegram_forward_epoch=n.policy_epoch
              AND m.direction='in' AND d.enabled AND d.revoked_at IS NULL
              AND m.occurred_at> s.telegram_forward_since
              AND m.occurred_at>=statement_timestamp()-interval '15 minutes'
          ))) OR
          (n.kind='alert' AND (NOT $3::boolean OR NOT EXISTS (
            SELECT 1 FROM alert a WHERE a.id=n.alert_id AND a.state='open' AND a.resolved_at IS NULL
          )))
        ) ORDER BY n.id LIMIT 32 FOR UPDATE OF n SKIP LOCKED
      ) UPDATE telegram_notification n SET state='suppressed',settled_at=clock_timestamp()
        FROM stale WHERE n.id=stale.id AND n.state='pending' RETURNING n.kind,n.id::text AS id`,
        [this.options.accountId,this.options.sms,this.options.alert]);
      for(const row of r.rows)if(row.kind==='sms'&&row.id)await settleTelegramSmsForward(client,row.id,'suppressed','not_ready');
      return new Set(r.rows.map(row=>row.kind));
    },this.options.admit);
    for(const kind of changed)await this.hint(kind);
  }

  async planAlerts():Promise<void> {
    if(!this.options.alert)return;
    const attachment=this.options.capture('alert');
    if(!attachment)return;
    const current=()=>this.current(attachment);
    try {
      await this.transact(async client=>{
        const pair=await this.pair(client,attachment.accountId);
        if(pair)await enqueueTelegramAlertNotifications(client,attachment.accountId,pair,current);
      },current);
    }catch(error){if(!(error instanceof AttachmentChanged))throw error;}
  }

  private async claim(kind:Kind,attachment:AdapterTextAttachment):Promise<Claim|null> {
    return this.transact(async client=>{
      const pair=await this.pair(client,attachment.accountId);
      if(!pair)return null;
      const r=await client.query<Claim>(`UPDATE telegram_notification n
        SET state='sending',claimed_at=clock_timestamp()
        WHERE n.state='pending' AND n.id=(SELECT candidate.id FROM telegram_notification candidate
          WHERE candidate.account_id=$1 AND candidate.paired_user_id=$2 AND candidate.kind=$3 AND candidate.state='pending'
          ORDER BY candidate.id LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED)
        RETURNING n.id::text AS id,n.paired_user_id`,[attachment.accountId,pair.id,kind]);
      const claim=r.rows[0]??null;
      if(claim&&kind==='sms')await handoffTelegramSmsForward(client,claim.id,randomUUID());
      return claim;
    },()=>this.current(attachment));
  }

  private async smsText(client:pg.PoolClient,id:string,epoch:string,pairId:string):Promise<string|null> {
    // Acquire the original device before the setting row. Recheck consent and the PDU
    // time after both waits, then read the payload only on that still-authorized path.
    const device=await client.query(`SELECT 1 FROM sms_message m JOIN device d ON d.id=m.device_id
      WHERE m.id=$1 AND m.direction='in' AND d.enabled AND d.revoked_at IS NULL FOR SHARE OF d`,[id]);
    if(device.rowCount!==1)return null;
    const permission=await client.query(`SELECT 1 FROM setting
      WHERE key='sms_forward' AND value='true'::jsonb AND telegram_forward_epoch=$1::uuid FOR SHARE`,[epoch]);
    if(permission.rowCount!==1)return null;
    const message=await client.query<{sender:string;body:string;deviceName:string;simSlot:number|null;locale:unknown}>(`
      SELECT m.peer AS sender,m.body,d.name AS "deviceName",sim.slot AS "simSlot",
        (SELECT value FROM setting WHERE key='bot_locale') AS locale
      FROM sms_message m JOIN device d ON d.id=m.device_id
      LEFT JOIN sim ON sim.id=m.sim_id AND sim.device_id=m.device_id
      JOIN paired_user p ON p.id=$3 JOIN setting s ON s.key='sms_forward' AND s.telegram_forward_epoch=$2::uuid
      WHERE m.id=$1 AND m.direction='in' AND d.enabled AND d.revoked_at IS NULL
        AND s.value='true'::jsonb AND m.occurred_at>s.telegram_forward_since AND m.occurred_at>p.paired_at
        AND m.occurred_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'`,
      [id,epoch,pairId]);
    const row=message.rowCount===1?message.rows[0]:undefined;
    return row ? formatTelegramSmsForward(row,row.locale) : null;
  }

  private async alertText(client:pg.PoolClient,id:string,ordinal:number,accountId:string,pairId:string,text:string):Promise<string|null> {
    const open=await client.query<{type:string}>(`SELECT a.type FROM alert a JOIN paired_user p ON p.id=$2
      WHERE a.id=$1 AND a.state='open' AND a.resolved_at IS NULL
        AND a.first_at>p.paired_at AND a.first_at<=clock_timestamp() FOR SHARE OF a`,[id,pairId]);
    const category=open.rows[0]?.type;
    if(open.rowCount!==1 || !category || !matchesTelegramAlertText(id,category,text))return null;
    // Validate the unrounded JSON number in PostgreSQL, matching the enqueue planner.
    const setting=await client.query<{seconds:number|null}>(`SELECT CASE
      WHEN jsonb_typeof(value)='number' THEN CASE WHEN value::numeric BETWEEN 60 AND 86400
        AND value::numeric=trunc(value::numeric) THEN value::numeric::integer END
      END AS seconds FROM setting WHERE key='alert_push_interval_sec' FOR SHARE`);
    const seconds=setting.rows[0]?.seconds;
    if(setting.rowCount!==1||typeof seconds!=='number'||!Number.isInteger(seconds)||seconds<60||seconds>86400
      || !Number.isInteger(ordinal)||ordinal<1)return null;
    if(ordinal>1){
      const prior=await client.query(`SELECT 1 FROM telegram_notification WHERE kind='alert' AND alert_id=$1
        AND ordinal=$2 AND account_id=$3 AND paired_user_id=$4 AND state='accepted' AND isfinite(settled_at)
        AND settled_at<=clock_timestamp()-make_interval(secs => $5::double precision)`,
        [id,ordinal-1,accountId,pairId,seconds]);
      if(prior.rowCount!==1)return null;
    }
    return text;
  }

  private async send(kind:Kind,attachment:AdapterTextAttachment,claim:Claim):Promise<AdapterAck|null> {
    this.current(attachment);
    const dispatched=await this.transact(async client=>{
      const pair=await this.pair(client,attachment.accountId);
      if(!pair||pair.id!==claim.paired_user_id)return null;
      const held=await client.query<Original>(`SELECT sms_message_id,alert_id,ordinal,policy_epoch,text
        FROM telegram_notification WHERE id=$1::bigint AND kind=$2 AND account_id=$3 AND paired_user_id=$4
          AND state='sending' FOR UPDATE`,[claim.id,kind,attachment.accountId,pair.id]);
      const row=held.rowCount===1?held.rows[0]:undefined;
      if(!row)return null;
      const text=kind==='sms'
        ? row.sms_message_id&&row.policy_epoch ? await this.smsText(client,row.sms_message_id,row.policy_epoch,pair.id) : null
        : row.alert_id&&row.text ? await this.alertText(client,row.alert_id,row.ordinal,attachment.accountId,pair.id,row.text) : null;
      if(text===null)return null;
      this.current(attachment);
      // The captured attachment writes synchronously; never hold SQL locks waiting for its ACK.
      const ack=attachment.send(pair.userId,text,()=>this.current(attachment));
      void ack.catch(()=>{});
      return {ack};
    },this.options.assertOwnership);
    return dispatched ? dispatched.ack : null;
  }

  private async settle(kind:Kind,attachment:AdapterTextAttachment,claim:Claim,result:Result,publicState:SmsForwardState,reason:SmsForwardPublicReason):Promise<void> {
    const changed=await this.transact(async client=>{
      const updated=await client.query<{alert_id:string|null;settled:string}>(`UPDATE telegram_notification
        SET state=$5,settled_at=clock_timestamp() WHERE id=$1::bigint AND kind=$2 AND account_id=$3
          AND paired_user_id=$4 AND state='sending' RETURNING alert_id,settled_at::text AS settled`,
        [claim.id,kind,attachment.accountId,claim.paired_user_id,result]);
      const row=updated.rowCount===1?updated.rows[0]:undefined;
      if(!row)return false;
      if(kind==='sms')await settleTelegramSmsForward(client,claim.id,publicState,reason);
      if(result==='accepted'&&row.alert_id){
        const alert=await client.query(`UPDATE alert SET pushed_at=GREATEST(pushed_at,$2::timestamptz) WHERE id=$1`,[row.alert_id,row.settled]);
        if(alert.rowCount!==1)throw new Error('Telegram alert acceptance was not recorded');
      }
      return true;
    },this.options.assertOwnership);
    if(changed)await this.hint(kind);
  }

  async flush(kind:Kind):Promise<void> {
    if(!this.options[kind])return;
    const attachment=this.options.capture(kind);
    if(!attachment)return;
    let claim:Claim|null;
    try { claim=await this.claim(kind,attachment); }
    catch(error){if(error instanceof AttachmentChanged)return;throw error;}
    if(!claim)return;
    let result:Result='unknown';
    let publicState:SmsForwardState='unknown',reason:SmsForwardPublicReason='transport_unknown';
    try {
      const ack=await this.send(kind,attachment,claim);
      if(ack===null){result='suppressed';publicState='suppressed';reason='not_ready';}
      else if(ack.ok&&ack.error===null){result='accepted';publicState='accepted';reason='accepted';}
      else if(ack.error!==null&&knownRejection.has(ack.error))result='failed';
    }catch(error){
      if(error instanceof AttachmentChanged){result='suppressed';publicState='suppressed';reason='identity_changed';}
      else if(error instanceof AdapterAdmissionRejected){result='failed';publicState='suppressed';reason='not_ready';}
      // A transport failure, missing ACK or post-handoff database failure is uncertain.
    }
    await this.settle(kind,attachment,claim,result,publicState,reason);
  }
}
