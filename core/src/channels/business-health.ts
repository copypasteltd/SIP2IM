import type pg from 'pg';
import { z } from 'zod';
import { businessScope, businessHealthObservation, businessResult, businessReason, type BusinessContext, type BusinessScope, type BusinessHealthObservation, type BusinessResult } from '@voipgw/protocol';
import { transaction } from '../db/pool.js';
import { AdapterAdmissionRejected, type AdapterPlatform } from './adapter-manager.js';

const time = z.number().int().nonnegative().max(8_640_000_000_000_000);
const safeInt = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const evidence = z.object({
  source: z.enum(['startup','status_probe','kernel_response','reauthentication','upstream_acceptance','legacy','none']),
  observedAt: time.nullable(), receivedAt: time.nullable(), expiresAt: time.nullable(), reason: businessReason,
  kernelResult: z.number().int().min(-2147483648).max(2147483647).optional(),
}).strict();
/** Fixed current state only, never a business/event log. */
export const persistedBusinessHealth = z.object({
  schemaVersion: z.literal(1), revision: safeInt, generation: safeInt,
  accountId: z.string().min(1).max(256).nullable(), scope: businessScope.nullable(), authRevision: safeInt,
  authentication: z.enum(['unknown','reauth_required','needs_revalidation','recently_accepted']), authLatched: z.boolean(),
  sequence: z.number().int().min(-1).max(Number.MAX_SAFE_INTEGER),
  evidence, textAcceptedAt: time.nullable(), voiceAcceptedAt: time.nullable(),
  recovery: z.object({operationId:z.string().uuid(),scope:businessScope,authRevision:safeInt,startedAt:time,expiresAt:time,sawLoggedOut:z.boolean()}).strict().nullable(),
}).strict().refine(value => !value.authLatched || value.authentication === 'reauth_required');
export type PersistedBusinessHealth = z.infer<typeof persistedBusinessHealth>;
export type BusinessHealthSnapshot = Readonly<PersistedBusinessHealth & { fenced: boolean; busy: boolean }>;
export type BusinessHealthFence = { generation: number; isCurrent(): boolean };
export interface BusinessHealthStoreOptions { ownsDatabase(): boolean; now?: () => number; evidenceTtlMs?: number; recoveryTtlMs?: number }
const STALE = new Error('Stale business-health scope');
const emptyEvidence = (): PersistedBusinessHealth['evidence'] => ({source:'none',observedAt:null,receivedAt:null,expiresAt:null,reason:'STARTUP_UNVERIFIED'});
function initial(): PersistedBusinessHealth {
  return {schemaVersion:1,revision:0,generation:0,accountId:null,scope:null,authRevision:0,authentication:'unknown',authLatched:false,sequence:-1,
    evidence:emptyEvidence(),textAcceptedAt:null,voiceAcceptedAt:null,recovery:null};
}
export function sameBusinessScope(a: BusinessScope | null | undefined, b: BusinessScope | null | undefined): boolean {
  return !!a && !!b && a.instanceId === b.instanceId && a.connectionId === b.connectionId && a.accountId === b.accountId && a.authEpoch === b.authEpoch;
}
function sameConnection(a: BusinessScope, b: BusinessScope): boolean { return a.instanceId === b.instanceId && a.connectionId === b.connectionId && a.accountId === b.accountId; }
function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function freeze<T>(value:T):T { if (value && typeof value === 'object') { Object.freeze(value); for(const child of Object.values(value)) freeze(child); } return value; }

