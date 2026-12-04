import { AdapterIpcListener, type AdapterTransportSocket, type AdapterTransportHandlers } from '../adapters/ipc-listener.js';
import { AdapterManager, AdapterAdmissionRejected, UnsupportedAdapterEvent, type AdapterTextAttachment, type AdapterQqTextAttachment, type TelegramNotificationKind } from './adapter-manager.js';
import { sameBusinessScope, type BusinessHealthStore } from './business-health.js';
import type { BusinessHealthObservation } from '@voipgw/protocol';
import type { AlertEvent } from '../alerts/episodes.js';
import type { MediaFrame } from '@voipgw/protocol';
import type { ChannelAccountOptions, ChannelObservationOptions, ChannelWriteFence } from './repo.js';

type Platform = 'qq' | 'telegram';
export type AdapterCallState = { callId: string; state: 'dialing' | 'ringing' | 'connected' | 'ended' | 'failed'; cause: string | null };
type State = { state: string; selfId: string | null; alias: string | null };
type Current = () => boolean;
export interface AdapterRuntimeRepository {
  list(): Promise<unknown[]>;
  adapterOffline(platform: Platform, options?: ChannelObservationOptions): Promise<AlertEvent | null | void>;
  adapterState(platform: Platform, state: State, options?: ChannelAccountOptions): Promise<AlertEvent | null | void>;
  adapterCapabilities(platform: Platform, capabilities: unknown, options?: ChannelWriteFence): Promise<void>;
}
type Listener = { start(): Promise<void>; close(): Promise<void> };
export interface AdapterRuntimeOptions {
  repository: AdapterRuntimeRepository;
  // Check isCurrent again at the final send, after any asynchronous subscriber authorization.
  publish(type: string, data: unknown, isCurrent: Current): Promise<void>;
  adapters: Record<Platform, { enabled: boolean; socket: string }>;
  stopping?: AbortSignal;
  ownsDatabase?: Current;
  businessHealth?: BusinessHealthStore;
  telegramText?: {
    accountId: string;
    accept(accountId: string, input: unknown, admit: () => void): Promise<boolean>;
    acceptSms?(accountId: string, input: unknown, admit: () => void): Promise<boolean>;
  };
  /** Voice (I5/I7): adapter call states and audio frames go to the call bridge. */
  voice?: {
    onCallState(platform: Platform, state: AdapterCallState): void;
    onAudio(platform: Platform, channel: number, frame: MediaFrame): void;
    /** A verified private text message; true when it was an accepted call request. */
    onCommand?(platform: Platform, payload: unknown): boolean;
  };
  /** QQ private text (simple path): pairing, SMS commands, call requests. */
  qqText?: { accept(payload: unknown): Promise<boolean> };
  listenerFactory?: (options: { path: string; onConnection(socket: AdapterTransportSocket): AdapterTransportHandlers }) => Listener;
}

type NoticeKind = 'channel' | 'alert' | 'step';
type Notice = { isCurrent: Current; send(current: Current): Promise<void> };
type NoticeLane = { latest: Map<NoticeKind, Notice>; running?: Promise<void> };
const staleReport = new Error('Adapter report is no longer current');

/** Manages process-local generations; run exactly one runtime per database. */
export class AdapterRuntime {
  readonly manager: AdapterManager;
  private readonly generations = new Map<Platform, number>();
  private readonly attached = new Set<Platform>();
  private readonly queues = new Map<Platform, Promise<void>>();
  private readonly initialization = new Map<Platform, Promise<void>>();
  private readonly startupLogin = new Map<Platform, boolean | null>();
  private readonly notifications = new Map<Platform, NoticeLane>();
  private readonly shutdownQueueErrors = new Set<unknown>();
  private readonly listeners: Listener[] = [];
  private stopped = false;
  private closing = false;
  private starting: Promise<void> | undefined;
  private closePromise: Promise<void> | undefined;
  private readonly freeze = () => {
    this.manager.stopAdmission();
    for (const lane of this.notifications.values()) lane.latest.clear();
  };

