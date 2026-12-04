import { createHash, randomUUID } from 'node:crypto';
import { IpcDecoder, decodeAdapterJson, encodeAdapterJson, encodeIpcFrame } from '@voipgw/protocol';
import type { MediaFrame, BusinessScope, BusinessContext, BusinessHealthObservation, BusinessResult } from '@voipgw/protocol';
import { ulid } from 'ulid';

export type AdapterPlatform = 'qq' | 'telegram';
export type AdapterLoginCommand = 'account.login' | 'account.login.submit' | 'account.logout';
type AdapterLoginPrompt = { step: 'qr' | 'phone' | 'code' | 'password'; qrPngBase64: string | null; hint: string | null };
export type AdapterLoginStep = AdapterLoginPrompt & { challengeId: string };
export type AdapterAck = { refId: string; ok: boolean; error: string | null; businessHealthV1?: 1; result?: BusinessResult };
export type AdapterAdmissionCode = 'CHANNEL_UNAVAILABLE' | 'CAPABILITY_UNSUPPORTED' | 'BAD_MESSAGE' | 'INTERNAL';
type LateEvidence = (ack: AdapterAck) => Promise<void>;
const LATE_ACK_WINDOW_MS = 30_000;
type AckWindow = {deadline: number; timer: ReturnType<typeof setTimeout> | undefined};
type PendingAck = AckWindow & { businessContext?: BusinessContext; lane?: 'text'|'voice'; resolve: (ack: AdapterAck) => void; reject: (error: Error) => void; observeLate?: LateEvidence};
type LateAck = AckWindow & {observe: LateEvidence};
export type AdapterLoginDispatch = (observeLate?: LateEvidence, operationId?: string) => Promise<AdapterAck>;
export interface AdapterLoginTransport {
  /** Prepare without writing. The one-shot dispatch rechecks the same live adapter session. */
  prepareLogin(platform: AdapterPlatform, type: AdapterLoginCommand, payload: unknown): AdapterLoginDispatch;
}
type Message = ReturnType<typeof decodeAdapterJson>;
type AccountState = { state: string; selfId: string | null };
export type AdapterAccountReadback = 'unsupported' | 'logged_out' | 'login_pending' | 'logged_in' | 'offline' | 'banned' | 'error' | 'unknown';
type ReportedCapabilities = { businessHealthV1?: 1; login: boolean; scopedText?: 1; scopedSmsCommands?: 1; scopedNotifications?: 1; scopedSmsForward?: 1; scopedAlertPush?: 1; sendMessage?: boolean; receiveMessage?: boolean; dial?: boolean; receiveAudio?: boolean; sendAudio?: boolean };
export type TelegramNotificationKind='sms'|'alert';
export interface AdapterTextAttachment {
  readonly accountId: string;
  isCurrent(): boolean;
  send(userId: string, text: string, admit: () => void): Promise<AdapterAck>;
}
export interface AdapterQqTextAttachment {
  readonly accountId: string; readonly authEpoch: string | null; readonly scope: BusinessScope | null;
  isCurrent(): boolean;
  /** Pinned identity/hard authority only; never authorizes a socket write. */
  isIdentityCurrent?(): boolean;
  /** Bounded pre-handoff wait for this identity, not a recapture/retry. */
  awaitStableCurrent?(timeoutMs?: number): Promise<boolean>;
  send(userId: string, text: string, admit: () => void | Promise<void>, revalidate?: () => Promise<void>): Promise<AdapterAck>;
}
export interface AdapterSocket { write(data: Uint8Array): void; destroy(): void }
export interface AdapterManagerDeps {
  telegramTextAccountId?: string;
  admitBusiness?(platform: AdapterPlatform, scope: BusinessScope | null, accountId: string): void;
  assertBusinessCurrent?(platform: AdapterPlatform, scope: BusinessScope | null, accountId: string): void;
  onBusinessResult?(platform: AdapterPlatform, result: BusinessResult, lane: 'text'|'voice', generation: number, isCurrent: () => boolean): Promise<void>;
  onBusinessFailure?(platform:AdapterPlatform,observation:BusinessHealthObservation,generation:number):void;
  onRecoveryDispatch?(platform: AdapterPlatform, context: BusinessContext, generation: number, isCurrent: () => boolean): Promise<void>;
  // Callbacks are ordered per connection. They must not log login credentials.
  onEvent(platform: AdapterPlatform, message: Message, generation: number): Promise<void>;
  onDisconnect(platform: AdapterPlatform, generation: number): Promise<void>;
  onAttach?(platform: AdapterPlatform, generation: number): void;
  onLoginStep?(platform: AdapterPlatform, step: AdapterLoginStep, generation: number, isCurrent: () => boolean): void | Promise<void>;
  /** Voice (I5): an IPC audio frame from the adapter (48 kHz, 20 ms). */
  onAudio?(platform: AdapterPlatform, channel: number, frame: MediaFrame): void;
}