/** Database-backed auth latch. Pool stays in runtime/store; manager has no database access. */
export class BusinessHealthStore {
  private readonly states = new Map<AdapterPlatform, PersistedBusinessHealth>();
  private readonly generations = new Map<AdapterPlatform, number>();
  private readonly fenced = new Set<AdapterPlatform>();
  private readonly failures = new Map<AdapterPlatform, {scope:BusinessScope;key:string;evidence:PersistedBusinessHealth['evidence']}>();
  private readonly busy = new Map<AdapterPlatform, number>();
  private readonly queues = new Map<AdapterPlatform, Promise<unknown>>();
  private readonly recoveryFailures = new Map<AdapterPlatform, unknown>();
  private initializing: Promise<void> | undefined;
  private ready = false;
  private readonly now: () => number;
  private readonly ttl: number;
  constructor(private readonly pool: pg.Pool, private readonly options: BusinessHealthStoreOptions) {
    this.now = options.now ?? Date.now; this.ttl = options.evidenceTtlMs ?? 30_000;
  }
  /** Must complete before listeners admit startup. Repeated calls share this one initialization. */
  init(): Promise<void> { return this.initializing ??= this.recoverStartup(); }
  startupRecovery(): Promise<void> { return this.init(); }
  private async recoverStartup(): Promise<void> {
    for (const platform of ['qq','telegram'] as const) {
      const applied=await this.write(platform, undefined, before => {
        before.generation = 0; before.recovery = null; before.sequence = -1;
        before.textAcceptedAt = null; before.voiceAcceptedAt = null;
        if (!before.authLatched) before.authentication = before.accountId ? 'needs_revalidation' : 'unknown';
        // Preserve confirmed strong negative evidence and its original timestamps across restart.
        if (!before.authLatched) before.evidence = emptyEvidence();
        return before;
      });
      if (!applied) throw new Error('Business-health startup ownership lost');
    }
    this.ready = true;
  }
  attach(platform: AdapterPlatform, generation: number): void { this.generations.set(platform,generation); }
  current(platform: AdapterPlatform): BusinessHealthSnapshot | null {
    const stored = this.states.get(platform);
    const failure=this.failures.get(platform);
    const state=stored && failure && stored.accountId===failure.scope.accountId ? {...stored,authentication:'reauth_required' as const,authLatched:true,evidence:failure.evidence} : stored;
    return state ? freeze({...copy(state),fenced:!this.ready || !this.options.ownsDatabase() || this.fenced.has(platform),busy:(this.busy.get(platform) ?? 0) > 0}) : null;
  }
  /** Capture may tolerate a pending write, never a hard fence or known negative. */
  assertCurrent(platform: AdapterPlatform, scope: BusinessScope | null, accountId: string): void {
    const value = this.current(platform);
    if (!value || value.fenced || value.authLatched || value.accountId !== accountId || value.evidence.reason==='API_CREDENTIALS' || (scope !== null && (!sameBusinessScope(value.scope,scope) || value.evidence.expiresAt === null || this.now() > value.evidence.expiresAt || value.evidence.receivedAt === null || this.now() < value.evidence.receivedAt))) {
      throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    }
  }
  /** Final synchronous gate: pending persistence still prohibits the actual handoff. */
  admit(platform: AdapterPlatform, scope: BusinessScope | null, accountId: string): void {
    this.assertCurrent(platform,scope,accountId);
    if (this.current(platform)?.busy) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
  }
  async observe(platform: AdapterPlatform, report: {state:string;selfId:string|null;businessHealth?:BusinessHealthObservation}, fence: BusinessHealthFence): Promise<boolean> {
    const parsed = report.businessHealth === undefined ? undefined : businessHealthObservation.parse(report.businessHealth);
    if (parsed && report.selfId !== null && parsed.scope.accountId !== report.selfId) throw STALE;
    // No positive evidence may be promoted from a future/expired observation.
    const at = this.now();
    if (parsed) this.noteFailure(platform,parsed,fence);
    if (parsed && (parsed.observedAt > at + 5_000 || at - parsed.observedAt > this.ttl)) return false;
    return this.write(platform,fence,before => {
      if (!parsed) {
        // Legacy online never clears a latch, including after an IPC/Core restart.
        if (report.selfId && before.accountId !== report.selfId) {
          before.accountId = report.selfId; before.scope = null; before.authRevision++; before.authLatched = false;
          before.authentication = 'unknown'; before.recovery = null; before.textAcceptedAt = null; before.voiceAcceptedAt = null;
        }
        before.generation = fence.generation;
        if (!before.authLatched) { before.scope=null; before.authentication='unknown'; before.textAcceptedAt=null; before.voiceAcceptedAt=null; }
        if (!before.authLatched) before.evidence = {source:'legacy',observedAt:at,receivedAt:at,expiresAt:at+this.ttl,reason:'LEGACY_UNVERIFIED'};
        return before;
      }
      const item = parsed;
      const scopeChanged = !sameBusinessScope(before.scope,item.scope);
      const sameAccount = before.accountId === item.scope.accountId;
      const sameSocket = before.generation===fence.generation && before.scope && sameConnection(before.scope,item.scope);
      if (sameSocket && item.sequence < before.sequence) return null;
      if (sameSocket && item.sequence===before.sequence && sameBusinessScope(before.scope,item.scope)) return before;
      const epochChanged = sameAccount && before.scope !== null && before.scope.authEpoch !== item.scope.authEpoch;
      const recovery = before.recovery;
      const recoveryMatches = recovery && recovery.operationId === item.operationId && sameConnection(recovery.scope,item.scope) &&
        recovery.authRevision === before.authRevision && recovery.expiresAt >= at && item.observedAt >= recovery.startedAt && item.source === 'reauthentication';
      const completed = recoveryMatches && this.recoveryFailures.get(platform)===this.failures.get(platform) && recovery.sawLoggedOut && item.publicFreshQr === true && epochChanged &&
        item.authentication === 'needs_revalidation' && item.reason === 'AUTHENTICATION_COMPLETED' && report.state === 'logged_in';
      // Same QQ/new epoch without explicit fresh-QR proof cannot retire any known failure.
      if (sameAccount && before.authLatched && !completed) {
        before.scope = {...item.scope}; before.generation = fence.generation; before.sequence = item.sequence;
        if (recoveryMatches && item.publicFreshQr === false && (report.state === 'logged_out' || report.state === 'error' || (report.state === 'login_pending' && item.reason === 'AUTHENTICATION_PENDING')) && sameBusinessScope(recovery.scope,item.scope)) recovery.sawLoggedOut = true;
        // A newer confirmed auth failure invalidates recovery rather than being hidden by it.
        if (item.authentication === 'reauth_required' && item.source === 'kernel_response') { before.authRevision++; before.recovery = null; before.evidence = this.observationEvidence(item,at); }
        else if (recovery && !sameConnection(recovery.scope,item.scope)) before.recovery = null;
        return before;
      }
      if (!sameAccount) {
        before.accountId = item.scope.accountId; before.authRevision++; before.authLatched = false;
        before.authentication = 'unknown'; before.recovery = null;
      }
      if (completed) { before.authRevision++; before.authLatched = false; before.authentication = 'needs_revalidation'; before.recovery = null; }
      else if (!sameAccount || epochChanged) { before.authentication = 'needs_revalidation'; before.recovery = null; }
      before.scope = {...item.scope}; before.generation = fence.generation; before.sequence = item.sequence;
      if (item.authentication === 'reauth_required') {
        before.authLatched = true; before.authentication = 'reauth_required'; before.authRevision++; before.recovery = null;
      }
      // A status/startup 'recently_accepted' claim is not a pending correlated business result.
      if (!before.authLatched && !completed && item.authentication !== 'reauth_required') before.authentication = 'needs_revalidation';
      if (recoveryMatches && item.publicFreshQr === false && (report.state === 'logged_out' || report.state === 'error' || (report.state === 'login_pending' && item.reason === 'AUTHENTICATION_PENDING')) && sameBusinessScope(recovery.scope,item.scope)) recovery.sawLoggedOut = true;
      // Uncorrelated upstream observations cannot prove business acceptance.
      before.evidence = this.observationEvidence(item.source==='upstream_acceptance' ? {...item,authentication:'needs_revalidation',reason:'STATUS_UNVERIFIED'} : item,at);
      if (scopeChanged) { before.textAcceptedAt = null; before.voiceAcceptedAt = null; }
      return before;
    });
  }
  /** Called by the manager only after PersistentLoginOperations has durably reserved this operation. */
  async beginRecovery(platform: AdapterPlatform, context: BusinessContext, fence: BusinessHealthFence): Promise<void> {
    const failureAtBegin=this.failures.get(platform);
    const applied=await this.write(platform,fence,before => {
      if (!sameBusinessScope(before.scope,context.scope)) throw STALE;
      before.recovery = {operationId:z.string().uuid().parse(context.operationId),scope:{...context.scope},authRevision:before.authRevision,
        startedAt:this.now(),expiresAt:this.now()+(this.options.recoveryTtlMs ?? 180_000),sawLoggedOut:false};
      return before;
    });
    if (!applied) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    this.recoveryFailures.set(platform,failureAtBegin);
  }
  /** A confirmed local rejection never reached the adapter. Cancel only its exact audited recovery. */
  async discardUnsentRecovery(platform:AdapterPlatform):Promise<void> {
    const selected=this.current(platform)?.recovery;if(!selected)return;
    const proof=await this.pool.query("SELECT operation_id FROM platform_login_recovery_audit WHERE platform=$1 AND operation_id=$2::uuid AND actor='core' AND terminal_outcome IN('offline','invalid')",[platform,selected.operationId]);
    if(proof.rowCount!==1)return;
    await this.write(platform,undefined,before=>{if(before.recovery?.operationId!==selected.operationId)return null;before.recovery=null;return before;});
  }

