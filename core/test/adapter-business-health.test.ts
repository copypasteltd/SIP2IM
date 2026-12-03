import {describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {IpcDecoder,decodeAdapterJson,encodeAdapterJson,encodeIpcFrame,type BusinessScope,type BusinessResult} from '@voipgw/protocol';
import {AdapterManager,AdapterAdmissionRejected,type AdapterManagerDeps} from '../src/channels/adapter-manager.js';
const id=(n:number)=>'ipc_'+String(n).padStart(26,'0');
const frame=(type:string,payload:unknown,n:number)=>encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type,id:id(n),ts:Date.now(),payload})});
const read=(bytes:Uint8Array)=>{const f=new IpcDecoder().push(bytes)[0]!;if(f.type!==1)throw Error();return decodeAdapterJson(f.data);};
const tick=()=>new Promise<void>(done=>setImmediate(done));
const scope=():BusinessScope=>({instanceId:randomUUID(),connectionId:randomUUID(),accountId:'42',authEpoch:randomUUID()});
const caps=(business=true)=>({login:true,sendMessage:true,receiveMessage:true,dial:true,receiveAudio:true,sendAudio:true,maxConcurrentCalls:1,...(business?{businessHealthV1:1}:{})});
const observation=(s:BusinessScope,sequence:number,extra:object={})=>({version:1,scope:s,operationId:id(3),sequence,observedAt:Date.now(),source:'status_probe',authentication:'needs_revalidation',reason:'STATUS_UNVERIFIED',...extra});
async function session(extra:Partial<AdapterManagerDeps>={},business=true) {
  const deps={onEvent:vi.fn(async()=>{}),onDisconnect:vi.fn(async()=>{}),...extra};
  const manager=new AdapterManager(deps),writes:Uint8Array[]=[];const socket={write:(bytes:Uint8Array)=>{writes.push(bytes);},destroy:vi.fn()};
  const connection=manager.attach('qq',socket),s=scope();
  connection.data(frame('adapter.hello',{platform:'qq',adapterVersion:'fixture',protocol:1},1));
  connection.data(frame('capabilities',caps(business),2));await tick();
  connection.data(frame('account.state',{state:'logged_in',selfId:'42',alias:null,detail:null,...(business?{businessHealth:observation(s,1)}:{})},3));await tick();
  return {deps,manager,writes,connection,s,socket};
}
const authFailure=(s:BusinessScope,operationId:string):BusinessResult=>({version:1,scope:s,operationId,outcome:'rejected',errorClass:'auth_required',stage:'kernel_response',dispatch:'none',reason:'QQ_AUTH_REQUIRED',kernelResult:-10003});

