import type pg from 'pg';
import { transaction } from '../db/pool.js';
import type { SmsCommandAck } from './dispatch.js';
import { enqueueSmsTaskInvalidation } from './task-invalidation.js';

export interface TelegramCommandScope {
  accountId: string;
  isCurrent(): boolean;
}
interface SmsTarget { taskId:string; deviceId:string; simId:string; slot:number; subId:number|null }

// Pairing, replacement and revoke acquire this same row before changing authorization.
export async function lockTelegramChannel(client:pg.PoolClient) {
  const result=await client.query<{state:string;self_id:string|null}>(
    "SELECT state,self_id FROM channel WHERE platform='telegram' FOR UPDATE");
  if(result.rowCount!==1 || !result.rows[0])throw new Error('Telegram channel lock is unavailable');
  return result.rows[0];
}

export const scopedTelegramTask = `EXISTS (
  SELECT 1 FROM outbound_request r JOIN paired_user p ON p.id=r.paired_user_id
    WHERE r.id=q.origin_ref AND r.sms_task_id=q.id AND r.platform='telegram' AND r.kind='sms'
      AND r.telegram_account_id=$3 AND p.platform='telegram' AND p.account_id=$3 AND p.revoked_at IS NULL
)`;

/** Use only after locking the Telegram channel. An unscoped or replaced pair is not authority. */
export async function hasTelegramTaskPair(client:pg.PoolClient,taskId:string,accountId:string):Promise<boolean> {
  const result=await client.query(`SELECT 1 FROM sms_task t JOIN outbound_request r
      ON r.id=t.origin_ref AND r.sms_task_id=t.id
    JOIN paired_user p ON p.id=r.paired_user_id
    WHERE t.id=$1 AND t.origin='command' AND r.kind='sms' AND r.platform='telegram'
      AND r.telegram_account_id=$2 AND p.platform='telegram' AND p.account_id=$2 AND p.revoked_at IS NULL`,[taskId,accountId]);
  return result.rowCount===1;
}

export async function refuseTelegramTask(client:pg.PoolClient,taskId:string,state:'queued'|'dispatched'):Promise<boolean> {
  const updated=await client.query(`UPDATE sms_task SET state='failed',error_code='NOT_PAIRED',local_failure=true,updated_at=now()
    WHERE id=$1 AND state=$2 AND origin='command'`,[taskId,state]);
  if(updated.rowCount!==1)return false;
  await enqueueSmsTaskInvalidation(client,taskId);
  return true;
}

export async function sendAuthorizedTelegramSms(pool:pg.Pool,input:SmsTarget & {commandId:string},scope:TelegramCommandScope,
  admit:()=>void,send:()=>Promise<SmsCommandAck>):Promise<SmsCommandAck> {
  admit();
  if(!scope.isCurrent())throw new Error('Telegram SMS link unavailable');
  const result=await transaction(pool,async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await client.query("SET LOCAL lock_timeout='2s'");
    const channel=await lockTelegramChannel(client);
    // Same downstream order as claim and device-event writers. Do not await the device ACK here.
    const device=await client.query(`SELECT id FROM device WHERE id=$1 AND online=true AND enabled=true
      AND paused=false AND revoked_at IS NULL FOR SHARE`,[input.deviceId]);
    if(device.rowCount!==1)throw new Error('SMS device no longer eligible');
    const sim=await client.query(`SELECT id FROM sim WHERE id=$1 AND device_id=$2 AND retired_at IS NULL AND needs_review=false
      AND state='ready' AND last_seen_at BETWEEN clock_timestamp()-interval '2 hours' AND clock_timestamp()
      AND slot=$3 AND sub_id IS NOT DISTINCT FROM $4 FOR SHARE`,[input.simId,input.deviceId,input.slot,input.subId]);
    if(sim.rowCount!==1)throw new Error('SMS SIM no longer eligible');
    const claimed=await client.query(`SELECT t.id FROM sms_task t JOIN sms_message m ON m.id=t.sms_message_id
      JOIN sms_dispatch_attempt a ON a.task_id=t.id AND a.device_id=m.device_id
     WHERE t.id=$1 AND m.device_id=$2 AND m.sim_id=$3 AND m.direction='out' AND t.origin='command'
       AND a.command_id=$4 AND t.state='dispatched' AND t.created_at>clock_timestamp()-interval '24 hours' FOR UPDATE OF t`,
      [input.taskId,input.deviceId,input.simId,input.commandId]);
    if(claimed.rowCount!==1)throw new Error('Original Telegram SMS attempt no longer dispatchable');
    if(!await hasTelegramTaskPair(client,input.taskId,scope.accountId)){
      await refuseTelegramTask(client,input.taskId,'dispatched');
      return null;
    }
    if(channel.state!=='logged_in'||channel.self_id!==scope.accountId||!scope.isCurrent())throw new Error('Telegram SMS link changed');
    admit();
    // send() reaches the original captured device socket synchronously. Boxing releases
    // locks/connection before waiting for its ACK, and observing prevents an unhandled rejection.
    const ack=send();
    void ack.catch(()=>{});
    return {ack};
  },admit);
  if(!result)throw new Error('Original Telegram pairing no longer authorizes SMS');
  return result.ack;
}

/** Cancel only still-queued, originally scoped tasks whose original pair was explicitly revoked. */
export async function failRevokedTelegramSms(pool:pg.Pool,admit:()=>void):Promise<number> {
  return transaction(pool,async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await client.query("SET LOCAL lock_timeout='2s'");
    await lockTelegramChannel(client);
    const selected=await client.query<{id:string}>(`SELECT t.id FROM outbound_request r JOIN paired_user p ON p.id=r.paired_user_id
      JOIN sms_task t ON t.id=r.sms_task_id AND t.origin_ref=r.id
      WHERE r.platform='telegram' AND r.kind='sms' AND r.telegram_account_id IS NOT NULL
        AND p.platform='telegram' AND p.account_id=r.telegram_account_id AND p.revoked_at IS NOT NULL
        AND t.origin='command' AND t.state='queued'
      ORDER BY t.created_at,t.id FOR UPDATE OF t SKIP LOCKED LIMIT 50`);
    let count=0;
    for(const {id} of selected.rows)if(await refuseTelegramTask(client,id,'queued'))count++;
    return count;
  },admit);
}
