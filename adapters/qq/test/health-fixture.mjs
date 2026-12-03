import { randomUUID } from 'node:crypto';
import { NapCatBackend } from '../src/napcat-backend.mjs';
import { envelope } from '../src/main.mjs';
export const deferred = () => {let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
export const flush = () => new Promise(resolve=>setImmediate(resolve));
export const eventRet = (result=-10003,errMsg='身份验证失败，请你重新登录。(w21)') => 'EventChecker Failed: NTEvent serviceAndMethod:NodeIKernelMsgService/sendMsg ListenerName:NodeIKernelMsgListener/onMsgInfoListUpdate EventRet:\n'+JSON.stringify({result,errMsg},null,4)+'\n';
export const w21Body = () => ({status:'failed',retcode:200,data:null,message:eventRet(),wording:eventRet()});
export const json = (value,status=200) => new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
export function fixture(options={}) {
  let current,clock=0,wall=1_796_224_000_000,online=true,self='3040314383',sendBody={status:'ok',retcode:0,data:{message_id:42}},loginStatus={isLogin:false,isOffline:true,qrcodeurl:'https://synthetic.invalid/old',loginError:''},qrSerial=0;
  const calls=[],events=[];
  const connect=(businessHealthV1=true)=>{
    const connection={instanceId:options.instanceId??randomUUID(),connectionId:randomUUID(),businessHealthV1,ready:true};
    connection.isCurrent=()=>current===connection;current=connection;return connection;
  };
  connect(options.businessHealthV1!==false);
  const fetchImpl=async(url,init)=>{
    calls.push({url,init,params:init.body?JSON.parse(init.body):null});
    const action=url.split('/').pop();
    if(options.fetchImpl){const response=await options.fetchImpl(url,init,action);if(response!==undefined)return response;}
    if(action==='get_status')return json({status:'ok',retcode:0,data:online===undefined?{}:{online,good:true}});
    if(action==='get_login_info')return json({status:'ok',retcode:0,data:{user_id:self}});
    if(action==='send_private_msg')return json(sendBody);
    if(url.endsWith('/api/auth/login'))return json({code:0,data:{Credential:'synthetic-credential'}});
    if(action==='RefreshQRcode'){loginStatus={...loginStatus,qrcodeurl:'https://synthetic.invalid/new-'+ ++qrSerial};return json({code:0,data:{qrcodeurl:loginStatus.qrcodeurl}});}
    if(action==='GetQQLoginQrcode')return json({code:0,data:{qrcode:'https://synthetic.invalid/cached'}});
    if(action==='CheckLoginStatus')return json({code:0,data:loginStatus});
    throw Error('Unexpected synthetic API');
  };
  const backend=new NapCatBackend({webuiUrl:'http://synthetic.invalid:1',webuiToken:'synthetic-only',onebotUrl:'http://synthetic.invalid:2',onebotToken:'synthetic-only',listenPort:0,fetchImpl,now:()=>clock,wallNow:()=>wall,loginEncodeQr:async()=> 'synthetic-png',...(options.loginClientFactory?{loginClientFactory:options.loginClientFactory}:{})});
  backend.capture=()=>current;
  backend.publish=(type,payload,connection)=>{if(connection?.isCurrent())events.push({type,payload,connection});};
  const operation=(id=envelope('message.send',{}).id,connection=current)=>({connection,instanceId:connection.instanceId,connectionId:connection.connectionId,businessHealthV1:connection.businessHealthV1,operationId:id,isCurrent:connection.isCurrent});
  const context=op=>({version:1,scope:{instanceId:op.instanceId,connectionId:op.connectionId,accountId:backend.accountId,authEpoch:backend.authEpoch},operationId:op.operationId});
  const command=(type='message.send',extra={},op=operation())=>backend.handle(type,{userId:'10001',text:'synthetic only',...(op.businessHealthV1?{businessContext:context(op)}:{}),...extra},op);
  return{backend,calls,events,connect,operation,context,command,get connection(){return current;},disconnect:()=>{current=null;},setOnline:v=>{online=v;},setSelf:v=>{self=v;},setSendBody:v=>{sendBody=v;},setLoginStatus:v=>{loginStatus={...loginStatus,...v};},advance:ms=>{clock+=ms;wall+=ms;},setClock:ms=>{clock=ms;},cleanup:()=>{backend.login?.cancel();clearInterval(backend.pollTimer);}};
}