  /** Synchronous admission of a current strong negative, before any recovery transaction can commit. */
  noteFailure(platform:AdapterPlatform,item:BusinessHealthObservation,fence:BusinessHealthFence):void {
    if (item.source!=='kernel_response' || item.authentication!=='reauth_required') return;
    const prior=this.failures.get(platform);
    if (!this.acceptFailure(platform,item.scope,item.operationId,this.observationEvidence(item,this.now()),fence) || prior===this.failures.get(platform)) return;
    const accepted=this.failures.get(platform)!;
    // Already admitted current-scope negative evidence must settle even if the queued report loses its socket.
    void this.write(platform,undefined,before=>{
      if (before.accountId!==item.scope.accountId) return null;
      before.authLatched=true;before.authentication='reauth_required';before.authRevision++;before.recovery=null;
      before.textAcceptedAt=null;before.voiceAcceptedAt=null;before.evidence=copy(accepted.evidence);return before;
    }).catch(()=>{});
  }
  async drain():Promise<void> { await Promise.allSettled([...this.queues.values()]); }
  private acceptFailure(platform:AdapterPlatform,scope:BusinessScope,operationId:string,evidence:PersistedBusinessHealth['evidence'],fence:BusinessHealthFence):boolean {
    if (!this.options.ownsDatabase() || !fence.isCurrent() || this.generations.get(platform)!==fence.generation || !sameBusinessScope(this.states.get(platform)?.scope,scope)) return false;
    const key=JSON.stringify([scope,operationId]);
    if (this.failures.get(platform)?.key!==key) this.failures.set(platform,{scope:{...scope},key,evidence});
    return true;
  }
  /** Only manager-correlated pending command results may be supplied by runtime. */
  async result(platform: AdapterPlatform, result: BusinessResult, lane: 'text'|'voice', fence: BusinessHealthFence): Promise<boolean> {
    const item = businessResult.parse(result), at = this.now();
    const admittedFailure=item.errorClass==='auth_required' && this.acceptFailure(platform,item.scope,item.operationId,{source:'kernel_response',observedAt:at,receivedAt:at,expiresAt:at+this.ttl,reason:item.reason,...(item.kernelResult===undefined?{}:{kernelResult:item.kernelResult})},fence);
    // A negative accepted while the old scope was current must durably survive a recovery COMMIT race.
    return this.write(platform,admittedFailure?undefined:fence,before => {
      if (admittedFailure ? before.accountId!==item.scope.accountId : !sameBusinessScope(before.scope,item.scope) || before.generation !== fence.generation) return null;
      if (item.errorClass === 'auth_required') {
        before.authLatched = true; before.authentication = 'reauth_required'; before.authRevision++; before.recovery = null;
        before.textAcceptedAt = null; before.voiceAcceptedAt = null;
      } else if (!before.authLatched && item.outcome === 'accepted') {
        before.authentication = 'recently_accepted';
        if (lane === 'text') before.textAcceptedAt = at; else before.voiceAcceptedAt = at;
      }
      // We never replace a stronger auth failure with an unrelated success, unknown or API error.
      if (!before.authLatched || item.errorClass === 'auth_required') before.evidence = {
        source:item.stage === 'upstream_acceptance' ? 'upstream_acceptance' : item.stage === 'kernel_response' ? 'kernel_response' : 'status_probe',
        observedAt:at,receivedAt:at,expiresAt:at+this.ttl,reason:item.reason,...(item.kernelResult === undefined ? {} : {kernelResult:item.kernelResult}),
      };
      return before;
    });
  }
  private observationEvidence(item: BusinessHealthObservation, at: number): PersistedBusinessHealth['evidence'] {
    return {source:item.source,observedAt:item.observedAt,receivedAt:at,expiresAt:Math.min(at,item.observedAt)+this.ttl,reason:item.reason,
      ...(item.kernelResult === undefined ? {} : {kernelResult:item.kernelResult})};
  }
  private write(platform: AdapterPlatform, fence: BusinessHealthFence | undefined,
    change: (before: PersistedBusinessHealth) => PersistedBusinessHealth | null): Promise<boolean> {
    this.busy.set(platform,(this.busy.get(platform) ?? 0)+1);
    const check = () => { if (!this.options.ownsDatabase() || (fence && (!fence.isCurrent() || this.generations.get(platform) !== fence.generation))) throw STALE; };
    const run = (this.queues.get(platform) ?? Promise.resolve()).catch(()=>{}).then(async () => {
      let saved: PersistedBusinessHealth | undefined;
      let committed=false;
      let failureAtChange=this.failures.get(platform);
      const assertUnchanged=()=>{ check(); if (this.failures.get(platform)!==failureAtChange) throw STALE; };
      try {
        check();
        const applied = await transaction(this.pool,async client => {
          await client.query('SET LOCAL synchronous_commit = on'); check();
          const rows = await client.query<{businessHealth:unknown}>('SELECT business_health AS "businessHealth" FROM channel WHERE platform=$1 FOR UPDATE',[platform]); check();
          if (rows.rowCount !== 1) throw new Error('Missing business-health parent row');
          const raw = rows.rows[0]!.businessHealth;
          const old = raw === null ? initial() : persistedBusinessHealth.parse(raw);
          failureAtChange=this.failures.get(platform);
          const basis=copy(old), failure=failureAtChange;
          if (failure && failure.scope.accountId===basis.accountId && !basis.authLatched) {
            basis.authLatched=true;basis.authentication='reauth_required';basis.evidence=copy(failure.evidence);
          }
          const next = change(basis); if (!next) return false;
          next.revision = old.revision+1; saved = persistedBusinessHealth.parse(next);
          check();
          const result = await client.query(
            `UPDATE channel SET business_health=$2::jsonb WHERE platform=$1 AND business_health IS NOT DISTINCT FROM $3::jsonb AND COALESCE((business_health->>'revision')::bigint,0)=$4 AND COALESCE((business_health->>'authRevision')::bigint,0)=$5 AND (business_health->>'accountId') IS NOT DISTINCT FROM $6::text AND COALESCE((business_health->>'generation')::bigint,0)=$7`,
            [platform,JSON.stringify(saved),raw === null ? null : JSON.stringify(raw),old.revision,old.authRevision,old.accountId,old.generation]);
          if (result.rowCount !== 1) throw new Error('Business-health compare-and-set failed');
          assertUnchanged(); return true;
        },assertUnchanged);
        committed=true;
        if (saved) { assertUnchanged(); this.states.set(platform,saved); if (!saved.authLatched && failureAtChange===this.failures.get(platform)) this.failures.delete(platform); }
        return applied;
      } catch (error) {
        if (error === STALE && !committed) return false;
        // COMMIT/release/rollback ambiguity must synchronously fence every further handoff.
        this.fenced.add(platform); throw error;
      }
    }).finally(()=>this.busy.set(platform,Math.max(0,(this.busy.get(platform) ?? 1)-1)));
    this.queues.set(platform,run); return run;
  }
}

