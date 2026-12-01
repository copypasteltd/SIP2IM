import type pg from 'pg';
import { ulid } from 'ulid';

/**
 * The call records kept under D08: incoming, outgoing and the call itself (state, times, cause).
 * The cellular leg's ref_id is the device call ID. Writes are best effort and never block a call.
 */
export function callRecords(pool: pg.Pool) {
  const session = "(SELECT l.session_id FROM call_leg l WHERE l.type='cellular' AND l.ref_id=$1 ORDER BY l.created_at DESC LIMIT 1)";
  return {
    async inbound(callId: string, platform: 'qq' | 'telegram' | 'sip', apiAccountId: string | null = null): Promise<void> {
      await pool.query(`UPDATE call_session SET platform=$2,api_account_id=$3,state='platform_dialing',updated_at=now()
        WHERE id=${session} AND ended_at IS NULL`, [callId, platform, apiAccountId]);
    },
    async outbound(call: { callId: string; deviceId: string; simId: string; to: string; platform: 'qq' | 'telegram' | 'sip'; apiAccountId?: string | null }): Promise<void> {
      const id = 'ses_' + ulid();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO call_session(id,kind,device_id,sim_id,peer,peer_kind,platform,state,api_account_id)
          VALUES($1,$6,$2,$3,$4,'e164',$5,'platform_dialing',$7)`,
          [id, call.deviceId, call.simId, call.to, call.platform, 'platform_out', call.apiAccountId ?? null]);
        await client.query("INSERT INTO call_leg(id,session_id,type,ref_id,state) VALUES($1,$2,'cellular',$3,'dialing')", ['leg_' + ulid(), id, call.callId]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    },
    async answered(callId: string): Promise<void> {
      await pool.query(`UPDATE call_session SET state='bridged',answered_at=coalesce(answered_at,now()),updated_at=now() WHERE id=${session} AND ended_at IS NULL`, [callId]);
    },
    async ended(callId: string, cause: string): Promise<void> {
      await pool.query(`UPDATE call_session SET state='ended',end_cause=$2,ended_at=now(),updated_at=now() WHERE id=${session} AND ended_at IS NULL`, [callId, cause]);
    },
  };
}
