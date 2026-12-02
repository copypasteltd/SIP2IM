import type pg from 'pg';
import { transaction } from '../db/pool.js';
import { raiseAlert, resolveAlert, type AlertEvent } from '../alerts/episodes.js';
import { beginChannelFeatureReadback, beginChannelBusinessHealthReadback, type ChannelPolicyObservation, type ChannelReadbackOptions } from './feature-readback.js';

type Platform = 'qq' | 'telegram';
type ReportedState = { state: string; selfId: string | null; alias: string | null; detail?: string | null };
export type ChannelWriteFence = { isCurrent?: () => boolean };
export type ChannelObservationOptions = ChannelWriteFence & { observeOutage?: boolean | 'persisted-login' };
export type ChannelAccountOptions = ChannelObservationOptions & { initialLoginSupport?: boolean; authenticationBlocked?: boolean };

type LockedChannel = { state: string; armed: boolean | null };
const STALE_CHANNEL = new Error('Channel observation is no longer current');

function capabilityJson(login: boolean): string {
  return JSON.stringify({
    login, sendMessage: false, receiveMessage: false, dial: false,
    receiveAudio: false, sendAudio: false, maxConcurrentCalls: 0,
  });
}

function supportsLogin(capabilities: unknown): boolean {
  return capabilities !== null && typeof capabilities === 'object' && !Array.isArray(capabilities) &&
    Object.getOwnPropertyDescriptor(capabilities, 'login')?.value === true;
}

const channelColumns = `c.platform,c.state,c.self_id AS "selfId",c.alias,
  $1::jsonb || jsonb_build_object('login',COALESCE(c.capabilities->'login'='true'::jsonb,false)) AS capabilities,
  c.voice_verified AS "voiceVerified",
  COALESCE((SELECT value #>> '{}' FROM setting WHERE key='inbound_platform')=c.platform,false) AS "isInbound",
  EXISTS(SELECT 1 FROM call_session s WHERE s.platform=c.platform AND s.state<>'ended') AS busy,
  CASE WHEN p.id IS NULL THEN NULL ELSE json_build_object('id',p.id,'platform',p.platform,
    'platformUserId',p.platform_user_id,'displayName',p.display_name,
    'pairedAt',floor(extract(epoch from p.paired_at)*1000)) END AS "pairedUser",
  c.state_detail AS "stateDetail",
  CASE WHEN c.state_since IS NULL THEN NULL ELSE floor(extract(epoch from c.state_since)*1000)::float8 END AS "stateSince"`;
const channelRows = `FROM channel c LEFT JOIN paired_user p ON p.platform=c.platform AND p.revoked_at IS NULL
  AND (p.account_id IS NULL OR (c.state='logged_in' AND p.account_id=c.self_id)) ORDER BY c.platform`;