export type HealthLaneState = 'disabled'|'unsupported'|'blocked'|'eligible_unverified'|'observed_operational'|'unknown'|'stale';
export interface ChannelBusinessHealth {
  schemaVersion:1;
  adapter:{transport:'disabled'|'disconnected'|'handshaking'|'connected'|'unknown'};
  account:{reportedState:'reported_online'|'logged_out'|'login_pending'|'unknown'|'stale';authentication:'unknown'|'reauth_required'|'needs_revalidation'|'recently_accepted'|'unavailable'};
  smsForwarding:{state:HealthLaneState;reason:string}; smsCommands:{state:HealthLaneState;reason:string};
  evidence:PersistedBusinessHealth['evidence'] & {stale:boolean}; delivery:'unobserved';
  recommendedAction:'reauthenticate'|'check_adapter'|'check_api_credentials'|'none';
}
/** A projection only: never used instead of the final admit() gate. */
export function projectBusinessHealth(input:{snapshot:BusinessHealthSnapshot|null;persisted?:unknown;transport:ChannelBusinessHealth['adapter']['transport'];
  reportedState:string;isCurrent:boolean;smsForwardingEnabled:boolean;smsCommandsEnabled:boolean;paired:boolean|null;consent:boolean|null;now?:number}):ChannelBusinessHealth {
  const parsed = persistedBusinessHealth.safeParse(input.persisted);
  const value = input.snapshot ?? (parsed.success ? {...parsed.data,fenced:true} : null);
  const ev = value?.evidence ?? emptyEvidence(), now = input.now ?? Date.now();
  const stale = ev.expiresAt === null || now > ev.expiresAt || ev.receivedAt === null || now < ev.receivedAt || !input.isCurrent;
  const blocked = value?.authLatched === true;
  const authentication = blocked ? 'reauth_required' : value?.fenced ? 'unavailable' : !input.isCurrent ? 'unknown' : stale && value?.authentication==='recently_accepted' ? 'needs_revalidation' : value?.authentication ?? 'unknown';
  const reportedState = !input.isCurrent ? 'stale' : input.reportedState === 'logged_in' ? 'reported_online' :
    input.reportedState === 'logged_out' ? 'logged_out' : input.reportedState === 'login_pending' ? 'login_pending' : 'unknown';
  const lane = (enabled:boolean,forward:boolean):{state:HealthLaneState;reason:string} => {
    if (!enabled || input.transport === 'disabled') return {state:'disabled',reason:'POLICY_DISABLED'};
    if (blocked) return {state:'blocked',reason:'QQ_AUTH_REQUIRED'};
    if (value?.fenced) return {state:'blocked',reason:'PERSISTENCE_UNCONFIRMED'};
    if (ev.reason==='API_CREDENTIALS') return {state:'blocked',reason:'API_CREDENTIALS'};
    if (input.paired !== true) return {state:'blocked',reason:input.paired === false ? 'NEEDS_PAIRING' : 'UNKNOWN_RESULT'};
    if (forward && input.consent !== true) return {state:'blocked',reason:input.consent === false ? 'POLICY_DISABLED' : 'CONSENT_REQUIRED'};
    if (value?.scope===null) return {state:'unknown',reason:'LEGACY_UNVERIFIED'};
    if (stale) return {state:'stale',reason:ev.reason};
    if (input.transport !== 'connected' || reportedState !== 'reported_online') return {state:'blocked',reason:'ADAPTER_UNAVAILABLE'};
    // Generic text acceptance has no SMS-command/forwarding lane identity; never elevate either lane from it.
    return {state:'eligible_unverified',reason:value?.scope ? 'STATUS_UNVERIFIED' : 'LEGACY_UNVERIFIED'};
  };
  return {schemaVersion:1,adapter:{transport:input.transport},account:{reportedState,authentication},smsForwarding:lane(input.smsForwardingEnabled,true),smsCommands:lane(input.smsCommandsEnabled,false),
    evidence:{...ev,stale},delivery:'unobserved',recommendedAction:blocked ? 'reauthenticate' : ev.reason === 'API_CREDENTIALS' ? 'check_api_credentials' : input.transport !== 'connected' || value?.fenced ? 'check_adapter' : 'none'};
}