export class UnsupportedAdapterEvent extends Error {}
/** Only raised before a command can reach the socket; adapter NACKs are not this evidence. */
export class AdapterAdmissionRejected extends Error {
  constructor(readonly code: AdapterAdmissionCode) { super(code); }
}

/** Control-plane transport. A connection generation is not a verified bridge-account identity. */
export class AdapterManager implements AdapterLoginTransport {
  private sessions = new Map<AdapterPlatform, Session>();
  private generations = new Map<AdapterPlatform, number>();
  private accepting = true;
  private readonly evidenceWrites = new Set<Promise<void>>();
  constructor(private readonly deps: AdapterManagerDeps, private readonly timeoutMs = 10_000,
    private readonly now: () => number = () => performance.now()) {}
  attach(platform: AdapterPlatform, socket: AdapterSocket): { data(bytes: Uint8Array): void; close(): void } {
    if (!this.accepting) { socket.destroy(); throw new Error('manager closed'); }
    const generation = (this.generations.get(platform) ?? 0) + 1;
    this.generations.set(platform, generation);
    const previous = this.sessions.get(platform);
    this.sessions.delete(platform);
    previous?.stop();
    try { this.deps.onAttach?.(platform, generation); } catch (error) { socket.destroy(); throw error; }
    const deps: AdapterManagerDeps = {...this.deps,onBusinessResult:this.deps.onBusinessResult && ((platform,result,lane,generation,isCurrent)=>{
      const work=this.deps.onBusinessResult!(platform,result,lane,generation,isCurrent);
      this.evidenceWrites.add(work); void work.finally(()=>this.evidenceWrites.delete(work)).catch(()=>{}); return work;
    })};
    const session: Session = new Session(platform, generation, socket, deps, this.timeoutMs, this.now,
      (): boolean => this.accepting && this.sessions.get(platform) === session, () => {
      if (this.sessions.get(platform) !== session) return;
      this.sessions.delete(platform);
      void this.deps.onDisconnect(platform, generation).catch(() => {});
    });
    this.sessions.set(platform, session);
    return { data: bytes => session.data(bytes), close: () => session.stop() };
  }
  prepareLogin(platform: AdapterPlatform, type: AdapterLoginCommand, payload: unknown): AdapterLoginDispatch {
    const session = this.sessions.get(platform);
    if (!this.accepting) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    const missingSession = type === 'account.login.submit' ? 'BAD_MESSAGE' : 'CHANNEL_UNAVAILABLE';
    if (!session) throw new AdapterAdmissionRejected(missingSession);
    const dispatch = session.prepareLogin(type, payload);
    return (observeLate,operationId) => {
      if (!this.accepting) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
      if (this.sessions.get(platform) !== session) throw new AdapterAdmissionRejected(missingSession);
      return dispatch(observeLate && (ack => {
        const work = Promise.resolve().then(() => observeLate(ack)).catch(() => {});
        this.evidenceWrites.add(work);
        void work.then(() => this.evidenceWrites.delete(work));
        return work;
      }),operationId);
    };
  }
  async send(platform: AdapterPlatform, type: AdapterLoginCommand | 'message.send', payload: unknown): Promise<AdapterAck> {
    if (type === 'message.send') throw new AdapterAdmissionRejected('CAPABILITY_UNSUPPORTED');
    return this.prepareLogin(platform, type, payload)();
  }
  /** A pinned local adapter only; general message.send remains disabled. */
  captureTelegramText(generation?: number, requireSms=false, notificationKind?:TelegramNotificationKind): AdapterTextAttachment | null {
    const accountId = this.deps.telegramTextAccountId;
    if (!this.accepting || !accountId) return null;
    return this.sessions.get('telegram')?.captureText(accountId,generation,requireSms,notificationKind) ?? null;
  }
  captureQqText(generation?: number): AdapterQqTextAttachment | null {
    return this.accepting ? this.sessions.get('qq')?.captureQqText(generation) ?? null : null;
  }
  qqForwardIntentScope(): {accountId:string;authEpoch:string|null;scope:BusinessScope|null;blockedReason?:'reauth_required'|'not_ready'} | null {
    return this.accepting ? this.sessions.get('qq')?.qqIntentScope() ?? null : null;
  }
  loginStep(platform: AdapterPlatform): AdapterLoginStep | null {
    return this.accepting ? this.sessions.get(platform)?.loginStep() ?? null : null;
  }
  /** All startup reports were accepted. Does not indicate platform login or voice capability. */
  status(platform: AdapterPlatform): 'online' | 'offline' | 'unknown' {
    const session = this.sessions.get(platform);
    return !this.accepting || !session ? 'offline' : session.isReady() ? 'online' : 'unknown';
  }
  accountReadback(platform: AdapterPlatform): AdapterAccountReadback {
    return this.accepting ? this.sessions.get(platform)?.accountReadback() ?? 'unknown' : 'unknown';
  }
  /** The adapter reported dial and both audio directions on its current session. */
  voiceReady(platform: AdapterPlatform): boolean {
    return this.accepting && (this.sessions.get(platform)?.voiceReady() ?? false);
  }
  sendText(platform: AdapterPlatform, userId: string, text: string): Promise<AdapterAck> {
    const session = this.sessions.get(platform);
    if (!this.accepting || !session || platform === 'telegram') return Promise.reject(new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE'));
    const attachment = session.captureQqText();
    return attachment ? attachment.send(userId,text,()=>{}) : Promise.reject(new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE'));
  }
  async call(platform: AdapterPlatform, type: 'call.dial' | 'call.hangup', payload: unknown): Promise<AdapterAck> {
    const session = this.sessions.get(platform);
    if (!this.accepting || !session) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    return session.call(type, payload);
  }
  sendAudio(platform: AdapterPlatform, channel: number, frame: MediaFrame): void {
    if (this.accepting) this.sessions.get(platform)?.sendAudio(channel, frame);
  }
  stopAdmission(): void { this.accepting = false; }
  /** Call after closing sessions: late evidence already admitted must settle before closing the pool. */
  async drainEvidence(): Promise<void> { await Promise.all([...this.evidenceWrites]); }
  close(): void {
    this.stopAdmission();
    const errors: unknown[] = [];
    for (const session of [...this.sessions.values()]) { try { session.stop(); } catch (error) { errors.push(error); } }
    if (errors.length) throw new AggregateError(errors, 'adapter session cleanup failed; outcome unknown');
  }
}

function sameScopeOrNull(a:BusinessScope|null,b:BusinessScope|null):boolean { return a===null && b===null || sameScope(a,b); }
function sameScope(a:BusinessScope|null|undefined,b:BusinessScope|null|undefined):boolean {
  return !!a && !!b && a.instanceId===b.instanceId && a.connectionId===b.connectionId && a.accountId===b.accountId && a.authEpoch===b.authEpoch;
}
const startup = ['adapter.hello', 'capabilities', 'account.state'] as const;
const inbound = new Set<string>([...startup, 'login.step', 'message.received', 'call.state', 'call.incoming.rejected']);

class Session {
  private decoder = new IpcDecoder();
  private active = true;
  private phase = 0;
  private loginSupported = false;
  private scopedText = false;
  private scopedSmsCommands = false;
  private scopedSmsForward = false;
  private scopedAlertPush = false;
  private businessHealthV1 = false;
  private healthScope: BusinessScope | null = null;
  private healthSequence = -1;
  private lastHealth: BusinessHealthObservation | null = null;
  private authLatched = false;
  private recovery: {operationId:string;scope:BusinessScope;sawLoggedOut:boolean} | null = null;
  private voice = false;
  private plainText = false;
  private textPaused = false;
  private account: AccountState | undefined;
  private step: AdapterLoginStep | null = null;
  private controlRevision = 0;
  private qqIdentityRevision = 0;
  private qqInvalidatingReports = 0;
  private controlReports = 0;
  private queue = Promise.resolve();
  private queued = 0;
  private readonly pending = new Map<string, PendingAck>();
  private readonly lateAcks = new Map<string, LateAck>();
  private seen = new Map<string, { digest: string; ack: AdapterAck }>();
  constructor(private platform: AdapterPlatform, private generation: number, private socket: AdapterSocket, private deps: AdapterManagerDeps, private timeoutMs: number,
    private readonly now: () => number, private readonly admitsLogin: () => boolean, private closed: () => void) {}
  isReady(): boolean { return this.active && this.phase === startup.length; }
  /** Accepted reports from the current local attachment only. No peer/identity fields. */
  accountReadback(): AdapterAccountReadback {
    if (!this.admitsLogin() || !this.isReady() || this.controlReports !== 0 || this.textPaused) return 'unknown';
    if (!this.loginSupported) return 'unsupported';
    const state = this.account?.state;
    switch (state) {
      case 'logged_in': return this.account?.selfId ? state : 'unknown';
      case 'logged_out': case 'login_pending': case 'offline': case 'banned': case 'error': return state;
      default: return 'unknown';
    }
  }
  loginStep(): AdapterLoginStep | null { return this.isReady() && this.controlReports === 0 && this.step ? { ...this.step } : null; }
  data(bytes: Uint8Array): void {
    if (!this.active) return;
    try {
      for (const frame of this.decoder.push(bytes)) {
        if (frame.type === 2) {
          if (this.isReady() && this.voice) { try { this.deps.onAudio?.(this.platform, frame.audioChannel, frame.media); } catch { /* best effort */ } }
          continue;
        }
        const message = decodeAdapterJson(frame.data);
        // ACKs bypass callbacks and remain scoped to this socket's pending command IDs.
        if (message.type === 'ack') {
          const ack=message.payload as AdapterAck;
          if (ack.result && !this.businessHealthV1) { this.stop(); return; }
          this.ack(ack); continue;
        }
        if (message.type==='account.state' && this.businessHealthV1) {
          const health=(message.payload as {businessHealth?:BusinessHealthObservation}).businessHealth;
          if (health?.source==='kernel_response' && health.authentication==='reauth_required' && sameScope(this.healthScope,health.scope) && health.sequence>=this.healthSequence) {
            this.authLatched=true;this.recovery=null;this.deps.onBusinessFailure?.(this.platform,health,this.generation);
          }
        }
        if (++this.queued > 500) { this.stop(); return; }
        let reportPending = ['capabilities','account.state','login.step'].includes(message.type);
        const invalidatesQq = reportPending && !this.sameQqOnlineObservation(message);
        // Fence changed/negative identity at enqueue, before any report SQL can await.
        if (invalidatesQq) { this.qqIdentityRevision++; this.qqInvalidatingReports++; }
        if (reportPending) this.controlReports++;
        const reportSettled = () => { if (reportPending) { reportPending = false; this.controlReports--; if (invalidatesQq) this.qqInvalidatingReports--; } };
        this.queue = this.queue.then(() => this.receive(message, reportSettled)).catch(() => this.stop()).finally(() => { reportSettled(); this.queued--; });
      }
    } catch { this.stop(); }
  }
  /** Only a normal same-scope online probe is observational, not a new identity. */
  private sameQqOnlineObservation(message: Message): boolean {
    if (message.type !== 'account.state' || !this.isReady() || this.textPaused) return false;
    const next=message.payload as AccountState & {businessHealth?:BusinessHealthObservation};
    const health=next.businessHealth;
    return next.state==='logged_in' && this.account?.state==='logged_in' && next.selfId===this.account.selfId &&
      (!this.businessHealthV1 ? health===undefined : !!health && sameScope(this.healthScope,health.scope) &&
        health.source==='status_probe' && health.reason==='STATUS_UNVERIFIED' &&
        (health.authentication==='needs_revalidation' || health.authentication==='recently_accepted'));
  }
  private async receive(message: Message, reportSettled: () => void): Promise<void> {
    if (!this.active) return;
    const digest = createHash('sha256').update(JSON.stringify(message)).digest('hex');
    const previous = this.seen.get(message.id);
    if (previous) {
      if (previous.digest !== digest) { this.stop(); return; }
      this.writeAck(previous.ack);
      return;
    }
    const initializing = this.phase < startup.length;
    if (!inbound.has(message.type) || (initializing ? message.type !== startup[this.phase] : message.type === 'adapter.hello')) { this.stop(); return; }
    if (message.type === 'adapter.hello' && (message.payload as {platform: AdapterPlatform}).platform !== this.platform) { this.stop(); return; }
    const controlReport = message.type === 'capabilities' || message.type === 'account.state';
    const health = message.type === 'account.state' ? (message.payload as {businessHealth?:BusinessHealthObservation}).businessHealth : undefined;
    if (health) {
      if (!this.businessHealthV1) { this.stop(); return; }
      const state = message.payload as AccountState;
      if (state.selfId !== null && state.selfId !== health.scope.accountId) { this.stop(); return; }
      if (this.healthScope && (this.healthScope.instanceId !== health.scope.instanceId || this.healthScope.connectionId !== health.scope.connectionId)) { this.stop(); return; }
      if (health.sequence < this.healthSequence || health.sequence===this.healthSequence && JSON.stringify(health)!==JSON.stringify(this.lastHealth)) { this.stop(); return; }
    }
    let ack: AdapterAck;
    let prompt: AdapterLoginStep | null = null;
    try {
      if (message.type === 'login.step' && (!this.loginSupported || this.account?.state !== 'login_pending')) throw new UnsupportedAdapterEvent();
      await this.deps.onEvent(this.platform, message, this.generation);
      if (!this.active) return;
      if (message.type === 'capabilities') {
        const capabilities = message.payload as ReportedCapabilities;
        this.loginSupported = capabilities.login;
        this.businessHealthV1 = capabilities.businessHealthV1 === 1;
        this.scopedText = capabilities.scopedText === 1 && capabilities.sendMessage === true && capabilities.receiveMessage === true;
        this.scopedSmsCommands = this.scopedText && capabilities.scopedSmsCommands === 1;
        const notifications=this.scopedText && capabilities.scopedNotifications===1;
        this.scopedSmsForward=notifications && capabilities.scopedSmsForward===1;
        this.scopedAlertPush=notifications && capabilities.scopedAlertPush===1;
        this.plainText = capabilities.sendMessage === true && capabilities.receiveMessage === true;
        this.voice = capabilities.dial === true && capabilities.receiveAudio === true && capabilities.sendAudio === true;
        if (!this.loginSupported) this.step = null;
      } else if (message.type === 'account.state') {
        const next = message.payload as AccountState;
        if (next.state !== 'login_pending' || next.selfId !== this.account?.selfId || this.account?.state !== next.state) this.step = null;
        this.account = { state: next.state, selfId: next.selfId };
        this.textPaused = false;
        if (health) {
          const recovery = this.recovery;
          const matches = recovery && health.source === 'reauthentication' && health.operationId === recovery.operationId && health.scope.instanceId === recovery.scope.instanceId && health.scope.connectionId === recovery.scope.connectionId && health.scope.accountId === recovery.scope.accountId;
          if (matches && health.publicFreshQr === false && (next.state === 'logged_out' || next.state === 'error' || (next.state === 'login_pending' && health.reason === 'AUTHENTICATION_PENDING')) && sameScope(health.scope,recovery.scope)) recovery.sawLoggedOut = true;
          const completed = matches && recovery.sawLoggedOut && health.publicFreshQr === true && health.scope.authEpoch !== recovery.scope.authEpoch && health.authentication === 'needs_revalidation' && next.state === 'logged_in' && health.reason === 'AUTHENTICATION_COMPLETED';
          if (this.healthScope?.accountId !== health.scope.accountId || completed) this.authLatched = false;
          if (health.authentication === 'reauth_required') { this.authLatched = true; if (health.source==='kernel_response') this.recovery = null; }
          else if (completed) this.recovery = null;
          this.healthScope = Object.freeze({...health.scope}); this.healthSequence = health.sequence; this.lastHealth = health;
        }
      } else if (message.type === 'login.step') {
        // Exact duplicate frames return above; only a newly accepted report gets an ID.
        this.step = prompt = { ...(message.payload as AdapterLoginPrompt), challengeId: randomUUID() };
      }
      if (controlReport || prompt) this.controlRevision++;
      ack = { refId: message.id, ok: true, error: null, ...(message.type === 'capabilities' && this.businessHealthV1 ? {businessHealthV1:1 as const} : {}) };
    } catch (error) {
      ack = { refId: message.id, ok: false, error: error instanceof UnsupportedAdapterEvent ? 'CAPABILITY_UNSUPPORTED' : 'INTERNAL' };
    } finally {
      reportSettled();
    }
    if (!this.active) return;
    this.seen.set(message.id, {digest, ack});
    if (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value!);
    this.writeAck(ack);
    if (!this.active) return;
    if (initializing && ack.ok) this.phase++;
    if ((initializing || controlReport) && !ack.ok) { this.stop(); return; }
    if (prompt) {
      const accepted = prompt;
      const isCurrent = () => this.isReady() && this.controlReports === 0 && this.step === accepted;
      try {
        const enqueue = this.deps.onLoginStep?.(this.platform, { ...accepted }, this.generation, isCurrent);
        void Promise.resolve(enqueue).catch(() => {});
      } catch { /* Notification is optional and cannot undo the ACK. */ }
    }
  }
  private assertBusiness(scope:BusinessScope|null=this.healthScope,accountId:string|null|undefined=this.account?.selfId):void {
    if (!this.admitsLogin() || !this.isReady() || this.authLatched || !accountId || (this.businessHealthV1 && !scope)) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    this.deps.admitBusiness?.(this.platform,scope,accountId);
  }
  private businessAdmitted():boolean { try { this.assertBusiness(); return true; } catch { return false; } }
  private qqIdentityReady(scope=this.healthScope,accountId=this.account?.selfId):boolean {
    if (!this.admitsLogin() || !this.isReady() || this.qqInvalidatingReports!==0 || this.authLatched || !accountId ||
      this.account?.state!=='logged_in' || this.account.selfId!==accountId || this.textPaused || !this.plainText ||
      !sameScopeOrNull(this.healthScope,scope) || (this.businessHealthV1 && !scope)) return false;
    try { (this.deps.assertBusinessCurrent ?? this.deps.admitBusiness)?.(this.platform,scope,accountId); return true; } catch { return false; }
  }
  /** Metadata only. In particular a known failed identity is not hidden by capture returning null. */
  qqIntentScope():{accountId:string;authEpoch:string|null;scope:BusinessScope|null;blockedReason?:'reauth_required'|'not_ready'}|null {
    const accountId=this.healthScope?.accountId ?? this.account?.selfId;
    if (!accountId) return null;
    return Object.freeze({accountId,authEpoch:this.healthScope?.authEpoch ?? null,scope:this.healthScope,
      ...(!this.qqIdentityReady()?{blockedReason:this.authLatched?'reauth_required':'not_ready'}:{})});
  }
  captureQqText(generation?:number):AdapterQqTextAttachment|null {
    const accountId=this.account?.selfId;
    if (!accountId || generation!==undefined && generation!==this.generation) return null;
    const revision=this.qqIdentityRevision,scope=this.healthScope;
    const isIdentityCurrent=()=>this.qqIdentityRevision===revision && this.qqIdentityReady(scope,accountId);
    const isCurrent=()=>isIdentityCurrent() && this.controlReports===0 && this.businessAdmitted();
    if (!isIdentityCurrent()) return null;
    const awaitStableCurrent=async(timeoutMs=1000):Promise<boolean>=>{
      const deadline=performance.now()+Math.max(0,Math.min(timeoutMs,1000));
      while (isIdentityCurrent()) {
        if (isCurrent()) return true;
        const remaining=deadline-performance.now(); if (remaining<=0) return false;
        await new Promise<void>(resolve=>setTimeout(resolve,Math.min(10,remaining)));
      }
      return false;
    };
    return Object.freeze({accountId,authEpoch:scope?.authEpoch??null,scope,isCurrent,isIdentityCurrent,awaitStableCurrent,send:async(userId:string,text:string,admit:()=>void|Promise<void>,revalidate?:()=>Promise<void>)=>{
      if (!isIdentityCurrent()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
      if (!/^[1-9][0-9]{0,18}$/.test(userId) || !text.length || text.length>16384) throw new AdapterAdmissionRejected('BAD_MESSAGE');
      const id='ipc_'+ulid();
      const context:BusinessContext|undefined=scope?{version:1,scope,operationId:id}:undefined;
      let bytes:Uint8Array,write:AdapterSocket['write'];
      try { bytes=encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type:'message.send',id,ts:Date.now(),payload:{accountId,userId,text,...(context?{businessContext:context}:{})}})});write=this.socket.write; }
      catch { throw new AdapterAdmissionRejected('BAD_MESSAGE'); }
      await admit();
      const stableDeadline=performance.now()+1000;
      while (!isCurrent()) {
        if (!revalidate || performance.now()>=stableDeadline) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
        if (!await awaitStableCurrent(Math.max(0,stableDeadline-performance.now()))) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
        // A wait after durable handoff must not borrow changed pair/policy/device authority.
        await revalidate();
      }
      // No await between final policy/identity/health gate and the actual write.
      if (!isCurrent()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
      this.assertBusiness(scope,accountId);
      return this.writeAndWait(id,bytes,write,undefined,context,'text');
    }});
  }
  voiceReady(): boolean { return this.isReady() && this.voice && this.account?.state === 'logged_in' && this.businessAdmitted(); }
  call(type: 'call.dial' | 'call.hangup', payload: unknown): Promise<AdapterAck> {
    if (!this.isReady() || !this.voice) return Promise.reject(new AdapterAdmissionRejected('CAPABILITY_UNSUPPORTED'));
    const id = 'ipc_' + ulid();
    let bytes: Uint8Array;
    const scope=this.healthScope;
    const context:BusinessContext|undefined=type==='call.dial' && this.businessHealthV1 && scope?{version:1,scope,operationId:id}:undefined;
    try {
      if (type==='call.dial') this.assertBusiness();
      const body=context?{...(payload as object),businessContext:context}:payload;
      bytes = encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type,id,ts:Date.now(),payload:body})});
    } catch (error) { return Promise.reject(error instanceof AdapterAdmissionRejected ? error : new AdapterAdmissionRejected('BAD_MESSAGE')); }
    if (type==='call.dial') this.assertBusiness();
    return this.writeAndWait(id, bytes, this.socket.write,undefined,context,context?'voice':undefined);
  }
  sendAudio(channel: number, frame: MediaFrame): void {
    if (!this.isReady() || !this.voice) return;
    try { this.socket.write(encodeIpcFrame({type:2,audioChannel:channel,media:frame})); } catch { /* best effort */ }
  }
  private textReady(accountId: string): boolean {
    return this.admitsLogin() && this.isReady() && this.controlReports === 0 && !this.textPaused && this.scopedText &&
      this.account?.state === 'logged_in' && this.account.selfId === accountId;
  }
  captureText(accountId:string,generation?:number,requireSms=false,notificationKind?:TelegramNotificationKind):AdapterTextAttachment|null {
    const ready=()=>this.textReady(accountId) && (!requireSms||this.scopedSmsCommands) &&
      (notificationKind===undefined || (notificationKind==='sms'?this.scopedSmsForward:this.scopedAlertPush));
    if ((generation !== undefined && generation !== this.generation) || !ready()) return null;
    const revision = this.controlRevision;
    const isCurrent = () => this.controlRevision === revision && ready();
    return Object.freeze({accountId,isCurrent,send:async(userId:string,text:string,admit:()=>void)=>{
      if (!isCurrent()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
      if (!/^[1-9][0-9]{0,18}$/.test(userId) || !text.length || text.length > 4096) throw new AdapterAdmissionRejected('BAD_MESSAGE');
      const id = 'ipc_' + ulid();
      let bytes: Uint8Array, write: AdapterSocket['write'];
      try {
        bytes = encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type:'message.send',id,ts:Date.now(),payload:{accountId,userId,text,...(notificationKind===undefined?{}:{notificationKind})}})});
        write = this.socket.write;
      } catch { throw new AdapterAdmissionRejected('INTERNAL'); }
      admit();
      if (!isCurrent()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
      if (this.pending.has(id) || this.lateAcks.has(id)) throw new AdapterAdmissionRejected('INTERNAL');
      return this.writeAndWait(id,bytes,write);
    }});
  }
  private assertLoginReady(): void {
    if (!this.admitsLogin() || !this.isReady() || this.controlReports !== 0) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    if (!this.loginSupported) throw new AdapterAdmissionRejected('CAPABILITY_UNSUPPORTED');
  }
  prepareLogin(type: AdapterLoginCommand, payload: unknown): AdapterLoginDispatch {
    let wirePayload = payload;
    let challengeId: string | undefined;
    if (type === 'account.login.submit') {
      const input = payload as Partial<{step: unknown; value: unknown; challengeId: unknown}> | null | undefined;
      const challenge = this.step;
      if (!challenge || input?.step !== challenge.step || input.challengeId !== challenge.challengeId ||
          typeof input.value !== 'string' || input.value.length === 0) throw new AdapterAdmissionRejected('BAD_MESSAGE');
      challengeId = challenge.challengeId;
      wirePayload = { step: challenge.step, value: input.value };
    }
    this.assertLoginReady();
    const revision = this.controlRevision;
    const id = 'ipc_' + ulid();
    let bytes: Uint8Array;
    try { bytes = encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type,id,ts:Date.now(),payload:wirePayload})}); }
    catch { throw new AdapterAdmissionRejected('INTERNAL'); }
    const assertCurrent = () => {
      if (challengeId !== undefined && this.step?.challengeId !== challengeId) throw new AdapterAdmissionRejected('BAD_MESSAGE');
      this.assertLoginReady();
      if (this.controlRevision !== revision) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
    };
    let used = false;
    return (observeLate,operationId) => {
      if (used) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
      assertCurrent(); used=true;
      const context:BusinessContext|undefined=type==='account.login' && this.businessHealthV1 && this.healthScope && operationId ? {version:1,scope:this.healthScope,operationId}:undefined;
      const dispatch=()=>{
        assertCurrent();
        if (context) {
          this.recovery={operationId:context.operationId,scope:context.scope,sawLoggedOut:false};
          bytes=encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type,id,ts:Date.now(),payload:{businessContext:context}})});
        }
        let write:AdapterSocket['write'];
        try {write=this.socket.write;} catch {throw new AdapterAdmissionRejected('INTERNAL');}
        assertCurrent();
        if (this.pending.has(id) || this.lateAcks.has(id)) throw new AdapterAdmissionRejected('INTERNAL');
        this.step=null;this.controlRevision++;this.qqIdentityRevision++;this.textPaused=true;
        return this.writeAndWait(id,bytes,write,observeLate,context);
      };
      return context && this.deps.onRecoveryDispatch ? this.deps.onRecoveryDispatch(this.platform,context,this.generation,()=>this.admitsLogin() && this.active && sameScope(this.healthScope,context.scope)).then(dispatch) : dispatch();
    };
  }
  private writeAndWait(id:string,bytes:Uint8Array,write:AdapterSocket['write'],observeLate?:LateEvidence,businessContext?:BusinessContext,lane?:'text'|'voice'): Promise<AdapterAck> {
    return new Promise((resolve,reject)=>{
      const entry:PendingAck={resolve,reject,observeLate,businessContext,lane,deadline:this.now()+this.timeoutMs,timer:undefined};
      this.pending.set(id,entry);
      try { Reflect.apply(write,this.socket,[bytes]); }
      catch {
        if (this.take(this.pending,id,entry)) reject(new Error('send failed; outcome unknown'));
        return;
      }
      // A synchronous ACK or close may already have consumed this entry.
      this.watch(this.pending,id,entry,at=>{
        entry.reject(new Error('timeout; outcome unknown'));
        const deadline=entry.deadline+LATE_ACK_WINDOW_MS;
        if (this.active && entry.observeLate && at<deadline) this.rememberLateAck(id,entry.observeLate,deadline,at);
      });
    });
  }
  private take<T extends AckWindow>(entries: Map<string, T>, id: string, entry: T): boolean {
    if (entries.get(id) !== entry) return false;
    entries.delete(id);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = undefined;
    return true;
  }
  private watch<T extends AckWindow>(entries: Map<string,T>, id: string, entry: T, expired: (at:number)=>void, unref = false): void {
    const check = () => {
      if (entries.get(id) !== entry) return;
      const at = this.now(), remaining = entry.deadline - at;
      if (remaining <= 0) {
        if (this.take(entries, id, entry)) expired(at);
      } else {
        entry.timer = setTimeout(check, Math.ceil(remaining));
        if (unref) entry.timer.unref();
      }
    };
    check();
  }
  private rememberLateAck(id: string, observe: LateEvidence, deadline: number, at: number): void {
    if (this.lateAcks.size >= 128) {
      for (const [key, entry] of this.lateAcks) {
        if (entry.deadline <= at) this.take(this.lateAcks, key, entry);
      }
    }
    if (this.lateAcks.size >= 128) {
      const oldest = this.lateAcks.keys().next().value!;
      this.take(this.lateAcks, oldest, this.lateAcks.get(oldest)!);
    }
    const entry: LateAck = {observe, deadline, timer:undefined};
    this.lateAcks.set(id, entry);
    this.watch(this.lateAcks, id, entry, () => {}, true);
  }
  private ack(ack: AdapterAck): void {
    if (!this.active) return;
    const at = this.now(), id = ack.refId;
    const entry = this.pending.get(id);
    if (entry && this.take(this.pending, id, entry)) {
      if (ack.result && ((ack.result.outcome==='accepted' && !ack.ok || (ack.result.outcome==='rejected' || ack.result.outcome==='suppressed') && ack.ok) || !this.businessHealthV1 || !entry.businessContext || !sameScope(ack.result.scope,entry.businessContext.scope) || ack.result.operationId!==entry.businessContext.operationId)) {
        entry.reject(new Error('uncorrelated business result; outcome unknown')); return;
      }
      if (at < entry.deadline) {
        const result=ack.result;
        if (result?.errorClass==='auth_required' && sameScope(this.healthScope,result.scope)) { this.authLatched=true;this.recovery=null; }
        if (result && entry.lane && this.deps.onBusinessResult) {
          const current=()=>this.active && this.admitsLogin() && sameScope(this.healthScope,result.scope);
          void this.deps.onBusinessResult(this.platform,result,entry.lane,this.generation,current).then(()=>entry.resolve(ack),()=>entry.reject(new Error('health persistence unconfirmed; outcome unknown')));
        } else entry.resolve(ack);
      }
      else {
        // The first ACK itself can observe expiry before the timer runs.
        entry.reject(new Error('timeout; outcome unknown'));
        if (ack.ok && entry.observeLate && at < entry.deadline + LATE_ACK_WINDOW_MS) void entry.observeLate(ack);
      }
      return;
    }
    const late = this.lateAcks.get(id);
    if (late && this.take(this.lateAcks, id, late) && ack.ok && at < late.deadline) void late.observe(ack);
  }
  private writeAck(ack: AdapterAck): void {
    this.socket.write(encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type:'ack',id:'ipc_'+ulid(),ts:Date.now(),payload:ack})}));
  }
  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.step = null;
    for (const [id, entry] of this.pending) {
      if (this.take(this.pending, id, entry)) entry.reject(new Error('disconnected; outcome unknown'));
    }
    for (const [id, entry] of this.lateAcks) this.take(this.lateAcks, id, entry);
    try { this.socket.destroy(); } finally { this.closed(); }
  }
}