  constructor(private readonly options: AdapterRuntimeOptions) {
    this.manager = new AdapterManager({
      telegramTextAccountId: options.telegramText?.accountId,
      admitBusiness: (platform,scope,accountId) => {
        if (this.isStopping() || !this.hasOwnership()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
        options.businessHealth?.admit(platform,scope,accountId);
      },
      assertBusinessCurrent: (platform,scope,accountId) => {
        if (this.isStopping() || !this.hasOwnership()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
        options.businessHealth?.assertCurrent(platform,scope,accountId);
      },
      onBusinessFailure:(platform,observation,generation)=>options.businessHealth?.noteFailure(platform,observation,{generation,isCurrent:()=>this.reportCurrent(platform,generation)}),
      onBusinessResult: async (platform,result,lane,generation,isCurrent) => {
        if (!this.reportCurrent(platform,generation) || !isCurrent()) return;
        await options.businessHealth?.result(platform,result,lane,{generation,isCurrent:()=>this.reportCurrent(platform,generation) && isCurrent()});
        if (isCurrent()) this.notifyChannel(platform,generation);
      },
      onRecoveryDispatch: async (platform,context,generation,isCurrent) => {
        if (!this.reportCurrent(platform,generation) || !isCurrent()) throw staleReport;
        await options.businessHealth?.beginRecovery(platform,context,{generation,isCurrent:()=>this.reportCurrent(platform,generation) && isCurrent()});
      },
      onAttach: (platform, generation) => {
        if (this.isStopping() || !this.hasOwnership()) throw new Error('runtime unavailable');
        this.generations.set(platform, generation);
        options.businessHealth?.attach(platform,generation);
        this.attached.add(platform);
        this.notifications.get(platform)?.latest.clear();
        this.startupLogin.set(platform, null);
        const isCurrent = () => this.reportCurrent(platform, generation);
        const initialization = this.enqueue(platform, async () => {
          if (!isCurrent()) return;
          // Reset alone is not an observed outage. A report or disconnect can settle it later.
          await options.repository.adapterOffline(platform, { observeOutage: false, isCurrent });
          if (isCurrent()) this.notifyChannel(platform, generation);
        });
        this.initialization.set(platform, initialization);
      },
      onEvent: (platform, message, generation) => this.enqueue(platform, async () => {
        const isCurrent = () => this.reportCurrent(platform, generation);
        const requireCurrent = () => { if (!isCurrent()) throw staleReport; };
        requireCurrent();
        switch (message.type) {
          case 'adapter.hello':
            await this.initialization.get(platform);
            requireCurrent();
            this.initialization.delete(platform);
            return;
          case 'capabilities': {
            const login = (message.payload as { login: boolean }).login === true;
            if (this.startupLogin.has(platform)) { this.startupLogin.set(platform, login); return; }
            await options.repository.adapterCapabilities(platform, { login }, { isCurrent });
            requireCurrent();
            this.notifyChannel(platform, generation);
            return;
          }
          case 'account.state': {
            const initialLoginSupport = this.startupLogin.get(platform);
            if (initialLoginSupport === null) throw new Error('Missing startup capabilities');
            const state=message.payload as State & {businessHealth?:BusinessHealthObservation};
            if (options.businessHealth) {
              const accepted=await options.businessHealth.observe(platform,state,{generation,isCurrent});
              if (!accepted) throw staleReport;
              requireCurrent();
            }
            const event = await options.repository.adapterState(platform, state, {
              isCurrent, ...(initialLoginSupport === undefined ? {} : { initialLoginSupport }),
              ...(options.businessHealth ? {authenticationBlocked:options.businessHealth.current(platform)?.authLatched===true} : {}),
            });
            requireCurrent();
            this.startupLogin.delete(platform);
            this.notifyAlert(event, platform, generation);
            this.notifyChannel(platform, generation);
            return;
          }
          case 'message.received': {
            if (platform === 'qq') {
              if (options.qqText && await options.qqText.accept(message.payload)) return;
              throw new UnsupportedAdapterEvent();
            }
            const text = options.telegramText;
            const connection = platform === 'telegram' ? this.manager.captureTelegramText(generation) : null;
            if (!text || !connection) throw new UnsupportedAdapterEvent();
            const guard = (attachment:AdapterTextAttachment)=>()=>{
              requireCurrent();
              if (!attachment.isCurrent()) throw staleReport;
            };
            if(await text.accept(connection.accountId,message.payload,guard(connection))){
              if(isCurrent())this.notifyChannel(platform,generation);
              return;
            }
            const sms=text.acceptSms ? this.manager.captureTelegramText(generation,true) : null;
            if(sms && text.acceptSms && await text.acceptSms(sms.accountId,message.payload,guard(sms))) return;
            if(options.voice?.onCommand && sms && options.voice.onCommand(platform, message.payload)) return;
            throw new UnsupportedAdapterEvent();
          }
          case 'login.step':
            // The manager accepts the live challenge before it is readable or published.
            return;
          case 'call.state':
            if (!options.voice) throw new UnsupportedAdapterEvent();
            options.voice.onCallState(platform, message.payload as AdapterCallState);
            return;
          default: throw new UnsupportedAdapterEvent();
        }
      }),
      onAudio: (platform, channel, frame) => { options.voice?.onAudio(platform, channel, frame); },
      onLoginStep: (platform, step, generation, stepIsCurrent) => {
        this.notify(platform, generation, 'step', current => options.publish('channel.login.step', { platform, ...step }, current), stepIsCurrent);
      },
      onDisconnect: (platform, generation) => {
        if (!this.current(platform, generation)) return Promise.resolve();
        // Fence report writes immediately, while retaining this generation's right
        // to reconcile its own disconnect unless a newer attachment supersedes it.
        this.attached.delete(platform);
        this.initialization.delete(platform);
        this.startupLogin.delete(platform);
        this.notifications.get(platform)?.latest.clear();
        return this.enqueue(platform, async () => {
          const isCurrent = () => this.current(platform, generation);
          if (!isCurrent()) return;
          const event = await options.repository.adapterOffline(platform, { observeOutage: !this.isStopping(), isCurrent });
          this.notifyAlert(event, platform, generation);
          this.notifyChannel(platform, generation);
        });
      },
    });
    const factory = options.listenerFactory ?? (opts => new AdapterIpcListener(opts));
    for (const platform of ['qq', 'telegram'] as const) {
      const config = options.adapters[platform];
      if (config.enabled) this.listeners.push(factory({ path: config.socket, onConnection: socket => this.manager.attach(platform, socket) }));
    }
    options.stopping?.addEventListener('abort', this.freeze, { once: true });
    if (options.stopping?.aborted) this.freeze();
  }

  /** Voice transport for the call bridge (I5/I7). */
  voice(platform: Platform) {
    const manager = this.manager;
    return {
      ready: () => !this.isStopping() && this.hasOwnership() && manager.voiceReady(platform),
      call: (type: 'call.dial' | 'call.hangup', payload: unknown) => {
        if (this.isStopping() || !this.hasOwnership()) return Promise.reject(new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE'));
        return manager.call(platform,type,payload);
      },
      sendAudio: (channel: number, frame: MediaFrame) => manager.sendAudio(platform, channel, frame),
    };
  }

  sendText(platform: Platform, userId: string, text: string) {
    if (this.isStopping() || !this.hasOwnership()) return Promise.reject(new Error('runtime unavailable'));
    if (platform==='qq') {
      const attachment=this.captureQqText();
      return attachment ? attachment.send(userId,text,()=>{}) : Promise.reject(new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE'));
    }
    return this.manager.sendText(platform, userId, text);
  }

  observeAdapter(platform: Platform) {
    if (this.isStopping() || !this.hasOwnership()) return undefined;
    return { reachability: this.manager.status(platform), account: this.manager.accountReadback(platform) };
  }

  businessHealthCurrent(platform:Platform) { return this.options.businessHealth?.current(platform) ?? null; }
  qqForwardIntentScope() {
    const intent=this.manager.qqForwardIntentScope();
    if (!intent) return null;
    const health=this.businessHealthCurrent('qq');
    const blockedReason: 'reauth_required'|'not_ready'|undefined = health?.authLatched ? 'reauth_required' :
      health?.fenced || this.isStopping() || !this.hasOwnership() ? 'not_ready' : intent.blockedReason as 'reauth_required'|'not_ready'|undefined;
    return Object.freeze({accountId:intent.accountId,authEpoch:intent.authEpoch,scope:intent.scope,...(blockedReason?{blockedReason}:{})});
  }
  captureQqText():AdapterQqTextAttachment|null {
    if (this.isStopping() || !this.hasOwnership()) return null;
    const generation=this.generations.get('qq');
    const attachment=generation!==undefined && this.reportCurrent('qq',generation) ? this.manager.captureQqText(generation) : null;
    if (!attachment) return null;
    const isCurrent=()=>attachment.isCurrent() && this.reportCurrent('qq',generation!) &&
      (!this.options.businessHealth || attachment.scope===null || sameBusinessScope(attachment.scope,this.businessHealthCurrent('qq')?.scope));
    const isIdentityCurrent=()=>(attachment.isIdentityCurrent?.() ?? attachment.isCurrent()) && this.reportCurrent('qq',generation!);
    const awaitStableCurrent=async(timeoutMs=1000)=>isIdentityCurrent() &&
      (attachment.awaitStableCurrent ? await attachment.awaitStableCurrent(timeoutMs) : attachment.isCurrent()) && isCurrent();
    return Object.freeze({...attachment,isCurrent,isIdentityCurrent,awaitStableCurrent,send:async(user:string,text:string,admit:()=>void|Promise<void>,revalidate?:()=>Promise<void>)=>{
      if (!isIdentityCurrent()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');
      return attachment.send(user,text,async()=>{ await admit(); if (!isIdentityCurrent()) throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE'); },revalidate);
    }});
  }
  captureTelegramText(requireSms=false,notificationKind?:TelegramNotificationKind): AdapterTextAttachment | null {
    if (this.isStopping() || !this.hasOwnership()) return null;
    const generation=this.generations.get('telegram');
    return generation !== undefined && this.reportCurrent('telegram',generation)
      ? this.manager.captureTelegramText(generation,requireSms,notificationKind) : null;
  }
  private isStopping(): boolean { return this.closing || this.stopped || this.options.stopping?.aborted === true; }
  private hasOwnership(): boolean { return this.options.ownsDatabase?.() ?? true; }
  private current(platform: Platform, generation: number): boolean {
    return !this.stopped && this.hasOwnership() && this.generations.get(platform) === generation;
  }
  private reportCurrent(platform: Platform, generation: number): boolean {
    return !this.isStopping() && this.attached.has(platform) && this.current(platform, generation);
  }
  private enqueue(platform: Platform, work: () => Promise<void>): Promise<void> {
    const next = (this.queues.get(platform) ?? Promise.resolve()).catch(() => {}).then(work);
    void next.catch(error => { if (this.closing && error !== staleReport) this.shutdownQueueErrors.add(error); });
    this.queues.set(platform, next);
    return next;
  }

  // At most one publication in flight per platform, and one latest slot per kind.
  // Replaced notifications are only hints; durable status and alerts are read back separately.
  private notify(platform: Platform, generation: number, kind: NoticeKind, send: Notice['send'], evidence: Current = () => true): void {
    if (this.isStopping() || !this.current(platform, generation)) return;
    const lane: NoticeLane = this.notifications.get(platform) ?? { latest: new Map() };
    this.notifications.set(platform, lane);
    const notice: Notice = {
      isCurrent: () => !this.isStopping() && this.current(platform, generation) && lane.latest.get(kind) === notice && evidence(),
      send,
    };
    lane.latest.delete(kind);
    lane.latest.set(kind, notice);
    if (!lane.running) lane.running = Promise.resolve().then(() => this.publishPending(lane));
  }
  private async publishPending(lane: NoticeLane): Promise<void> {
    try {
      while (!this.isStopping()) {
        const next = lane.latest.entries().next().value;
        if (!next) break;
        const [kind, notice] = next;
        try { if (notice.isCurrent()) await notice.send(notice.isCurrent); }
        catch { /* Readback or publication failure does not change a committed report's ACK. */ }
        if (lane.latest.get(kind) === notice) lane.latest.delete(kind);
      }
    } finally { lane.running = undefined; }
  }
  private notifyAlert(event: AlertEvent | null | void, platform: Platform, generation: number): void {
    if (event) this.notify(platform, generation, 'alert', current => this.options.publish(event.type, event.data, current));
  }
  private notifyChannel(platform: Platform, generation: number): void {
    this.notify(platform, generation, 'channel', async current => {
      const channel = (await this.options.repository.list()).find(row => (row as { platform?: string }).platform === platform);
      if (channel && current()) await this.options.publish('channel.updated', channel, current);
    });
  }

  start(): Promise<void> {
    if (this.isStopping() || !this.hasOwnership() || this.starting) return Promise.reject(new Error('runtime unavailable'));
    this.starting = Promise.resolve().then(() => this.startListeners());
    return this.starting;
  }
  private async startListeners(): Promise<void> {
    if (this.isStopping() || !this.hasOwnership()) return;
    await this.options.businessHealth?.init();
    if (this.isStopping() || !this.hasOwnership()) throw staleReport;
    // Reconcile stale persisted status even when an adapter is disabled.
    const reconciliation = await Promise.allSettled((['qq', 'telegram'] as const).map(platform => Promise.resolve().then(() =>
      this.options.repository.adapterOffline(platform, {
        observeOutage: this.options.adapters[platform].enabled ? 'persisted-login' : false,
        isCurrent: () => !this.isStopping() && this.hasOwnership(),
      }))));
    const reconciliationErrors = reconciliation.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason);
    if (reconciliationErrors.length) throw new AggregateError(reconciliationErrors, 'adapter startup reconciliation failed');
    const started: Listener[] = [];
    try {
      for (const listener of this.listeners) {
        if (this.isStopping() || !this.hasOwnership()) break;
        started.push(listener);
        await listener.start();
      }
    } catch (error) {
      const errors: unknown[] = [error];
      for (const listener of started.reverse()) { try { await listener.close(); } catch (cleanupError) { errors.push(cleanupError); } }
      if (errors.length > 1) throw new AggregateError(errors, 'adapter startup failed; listener cleanup outcome unknown');
      throw error;
    }
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.options.stopping?.removeEventListener('abort', this.freeze);
    this.freeze();
    this.closePromise = Promise.resolve().then(() => this.closeListeners());
    return this.closePromise;
  }
  private async closeListeners(): Promise<void> {
    const errors: unknown[] = [];
    if (this.starting) { try { await this.starting; } catch (error) { errors.push(error); } }
    for (const listener of this.listeners) { try { await listener.close(); } catch (error) { errors.push(error); } }
    try { this.manager.close(); } catch (error) { errors.push(error); }
    await this.manager.drainEvidence();
    const results = await Promise.allSettled([...this.queues.values()]);
    for (const result of results) if (result.status === 'rejected' && result.reason !== staleReport) this.shutdownQueueErrors.add(result.reason);
    await this.options.businessHealth?.drain();
    await Promise.all([...this.notifications.values()].map(lane => lane.running));
    errors.push(...this.shutdownQueueErrors);
    this.stopped = true;
    if (errors.length) throw new AggregateError(errors, 'adapter runtime shutdown failed; cleanup outcome unknown');
  }
}