describe('negotiated adapter business health',()=>{
  it('acknowledges negotiation only after capabilities acceptance; old adapter stays legacy',async()=>{
    const f=await session();expect(read(f.writes[1]!).payload).toMatchObject({refId:id(2),businessHealthV1:1});
    expect(f.manager.captureQqText()?.scope).toEqual(f.s);f.manager.close();
    const legacy=await session({},false);expect(read(legacy.writes[1]!).payload).not.toHaveProperty('businessHealthV1');
    expect(legacy.manager.captureQqText()).toMatchObject({scope:null,authEpoch:null});
    const send=legacy.manager.sendText('qq','9','fixture');await tick();const command=read(legacy.writes.at(-1)!);
    expect(command.payload).not.toHaveProperty('businessContext');
    legacy.connection.data(frame('ack',{refId:command.id,ok:false,error:'CHANNEL_UNAVAILABLE'},4));
    expect(await send).toEqual({refId:command.id,ok:false,error:'CHANNEL_UNAVAILABLE'});legacy.manager.close();
  });
  it('closes on business events before negotiated capability and does not advertise on failed registration',async()=>{
    const manager=new AdapterManager({onEvent:async()=>{},onDisconnect:async()=>{}}),socket={write:vi.fn(),destroy:vi.fn()},c=manager.attach('qq',socket),s=scope();
    c.data(frame('adapter.hello',{platform:'qq',adapterVersion:'fixture',protocol:1},1));await tick();
    c.data(frame('capabilities',caps(false),2));await tick();
    c.data(frame('account.state',{state:'logged_in',selfId:'42',alias:null,detail:null,businessHealth:observation(s,1)},3));await tick();
    expect(socket.destroy).toHaveBeenCalledOnce();manager.close();
    const fail=await session({onEvent:async(_p,message)=>{if(message.type==='capabilities')throw Error('commit failed');}});
    expect(fail.writes.map(read).some(m=>(m.payload as {businessHealthV1?:number}).businessHealthV1===1)).toBe(false);expect(fail.socket.destroy).toHaveBeenCalled();fail.manager.close();
  });
  it('awaits admission and rechecks latch, identity, and socket at actual write',async()=>{
    const f=await session();const capture=f.manager.captureQqText()!;let resume!:()=>void;const wait=new Promise<void>(r=>resume=r);
    const sent=capture.send('9','fixture',()=>wait);expect(f.writes).toHaveLength(3);
    f.connection.data(frame('account.state',{state:'logged_in',selfId:'42',alias:null,detail:null,businessHealth:observation(f.s,2)},4));await tick();resume();
    await expect(sent).rejects.toBeInstanceOf(AdapterAdmissionRejected);expect(f.writes.map(read).filter(m=>m.type==='message.send')).toHaveLength(0);f.manager.close();
  });
  it('matches pending ref+operation+scope and locks immediately on w21; online cannot undo it',async()=>{
    const results=vi.fn(async()=>{}),f=await session({onBusinessResult:results});const sent=f.manager.sendText('qq','9','fixture');await tick();const command=read(f.writes.at(-1)!);
    expect(command.payload).toHaveProperty('businessContext.operationId',command.id);
    const result=authFailure(f.s,command.id);f.connection.data(frame('ack',{refId:command.id,ok:false,error:'CHANNEL_UNAVAILABLE',result},5));
    expect(f.manager.captureQqText()).toBeNull();expect((await sent).result).toEqual(result);expect(results).toHaveBeenCalledOnce();
    expect(f.manager.qqForwardIntentScope()).toMatchObject({scope:f.s,blockedReason:'reauth_required'});
    f.connection.data(frame('account.state',{state:'logged_in',selfId:'42',alias:null,detail:null,businessHealth:observation(f.s,2)},6));await tick();
    expect(f.manager.captureQqText()).toBeNull();expect(f.manager.voiceReady('qq')).toBe(false);f.manager.close();
  });
  it('old epoch or uncorrelated results never update current health',async()=>{
    const results=vi.fn(async()=>{}),f=await session({onBusinessResult:results});const sent=f.manager.sendText('qq','9','fixture');await tick();const command=read(f.writes.at(-1)!);
    const rejected=expect(sent).rejects.toThrow('uncorrelated');
    f.connection.data(frame('ack',{refId:command.id,ok:false,error:'CHANNEL_UNAVAILABLE',result:authFailure({...f.s,authEpoch:randomUUID()},command.id)},5));await rejected;
    expect(results).not.toHaveBeenCalled();expect(f.manager.captureQqText()).not.toBeNull();f.manager.close();
  });
  it('binds durable recovery operation to dispatch; start ACK alone cannot clear latch',async()=>{
    const begin=vi.fn(async()=>{}),f=await session({onRecoveryDispatch:begin});
    f.connection.data(frame('account.state',{state:'error',selfId:'42',alias:null,detail:null,businessHealth:observation(f.s,2,{source:'kernel_response',authentication:'reauth_required',reason:'QQ_AUTH_REQUIRED',kernelResult:-10003})},4));await tick();
    const operationId=randomUUID(),run=f.manager.prepareLogin('qq','account.login',{})(undefined,operationId);await tick();const command=read(f.writes.at(-1)!);
    expect(begin).toHaveBeenCalledOnce();expect(command.payload).toHaveProperty('businessContext.operationId',operationId);
    f.connection.data(frame('ack',{refId:command.id,ok:true,error:null},5));await run;expect(f.manager.captureQqText()).toBeNull();
    f.connection.data(frame('account.state',{state:'login_pending',selfId:'42',alias:null,detail:null,businessHealth:observation(f.s,3,{operationId,source:'reauthentication',authentication:'reauth_required',reason:'AUTHENTICATION_PENDING',publicFreshQr:false})},6));await tick();
    const next={...f.s,authEpoch:randomUUID()};f.connection.data(frame('account.state',{state:'logged_in',selfId:'42',alias:null,detail:null,businessHealth:observation(next,4,{operationId,source:'reauthentication',authentication:'needs_revalidation',reason:'AUTHENTICATION_COMPLETED',publicFreshQr:true})},7));await tick();
    expect(f.manager.captureQqText()?.scope).toEqual(next);f.manager.close();
  });
});
