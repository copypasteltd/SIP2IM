// Public NapCat/OneBot APIs only. Fixed current evidence, no message/error history (D08).
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { NapCatWebUIClient } from './napcat-webui.mjs';
import { NapCatLoginController } from './napcat-login.mjs';
import { SEND_DEADLINE_MS, PROBE_DEADLINE_MS, startJsonRequest, normalizeOneBotResponse, localResult, unknownResult } from './business-result.mjs';

const state = (name, selfId = null, detail = null) => ({ state:name, selfId, alias:null, detail });
const identity = value => {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && /^[1-9][0-9]{4,12}$/.test(id) ? id : null;
};
const sameScope = (a,b) => !!a && !!b && ['instanceId','connectionId','accountId','authEpoch'].every(key => a[key] === b[key]);
const POSITIVE_TTL_MS = 30_000;

export class NapCatBackend {
  constructor({ webuiUrl, webuiToken, onebotUrl, onebotToken, listenPort, fetchImpl = fetch, now = () => performance.now(), wallNow = Date.now, loginEncodeQr, loginClientFactory = options => new NapCatWebUIClient(options), expectedAccountId = null, onIdentityObserved = () => {} }) {
    this.webuiUrl=webuiUrl; this.webuiToken=webuiToken; this.onebotUrl=onebotUrl.replace(/\/$/,'');
    this.onebotToken=onebotToken; this.listenPort=listenPort; this.fetch=fetchImpl; this.now=now; this.wallNow=wallNow; this.loginEncodeQr=loginEncodeQr; this.loginClientFactory=loginClientFactory;
    this.capture=()=>null; this.publish=()=>{}; this.selfId=null; this.accountId=identity(expectedAccountId); this.authEpoch=randomUUID(); this.onIdentityObserved=onIdentityObserved;
    this.authentication='unknown'; this.authBlock=null; this.authRevision=0; this.sequence=0; this.latestObservation=null;
    this.probeFlight=null; this.probeRequest=null; this.probeCache=null; this.activeRequests=new Set(); this.login=null; this.recovery=null; this.pollTimer=null; this.voiceOperation=null; this.workerGeneration=0; this.loginPrepareFlight=null; this.loginRequest=null;
  }
  #connection(value) { return value?.connection ?? value; }
  #live(value) { return value?.isCurrent?.() === true; }
  #operation(connection, operationId = randomUUID()) {
    return {connection,operationId,instanceId:connection?.instanceId,connectionId:connection?.connectionId,
      businessHealthV1:connection?.businessHealthV1 === true,isCurrent:()=>this.#live(connection)};
  }
  #scope(operation) {
    return this.accountId && operation?.instanceId && operation?.connectionId ?
      {instanceId:operation.instanceId,connectionId:operation.connectionId,accountId:this.accountId,authEpoch:this.authEpoch} : null;
  }
  #context(operation, scope = this.#scope(operation)) { return scope ? {version:1,scope:{...scope},operationId:operation.operationId} : null; }
  #blocked() { return this.authBlock?.accountId === this.accountId; }
  #pendingRecovery(operation) {
    const recovery=this.recovery;
    return recovery && !recovery.complete && recovery.isCurrent?.() && this.#connection(recovery.operation)===this.#connection(operation) ? recovery : null;
  }
  #recoveryPayload(recovery, observation) {
    const payload=state(recovery.failed?'error':'login_pending',recovery.original?.accountId ?? this.accountId,recovery.hint ?? null);
    if(recovery.operation.businessHealthV1 && observation && sameScope(observation.scope,this.#scope(recovery.operation))) payload.businessHealth=observation;
    return payload;
  }
  #reportRecovery(recovery, {offline=false,hint=null} = {}) {
    if(!recovery.isCurrent())return;
    recovery.hint=hint;
    const operation={...recovery.operation,operationId:recovery.operationId};
    const observation=this.#observe(operation,'reauthentication','AUTHENTICATION_PENDING',offline?{publicFreshQr:false}:{});
    this.#emit(operation,'account.state',this.#recoveryPayload(recovery,observation));
    if(hint && !recovery.failed)this.#emit(operation,'login.step',{step:'qr',qrPngBase64:null,hint});
  }
  #observe(operation, source, reason, extra = {}) {
    if (!this.#live(operation)) return null;
    const context=this.#context(operation); if (!context) return null;
    const observation={...context,sequence:++this.sequence,observedAt:this.wallNow(),source,
      authentication:this.#blocked()?'reauth_required':this.authentication,reason,...extra};
    this.latestObservation=observation; return observation;
  }
  #accountPayload(operation, detail = null, observation = this.latestObservation) {
    const recovery=this.#pendingRecovery(operation);
    if(recovery) {
      const pending={...operation,operationId:recovery.operationId};
      return this.#recoveryPayload(recovery,this.#observe(pending,'reauthentication','AUTHENTICATION_PENDING'));
    }
    const blocked=this.#blocked();
    if (sameScope(this.latestObservation?.scope,this.#scope(operation)) && (!observation || this.latestObservation.sequence >= observation.sequence)) observation=this.latestObservation;
    const payload=blocked ? state('error',this.accountId,'QQ_AUTH_REQUIRED') : this.selfId ? state('logged_in',this.selfId) : state(detail === 'QQ_KERNEL_OFFLINE' ? 'logged_out' : 'error',null,detail ?? 'STATUS_UNVERIFIED');
    if (operation?.businessHealthV1 && observation && sameScope(observation.scope,this.#scope(operation))) payload.businessHealth=observation;
    return payload;
  }
  #emit(operation, type, payload) { if (this.#live(operation)) this.publish(type,payload,this.#connection(operation)); }
  #report(operation, observation = this.latestObservation, detail = null) { this.#emit(operation,'account.state',this.#accountPayload(operation,detail,observation)); }
  async #json(url, init, timeoutMs, lane = null) {
    // A broken transport ignoring abort occupies its slot until actual completion; never stack retries.
    if (lane === 'probe' && this.probeRequest) return {errorClass:'transport',reason:'STATUS_UNVERIFIED'};
    if (lane === 'login' && this.loginRequest) return {errorClass:'transport',reason:'ADAPTER_UNAVAILABLE'};
    if (this.activeRequests.size >= 8) return {errorClass:'transport',reason:'ADAPTER_UNAVAILABLE'};
    if(init.signal?.aborted)return {errorClass:'transport',reason:'ADAPTER_UNAVAILABLE'};
    const request=startJsonRequest({fetchImpl:this.fetch,url,init,timeoutMs,now:this.now});
    const abort=()=>request.abort();init.signal?.addEventListener('abort',abort,{once:true});
    this.activeRequests.add(request); if (lane === 'probe') this.probeRequest=request; if (lane === 'login') this.loginRequest=request;
    void request.settled.finally(()=>{init.signal?.removeEventListener('abort',abort);this.activeRequests.delete(request);if(this.probeRequest===request)this.probeRequest=null;if(this.loginRequest===request)this.loginRequest=null;});
    return await request.result;
  }
  async #onebot(action, params, timeoutMs = SEND_DEADLINE_MS) {
    return await this.#json(this.onebotUrl+'/'+action,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',
      ...(this.onebotToken ? {Authorization:'Bearer '+this.onebotToken} : {})},body:JSON.stringify(params)},timeoutMs,action==='get_status'||action==='get_login_info'?'probe':null);
  }
  async #credential(operation) {
    if (!this.#live(operation)) throw Error('SCOPE_CHANGED');
    const hash=createHash('sha256').update(this.webuiToken+'.napcat').digest('hex');
    const res=await this.#json(this.webuiUrl.replace(/\/$/,'')+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hash}),redirect:'error'},PROBE_DEADLINE_MS,'login');
    if (!this.#live(operation)) throw Error('SCOPE_CHANGED');
    if (res.errorClass || res.httpStatus < 200 || res.httpStatus >= 300 || res.body?.code !== 0 || typeof res.body.data?.Credential !== 'string' || !res.body.data.Credential || /[\r\n]/.test(res.body.data.Credential)) throw Error('API_CREDENTIALS');
    return res.body.data.Credential;
  }
  #webuiFetch(operation) {
    return async (url,init) => {
      if (!this.#live(operation)) throw Error('SCOPE_CHANGED');
      // Only public refresh may wait for the upstream's bounded QR generation.
      const timeout = new URL(url).pathname === '/api/QQLogin/RefreshQRcode' ? 12_000 : PROBE_DEADLINE_MS;
      const res=await this.#json(url,init,timeout,'login');
      if (!this.#live(operation) || res.errorClass) throw Error('ADAPTER_UNAVAILABLE');
      return {ok:res.httpStatus>=200 && res.httpStatus<300,json:async()=>res.body};
    };
  }
  #readData(response) {
    return !response.errorClass && response.httpStatus >= 200 && response.httpStatus < 300 &&
      response.body?.status === 'ok' && response.body.retcode === 0 && response.body.data && typeof response.body.data === 'object' && !Array.isArray(response.body.data) ? response.body.data : null;
  }
  /** online must be exactly true plus a valid self identity, with one shared three-second deadline. */
  async #probe(operation, force = false) {
    if (!this.#live(operation)) return {id:null,detail:'SCOPE_CHANGED'};
    const connection=this.#connection(operation), generation=this.workerGeneration;
    const current=()=>this.#live(operation) && this.workerGeneration===generation;
    if (!force && this.probeCache?.connection === connection && this.probeCache.id && this.now()-this.probeCache.at < POSITIVE_TTL_MS) return this.probeCache;
    if (this.probeRequest && !this.probeFlight) return {id:null,detail:'STATUS_UNVERIFIED'};
    if (this.probeFlight) return this.probeFlight.connection === connection && this.probeFlight.generation === generation ? await this.probeFlight.promise : {id:null,detail:'STATUS_UNVERIFIED'};
    const flight={connection,generation,promise:null};
    flight.promise=(async()=>{
      const deadline=this.now()+PROBE_DEADLINE_MS;
      const status=this.#readData(await this.#onebot('get_status',{},PROBE_DEADLINE_MS));
      if (!current() || this.now()>=deadline) return {id:null,detail:'STATUS_UNVERIFIED'};
      if (status?.online !== true) {
        this.selfId=null; this.probeCache=null;
        return {id:null,detail:status?.online===false?'QQ_KERNEL_OFFLINE':'STATUS_UNVERIFIED'};
      }
      const info=this.#readData(await this.#onebot('get_login_info',{},Math.max(1,deadline-this.now()))), id=identity(info?.user_id);
      if (!current() || this.now()>=deadline) return {id:null,detail:'STATUS_UNVERIFIED'};
      if (!id) { this.selfId=null; this.probeCache=null; return {id:null,detail:'STATUS_UNVERIFIED'}; }
      const recovery=this.#pendingRecovery(operation);
      if (recovery?.original && id !== recovery.original.accountId) return {id:null,detail:'ACCOUNT_CHANGED'};
      try { this.onIdentityObserved(id); } catch { this.selfId=null;this.probeCache=null;return {id:null,detail:'STATUS_UNVERIFIED'}; }
      if (id !== this.accountId) { this.accountId=id; this.authEpoch=randomUUID(); this.authentication='unknown'; this.latestObservation=null; }
      this.selfId=id;
      const observation=this.#observe(operation,'status_probe',this.#blocked()?'QQ_AUTH_REQUIRED':'STATUS_UNVERIFIED');
      this.probeCache={connection,id,at:this.now(),observation,detail:null};
      return this.probeCache;
    })();
    this.probeFlight=flight;
    try { return await flight.promise; } finally { if(this.probeFlight===flight)this.probeFlight=null; }
  }
  capabilities() {
    const voice=this.voice != null || typeof this.voiceFactory==='function';
    return {login:true,sendMessage:true,receiveMessage:true,dial:voice,receiveAudio:voice,sendAudio:voice,maxConcurrentCalls:voice?1:0,businessHealthV1:1};
  }
  async accountState(connection = this.capture(), {force = false, source = 'status_probe'} = {}) {
    const operation=this.#operation(connection),generation=this.workerGeneration;
    // Recovery controls public state: a watcher cannot reintroduce an old worker's online/failure report.
    if(this.#pendingRecovery(operation))return this.#accountPayload(operation);
    const result=await this.#probe(operation,force);
    if(generation!==this.workerGeneration)return this.#accountPayload(operation);
    if (this.#live(operation) && !result.id) this.selfId=null;
    if (!this.#live(operation)) return state('error',null,'SCOPE_CHANGED');
    let observation=result.observation;
    if (!observation && this.accountId) observation=this.#observe(operation,source,this.#blocked()?'QQ_AUTH_REQUIRED':'STATUS_UNVERIFIED');
    return this.#accountPayload(operation,this.offlineReason ?? result.detail,observation);
  }
  #gate(operation, scope) {
    if (!this.#live(operation) || !sameScope(scope,this.#scope(operation))) return localResult('SCOPE_CHANGED');
    if (this.#blocked()) return localResult('QQ_AUTH_REQUIRED','auth_required');
    if (!this.selfId || this.selfId!==scope.accountId || this.probeCache?.connection!==this.#connection(operation) || this.now()-this.probeCache.at>=POSITIVE_TTL_MS) return localResult('STATUS_UNVERIFIED');
    return null;
  }
  #answer(operation, scope, result, error = null) {
    const ok=result.outcome==='accepted';
    const legacy=ok?null:error ?? (result.dispatch==='maybe'?'TIMEOUT_UNKNOWN':result.reason==='UNSUPPORTED'?'CAPABILITY_UNSUPPORTED':'CHANNEL_UNAVAILABLE');
    const context=operation.businessHealthV1?this.#context(operation,scope):null;
    return context?[ok,legacy,{...context,...result}]:[ok,legacy];
  }
  #applyResult(operation, scope, result) {
    if (!this.#live(operation) || !sameScope(scope,this.#scope(operation))) return;
    if (result.errorClass==='auth_required') {
      this.authRevision++; this.authBlock={accountId:scope.accountId,authEpoch:scope.authEpoch}; this.authentication='reauth_required';
      this.#report(operation,this.#observe(operation,'kernel_response','QQ_AUTH_REQUIRED',{...(result.kernelResult!==undefined?{kernelResult:result.kernelResult}:{})}));
    } else if (this.#live(operation) && result.outcome==='accepted' && !this.#blocked()) {
      this.authentication='recently_accepted'; this.#report(operation,this.#observe(operation,'upstream_acceptance','UPSTREAM_ACCEPTED'));
    }
  }
  startLogin(payload, operation) {
    if(!this.#live(operation))return false;
    const expected=payload.businessContext;
    if (operation.businessHealthV1 && this.accountId && (!expected || !sameScope(expected.scope,this.#scope(operation)))) return false;
    const original=this.#scope(operation);
    this.login?.cancel();clearInterval(this.pollTimer);
    const recovery={operation,original,operationId:expected?.operationId ?? operation.operationId,authRevision:this.authRevision,loggedOut:false,complete:false,failed:false,hint:null,isCurrent:null};
    this.recovery=recovery;this.workerGeneration++;this.selfId=null;this.probeCache=null;
    const live=()=>this.recovery===recovery && this.#live(operation) && this.authRevision===recovery.authRevision &&
      (!original || this.accountId===original.accountId) && (!original || this.authEpoch===original.authEpoch || recovery.complete);
    recovery.isCurrent=live;
    const recovering={...operation,operationId:recovery.operationId,isCurrent:live};
    let webui;
    const client={
      prepareQRCodeRecovery:options=>{
        // One credential/preparation flight per backend, including an ignored abort's occupied request.
        if(this.loginPrepareFlight || this.loginRequest)throw Error('QQ_RECOVERY_FAILED');
        const flight={};this.loginPrepareFlight=flight;
        const current=()=>live() && options.isCurrent();
        return (async()=>{
          try {
            if(!current())throw Error('SCOPE_CHANGED');
            const credential=await this.#credential({...recovering,isCurrent:current});
            if(!current())throw Error('SCOPE_CHANGED');
            webui=this.loginClientFactory({baseUrl:this.webuiUrl,credential,fetch:this.#webuiFetch({...recovering,isCurrent:current}),now:this.now});
            return await webui.prepareQRCodeRecovery({...options,isCurrent:current});
          } finally {if(this.loginPrepareFlight===flight)this.loginPrepareFlight=null;}
        })();
      },
      getLoginStatus:()=>{if(!live() || !webui)throw Error('SCOPE_CHANGED');return webui.getLoginStatus();},
    };
    this.login=new NapCatLoginController({client,...(this.loginEncodeQr?{encodeQr:this.loginEncodeQr}:{}),requireFreshAuthentication:true,expectedAccountId:original?.accountId ?? null,
      isCurrent:live,ttlMs:180_000,now:this.now,
      identityProvider:async()=>{const p=await this.#probe(recovering,true);return live()?p.id:null;},
      onLoggedOut:()=>{
        if(!live())return;recovery.loggedOut=true;this.selfId=null;this.probeCache=null;this.offlineReason=null;
        this.#reportRecovery(recovery,{offline:true});
      },
      onAuthenticated:id=>{
        if(!live() || recovery.failed || !recovery.loggedOut || (original && id!==original.accountId))return false;
        recovery.complete=true;this.authEpoch=randomUUID();this.authentication='needs_revalidation';this.authBlock=null;this.selfId=id;this.accountId=id;this.probeCache=null;
        this.#report(recovering,this.#observe(recovering,'reauthentication','AUTHENTICATION_COMPLETED',{publicFreshQr:true}));
        return true;
      },
      publish:(type,p)=>{
        if(!live())return;
        if(type==='account.state') {
          if(p.state!=='logged_in'){
            recovery.failed=p.state!=='login_pending';
            this.#reportRecovery(recovery,{hint:recovery.failed?(p.detail==='QQ_RECOVERY_TIMEOUT'?'QQ_RECOVERY_TIMEOUT':'QQ_RECOVERY_FAILED'):null});
          }
        } else if(type==='login.step'){
          recovery.hint=p.hint;this.#emit(recovering,type,p);
        }
      }});
    if(!this.login.start())return false;
    const login=this.login;
    const pollTimer=setInterval(async()=>{if(!live()){login.cancel();clearInterval(pollTimer);return;}if(await login.poll() || !login.active)clearInterval(pollTimer);},2000);
    this.pollTimer=pollTimer;pollTimer.unref?.();return true;
  }
  async handle(type, payload, operation = this.#operation(this.capture())) {
    if (type==='account.login') {
      try{return await this.startLogin(payload,operation)?[true,null]:[false,'CHANNEL_UNAVAILABLE'];}catch{return[false,'CHANNEL_UNAVAILABLE'];}
    }
    if(type==='account.login.submit')return[false,'BAD_MESSAGE'];
    if(type==='account.logout')return[false,'CAPABILITY_UNSUPPORTED'];
    if(!['message.send','call.dial','call.hangup'].includes(type))return[false,'CAPABILITY_UNSUPPORTED'];
    const commandDeadline=this.now()+SEND_DEADLINE_MS;
    const expected=payload.businessContext;
    const initial=this.#scope(operation);
    if(operation.businessHealthV1 && (!expected || expected.operationId!==operation.operationId || !sameScope(expected.scope,initial)) && type!=='call.hangup') return this.#answer(operation,expected?.scope ?? initial,localResult('SCOPE_CHANGED'));
    if(payload.accountId && payload.accountId!==this.accountId)return this.#answer(operation,initial,localResult('ACCOUNT_CHANGED'));
    if(this.#blocked())return this.#answer(operation,initial,localResult('QQ_AUTH_REQUIRED','auth_required'));
    // Only read-only identity/status checks here. They cannot clear an authentication latch.
    await this.#probe(operation);
    const scope=initial ?? this.#scope(operation), gate=this.#gate(operation,scope);
    if(gate)return this.#answer(operation,scope,gate);
    if(type==='message.send') {
      if(!identity(payload.userId) || typeof payload.text!=='string' || !payload.text || payload.text.length>5000)return this.#answer(operation,scope,localResult('PROTOCOL_ERROR','protocol'),'BAD_MESSAGE');
      if(this.activeRequests.size>=8)return this.#answer(operation,scope,localResult('ADAPTER_UNAVAILABLE','transport'));
      if(this.now()>=commandDeadline)return this.#answer(operation,scope,localResult('DEADLINE_EXCEEDED','transport'));
      const response=await this.#onebot('send_private_msg',{user_id:Number(payload.userId),message:[{type:'text',data:{text:payload.text}}]},commandDeadline-this.now());
      const result=response.errorClass?unknownResult(response.errorClass,response.reason,'http',response.httpStatus?{httpStatus:response.httpStatus}:{}):normalizeOneBotResponse(response.httpStatus,response.body);
      this.#applyResult(operation,scope,result);
      return this.#answer(operation,scope,result);
    }
    if(!this.voice && !this.voiceFactory)return this.#answer(operation,scope,localResult('UNSUPPORTED','unsupported'));
    if(type==='call.dial' && this.voice?.busy?.())return this.#answer(operation,scope,localResult('ADAPTER_UNAVAILABLE'),'CHANNEL_BUSY');
    const captured=type==='call.hangup' && this.voiceOperation ? this.voiceOperation : {operation,scope,deadline:commandDeadline,commandActive:true};
    if (type==='call.hangup') {captured.deadline=commandDeadline;captured.commandActive=true;}
    this.voiceOperation=captured;
    if (type==='call.dial' && this.voiceFactory) this.voice=this.voiceFactory(captured);
    const voice=this.voice;
    try {
      if(type==='call.dial') {
        if(!(await voice.ready()))return this.#answer(operation,scope,localResult('UNSUPPORTED','unsupported'));
        const finalGate=this.#gate(operation,scope);if(finalGate)return this.#answer(operation,scope,finalGate);
      }
      const receipt=type==='call.dial'?await voice.dial(payload.callId,payload.userId,payload.audioChannel):await voice.hangup(payload.callId);
      // The bridge IPC ACK lacks OneBot upstream-acceptance evidence: never promote text or authentication.
      const result=unknownResult('unknown','UNKNOWN_RESULT','onebot'),context=operation.businessHealthV1?this.#context(operation,scope):null;
      return context?[receipt[0],receipt[1],{...context,...result}]:receipt;
    }catch{return this.#answer(operation,scope,unknownResult('transport','TRANSPORT_ERROR','http'));}
    finally{captured.commandActive=false;}
  }
  /** Every bridge HTTP handoff is rechecked, including its asynchronous poll/hangup path. */
  voiceFetch(fixed) {
    return async(url,init)=>{
      const captured=fixed ?? this.voiceOperation;
      if(!captured || this.voiceOperation!==captured || this.#gate(captured.operation,captured.scope))throw Error('CHANNEL_UNAVAILABLE');
      const limited=captured.commandActive===true,remaining=captured.deadline-this.now();
      if(limited && remaining<=0)throw Error('CHANNEL_UNAVAILABLE');
      const res=await this.#json(url,init,limited?remaining:SEND_DEADLINE_MS);
      if(this.voiceOperation!==captured || !sameScope(captured.scope,this.#scope(captured.operation)) || !this.#live(captured.operation) || res.errorClass)throw Error('TIMEOUT_UNKNOWN');
      return {ok:res.httpStatus>=200&&res.httpStatus<300,json:async()=>res.body};
    };
  }
  voicePublish(type,payload,fixed) { const captured=fixed ?? this.voiceOperation;if(captured && this.voiceOperation===captured && !this.#gate(captured.operation,captured.scope))this.#emit(captured.operation,type,payload); }
  voiceAudio(send,channel,pcm,fixed) { const captured=fixed ?? this.voiceOperation;if(captured && this.voiceOperation===captured && !this.#gate(captured.operation,captured.scope))send(channel,pcm,this.#connection(captured.operation)); }
  static toMessage(event,selfId) {
    if(!event || event.post_type!=='message' || event.message_type!=='private' || event.sub_type!=='friend')return null;
    const sender=identity(event.user_id);if(!sender || sender===selfId)return null;
    const segments=Array.isArray(event.message)?event.message:null;
    if(!segments?.length || segments.some(s=>s?.type!=='text'||typeof s.data?.text!=='string'))return null;
    const text=segments.map(s=>s.data.text).join('');if(!text||text.length>5000)return null;
    const ts=Number.isInteger(event.time)?event.time*1000:Date.now();
    return {platformMessageId:String(event.message_id),senderId:sender,senderName:typeof event.sender?.nickname==='string'?event.sender.nickname.slice(0,64):null,
      chatType:'private',forwarded:false,isContact:true,text,ts};
  }
  watchLogin(intervalMs=10_000) {
    let polling=false;
    const tick=async()=>{
      if(polling)return;const connection=this.capture();if(!this.#live(connection)||!connection.ready)return;
      polling=true;
      try {const payload=await this.accountState(connection,{force:true});if(this.#live(connection))this.publish('account.state',payload,connection);}finally{polling=false;}
    };
    const timer=setInterval(()=>{void tick().catch(()=>{});},intervalMs);timer.unref?.();return timer;
  }
  listen(onMessage) {
    const server=http.createServer((req,res)=>{
      const connection=this.capture();
      if(req.method!=='POST'||req.socket.remoteAddress!=='127.0.0.1'&&req.socket.remoteAddress!=='::ffff:127.0.0.1'){res.statusCode=403;return res.end();}
      let size=0;const chunks=[];
      req.on('data',c=>{size+=c.length;if(size>1_048_576)req.destroy();else chunks.push(c);});
      req.on('end',()=>{
        res.statusCode=204;res.end();let event;try{event=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return;}
        if(!this.#live(connection)||!connection.ready)return;
        if(event?.post_type==='notice'&&event.notice_type==='bot_offline') {
          // No free-form kick reason leaves this adapter (it can contain account data or tokens).
          this.offlineReason='QQ_KERNEL_OFFLINE';this.selfId=null;this.probeCache=null;
          this.#report(this.#operation(connection),this.latestObservation,this.offlineReason);return;
        }
        if(event?.post_type==='meta_event'&&event.meta_event_type==='lifecycle') {
          void this.accountState(connection,{force:true}).then(p=>{if(this.#live(connection))this.publish('account.state',p,connection);}).catch(()=>{});return;
        }
        const message=NapCatBackend.toMessage(event,this.selfId);if(message)onMessage(message,connection);
      });
    });server.listen(this.listenPort,'127.0.0.1');return server;
  }
}