export class ChannelRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list(): Promise<unknown[]> {
    const result = await this.pool.query(`SELECT ${channelColumns} ${channelRows}`, [capabilityJson(false)]);
    return result.rows;
  }

  async listWithFeatures(options: ChannelReadbackOptions): Promise<unknown[]> {
    const readback = beginChannelFeatureReadback(options);
    const healthReadback = beginChannelBusinessHealthReadback(options);
    // Scope the persisted pair to the configured bridge account, never to an unscoped
    // legacy row, the account displayed in the UI, or a client-supplied account ID.
    const result = await this.pool.query<ChannelPolicyObservation & { platform: Platform; _businessHealth?:unknown }>(`SELECT ${channelColumns},c.business_health AS "_businessHealth",
      CASE WHEN c.platform='qq' THEN c.state='logged_in'
        WHEN c.platform='telegram' AND $2::text IS NOT NULL THEN
        c.state='logged_in' AND c.self_id IS NOT DISTINCT FROM $2::text END AS "pinnedChannelLoggedIn",
      CASE WHEN c.platform='qq' THEN EXISTS (SELECT 1 FROM paired_user q WHERE q.platform='qq' AND q.revoked_at IS NULL)
        WHEN c.platform='telegram' AND $2::text IS NOT NULL THEN EXISTS (
        SELECT 1 FROM paired_user scoped WHERE scoped.platform='telegram' AND scoped.account_id=$2::text
          AND scoped.revoked_at IS NULL AND scoped.platform_user_id<>$2::text
          AND scoped.platform_user_id COLLATE "C" ~ '^[1-9][0-9]{0,18}$'
          AND (length(scoped.platform_user_id)<19 OR scoped.platform_user_id COLLATE "C" <= '9223372036854775807')
          AND isfinite(scoped.paired_at) AND scoped.paired_at<=statement_timestamp()) END AS "scopedPair",
      CASE WHEN c.platform='qq' THEN (SELECT CASE WHEN value='true'::jsonb THEN 'current'
        WHEN value='false'::jsonb THEN 'disabled' ELSE 'unknown' END FROM setting WHERE key='sms_forward')
        WHEN c.platform='telegram' THEN (SELECT CASE
        WHEN value='false'::jsonb THEN 'disabled'
        WHEN value='true'::jsonb AND telegram_forward_epoch IS NOT NULL
          AND isfinite(telegram_forward_since) AND telegram_forward_since<=statement_timestamp() THEN 'current'
        WHEN value='true'::jsonb THEN 'required' ELSE 'unknown' END
        FROM setting WHERE key='sms_forward') END AS "forwardConsent",
      CASE WHEN c.platform='telegram' THEN (SELECT CASE WHEN jsonb_typeof(value)='number' THEN
        value::numeric BETWEEN 60 AND 86400 AND value::numeric=trunc(value::numeric)
        ELSE false END FROM setting WHERE key='alert_push_interval_sec') END AS "validAlertCadence"
      ${channelRows}`, [capabilityJson(false), options.telegram.accountId]);
    return result.rows.map(({pinnedChannelLoggedIn, scopedPair, forwardConsent, validAlertCadence, _businessHealth, ...row}) => ({
      ...row, featureReadback: readback(row.platform, {pinnedChannelLoggedIn, scopedPair, forwardConsent, validAlertCadence}),
      businessHealth:healthReadback(row.platform,{pinnedChannelLoggedIn, scopedPair, forwardConsent, validAlertCadence},_businessHealth),
    }));
  }

  adapterOffline(platform: Platform, options: ChannelObservationOptions = {}): Promise<AlertEvent | null> {
    return this.observe(platform, null, options);
  }

  adapterState(platform: Platform, state: ReportedState, options: ChannelAccountOptions = {}): Promise<AlertEvent | null> {
    return this.observe(platform, state, options);
  }

  private observe(platform: Platform, report: ReportedState | null, options: ChannelAccountOptions): Promise<AlertEvent | null> {
    return this.writeAdapter(platform, options, async (client, before, assertCurrent) => {
      const next = report?.state ?? 'offline';
      const previouslyOnline = before.state === 'logged_in' || before.armed === true;
      const down = next === 'offline' || next === 'logged_out' || next === 'banned' || (next==='error' && options.authenticationBlocked===true);
      // Startup can only prove an interruption if the previous process left a
      // logged-in state. A deliberate reset retains the marker for a later report.
      const observeOutage = down && options.observeOutage !== false &&
        (options.observeOutage !== 'persisted-login' || before.state === 'logged_in');
      const armed = next === 'logged_in' || (previouslyOnline && !observeOutage);
      const initialCapabilities = report !== null && options.initialLoginSupport !== undefined
        ? capabilityJson(options.initialLoginSupport === true) : null;
      const saved = await client.query(
        `UPDATE channel SET state=$2,
           -- Right-hand "state" is the previous value: a change restarts the clock and replaces the detail.
           state_since=CASE WHEN state IS DISTINCT FROM $2 OR state_since IS NULL THEN clock_timestamp() ELSE state_since END,
           -- A repeated report of the same state keeps the first reason (e.g. QQ's kick tips over a later heartbeat).
           state_detail=CASE WHEN state IS DISTINCT FROM $2 THEN $8::text ELSE COALESCE(state_detail, $8::text) END,
           self_id=CASE WHEN $3::boolean THEN $4::text ELSE self_id END,
           alias=CASE WHEN $3::boolean THEN $5::text ELSE alias END,
           capabilities=(CASE WHEN $7::jsonb IS NOT NULL THEN $7::jsonb
             WHEN $3::boolean THEN capabilities-'_voipgwObservedLogin' ELSE '{}'::jsonb END) ||
             (CASE WHEN $6::boolean THEN '{"_voipgwObservedLogin":true}'::jsonb ELSE '{}'::jsonb END),
           updated_at=now() WHERE platform=$1`,
        [platform, next, report !== null, report?.selfId ?? null, report?.alias ?? null, armed, initialCapabilities,
          typeof report?.detail === 'string' ? report.detail.slice(0, 300) : null],
      );
      if (saved.rowCount !== 1) throw new Error('Channel observation not recorded');
      assertCurrent();
      const target = { type: 'channel_down', subjectType: 'channel', subjectId: platform } as const;
      const event = next === 'logged_in' && options.authenticationBlocked!==true ? await resolveAlert(client, target) :
        observeOutage && previouslyOnline ? await raiseAlert(client, target) : null;
      assertCurrent();
      return event;
    });
  }

  async adapterCapabilities(platform: Platform, capabilities: unknown, options: ChannelWriteFence = {}): Promise<void> {
    await this.writeAdapter(platform, options, async (client, before, assertCurrent) => {
      const saved = await client.query(
        `UPDATE channel SET capabilities=$2::jsonb ||
           (CASE WHEN $3::boolean THEN '{"_voipgwObservedLogin":true}'::jsonb ELSE '{}'::jsonb END),
           updated_at=now() WHERE platform=$1`,
        [platform, capabilityJson(supportsLogin(capabilities)), before.armed === true],
      );
      if (saved.rowCount !== 1) throw new Error('Channel capabilities not recorded');
      assertCurrent();
    });
  }

  private async writeAdapter<T>(platform: Platform, options: ChannelWriteFence,
    write: (client: pg.PoolClient, before: LockedChannel, assertCurrent: () => void) => Promise<T>,
  ): Promise<T | null> {
    const isCurrent = () => options.isCurrent ? options.isCurrent() : true;
    if (!isCurrent()) return null;
    const assertCurrent = () => { if (!isCurrent()) throw STALE_CHANNEL; };
    try {
      return await transaction(this.pool, async client => {
        assertCurrent();
        await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await client.query('SET LOCAL synchronous_commit = on');
        assertCurrent();
        const current = await client.query<LockedChannel>(
          "SELECT state, capabilities->'_voipgwObservedLogin'='true'::jsonb AS armed FROM channel WHERE platform=$1 FOR UPDATE",
          [platform],
        );
        assertCurrent();
        const before = current.rows[0];
        if (!before) throw new Error('Channel observation has no parent row');
        return write(client, before, assertCurrent);
      }, assertCurrent);
    } catch (error) {
      // Wrapped rollback, commit and release failures must reach the runtime.
      if (error === STALE_CHANNEL) return null;
      throw error;
    }
  }

 async pairedUser(platform:'qq'|'telegram'):Promise<unknown|null> {const r=await this.pool.query(`SELECT id,platform,platform_user_id AS "platformUserId",display_name AS "displayName",floor(extract(epoch from paired_at)*1000)::double precision AS "pairedAt" FROM paired_user WHERE platform=$1 AND revoked_at IS NULL
     AND (account_id IS NULL OR EXISTS (SELECT 1 FROM channel c WHERE c.platform=paired_user.platform AND c.state='logged_in' AND c.self_id=paired_user.account_id))`,[platform]);return r.rows[0]??null;} async revokePairedUser(platform:'qq'|'telegram'):Promise<void> {await transaction(this.pool,async client=>{const row=await client.query('SELECT platform FROM channel WHERE platform=$1 FOR UPDATE',[platform]);if(row.rowCount!==1) throw new Error('Unknown pairing platform');await client.query('UPDATE pairing_code SET used_at=clock_timestamp() WHERE platform=$1 AND used_at IS NULL',[platform]);await client.query("UPDATE paired_user SET revoked_at=clock_timestamp(),revoke_reason='admin' WHERE platform=$1 AND revoked_at IS NULL",[platform]);});} }
