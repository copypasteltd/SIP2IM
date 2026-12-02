import net from 'node:net';
import tls from 'node:tls';
import {performance} from 'node:perf_hooks';
import type {EmailReason, EmailSecurity} from './types.js';

/** Only fixed codes leave the transport; upstream text and credentials never do. */
export class MailError extends Error {
 constructor(readonly reason:EmailReason){super(reason);this.name='MailError';}
}
export function mailReason(error:unknown, fallback:EmailReason='TRANSPORT_ERROR'):EmailReason {
 if(error instanceof MailError)return error.reason;
 if(error && typeof error==='object'){
  const code='reason' in error?error.reason:'code' in error?error.code:undefined;
  for(const reason of ['CONFIG_CHANGED','OWNERSHIP_LOST','COMMIT_UNKNOWN','DISABLED'] as const)
   if(code===reason||code==='EMAIL_'+reason)return reason;
 }
 return fallback;
}
export interface WireOptions {host:string;port:number;security:EmailSecurity;signal?:AbortSignal;assertCurrent():void;timeoutMs?:number}
/** Dependency injection is a fixture seam, not an insecure production option. */
export interface MailSocketFactory {
 connect(options:net.NetConnectOpts):net.Socket;
 secure(options:tls.ConnectionOptions):tls.TLSSocket;
}
export const nativeMailSockets:MailSocketFactory={connect:options=>net.connect(options),secure:options=>tls.connect(options)};

/** One monotonic deadline includes connect, TLS, authentication and all data. */
export class MailDeadline {
 private readonly until:number;
 private readonly timer:ReturnType<typeof setTimeout>;
 private failure:MailError|null=null;
 private readonly listeners=new Set<(error:MailError)=>void>();
 private readonly sockets=new Set<net.Socket>();
 private readonly abort=()=>this.fail(new MailError(mailReason(this.options.signal?.reason,'CONFIG_CHANGED')));
 constructor(private readonly options:Pick<WireOptions,'signal'|'assertCurrent'|'timeoutMs'>){
  const timeout=options.timeoutMs===undefined?15000:Math.min(15000,options.timeoutMs);
  if(!Number.isFinite(timeout)||timeout<=0)throw new MailError('DEADLINE_EXCEEDED');
  this.until=performance.now()+timeout;
  this.timer=setTimeout(()=>this.fail(new MailError('DEADLINE_EXCEEDED')),timeout);
  options.signal?.addEventListener('abort',this.abort,{once:true});
  if(options.signal?.aborted)this.abort();
 }
 assert():void {
  if(this.failure)throw this.failure;
  if(performance.now()>=this.until){this.fail(new MailError('DEADLINE_EXCEEDED'));throw this.failure;}
  if(this.options.signal?.aborted){this.abort();throw this.failure;}
  try{this.options.assertCurrent();}catch(error){throw new MailError(mailReason(error,'CONFIG_CHANGED'));}
 }
 bind(socket:net.Socket):void {this.sockets.add(socket);if(this.failure)socket.destroy();}
 private fail(error:MailError):void {
  if(this.failure)return;
  this.failure=error;
  for(const listener of this.listeners)listener(error);
  for(const socket of this.sockets)socket.destroy();
 }
 wait<T>(work:Promise<T>):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
   const failed=(error:MailError)=>{this.listeners.delete(failed);reject(error);};
   this.listeners.add(failed);
   work.then(value=>{this.listeners.delete(failed);try{this.assert();resolve(value);}catch(error){reject(error);}},error=>{this.listeners.delete(failed);reject(error);});
   try{this.assert();}catch(error){this.listeners.delete(failed);reject(error);}
  });
 }
 finish():void {clearTimeout(this.timer);this.options.signal?.removeEventListener('abort',this.abort);for(const socket of this.sockets)socket.destroy();this.sockets.clear();}
}

/** CRLF-only, bounded buffering, single reader. Kept across a protocol session. */
export class BoundedLineReader {
 private buffer:Buffer=Buffer.alloc(0);
 private error:MailError|null=null;
 private waiter:{resolve:(line:Buffer)=>void;reject:(error:MailError)=>void}|null=null;
 private disposed=false;
 private activeLineLimit:number=4096;
 private readonly onData=(chunk:Buffer)=>{
  if(this.error||this.disposed)return;
  if(this.buffer.length+chunk.length>this.maxBuffered){this.fail(new MailError('PROTOCOL_ERROR'));return;}
  this.buffer=Buffer.concat([this.buffer,chunk]);this.pump();
 };
 private readonly onError=()=>this.fail(new MailError('TRANSPORT_ERROR'));
 private readonly onEnd=()=>this.fail(new MailError('TRANSPORT_ERROR'));
 constructor(readonly socket:net.Socket,private readonly deadline:MailDeadline,readonly maxLine=4096,private readonly maxBuffered=192*1024){
  socket.on('data',this.onData);socket.on('error',this.onError);socket.on('end',this.onEnd);socket.on('close',this.onEnd);
 }
 private fail(error:MailError):void {if(this.error)return;this.error=error;this.waiter?.reject(error);this.waiter=null;this.socket.destroy();}
 private pump():void {
  if(!this.waiter)return;
  const end=this.buffer.indexOf('\r\n');
  if(end<0){if(this.buffer.length>this.activeLineLimit+1||this.buffer.indexOf('\n')>=0)this.fail(new MailError('PROTOCOL_ERROR'));return;}
  if(end>this.activeLineLimit){this.fail(new MailError('PROTOCOL_ERROR'));return;}
  const line=this.buffer.subarray(0,end);
  if(line.includes(10)||line.includes(13)){this.fail(new MailError('PROTOCOL_ERROR'));return;}
  this.buffer=this.buffer.subarray(end+2);const waiter=this.waiter;this.waiter=null;waiter.resolve(line);
 }
 readLine(maxLine=this.maxLine):Promise<Buffer>{
  try{this.deadline.assert();}catch(error){return Promise.reject(error);}
  if(!Number.isInteger(maxLine)||maxLine<1||maxLine>128*1024)return Promise.reject(new MailError('PROTOCOL_ERROR'));
  if(this.error)return Promise.reject(this.error);
  if(this.disposed||this.waiter)return Promise.reject(new MailError('PROTOCOL_ERROR'));
  this.activeLineLimit=maxLine;
  return this.deadline.wait(new Promise<Buffer>((resolve,reject)=>{this.waiter={resolve,reject};this.pump();}));
 }
 /** Never carry pre-TLS bytes into the upgraded protocol. */
 detach():void {if(this.buffer.length||this.waiter)throw new MailError('PROTOCOL_ERROR');this.dispose();}
 dispose():void {
  this.disposed=true;this.waiter?.reject(new MailError('TRANSPORT_ERROR'));this.waiter=null;
  this.socket.off('data',this.onData);this.socket.off('error',this.onError);this.socket.off('end',this.onEnd);this.socket.off('close',this.onEnd);
  this.socket.on('error',ignoreSocketError);this.buffer=Buffer.alloc(0);
 }
}
const ignoreSocketError=()=>{};
export function readBoundedLine(reader:BoundedLineReader,maxLine=reader.maxLine):Promise<Buffer>{return reader.readLine(maxLine);}
export function asciiLine(line:Buffer):string {
 if(line.some(byte=>byte<32&&byte!==9||byte>126))throw new MailError('PROTOCOL_ERROR');
 return line.toString('ascii');
}
export function validateEndpoint(options:WireOptions):void {
 if(options.security!=='tls'&&options.security!=='starttls')throw new MailError('TLS_FAILED');
 if(typeof options.host!=='string'||options.host.length>253||!options.host||/[^A-Za-z0-9.:_-]/.test(options.host)||!Number.isInteger(options.port)||options.port<1||options.port>65535)throw new MailError('NOT_CONFIGURED');
}
async function connected(socket:net.Socket,event:'connect'|'secureConnect',deadline:MailDeadline,reason:EmailReason):Promise<void>{
 deadline.bind(socket);
 await deadline.wait(new Promise<void>((resolve,reject)=>{
  const done=()=>{cleanup();resolve();};const fail=()=>{cleanup();reject(new MailError(reason));};
  const cleanup=()=>{socket.off(event,done);socket.off('error',fail);socket.off('close',fail);};
  socket.once(event,done);socket.once('error',fail);socket.once('close',fail);
 }));
}
export async function connectMail(options:WireOptions,deadline:MailDeadline,factory:MailSocketFactory=nativeMailSockets):Promise<net.Socket>{
 validateEndpoint(options);deadline.assert();
 if(options.security==='tls')return upgradeMail(options,deadline,undefined,factory);
 const socket=factory.connect({host:options.host,port:options.port});socket.on('error',ignoreSocketError);
 await connected(socket,'connect',deadline,'TRANSPORT_ERROR');return socket;
}
export async function upgradeMail(options:WireOptions,deadline:MailDeadline,socket?:net.Socket,factory:MailSocketFactory=nativeMailSockets):Promise<tls.TLSSocket>{
 deadline.assert();
 const secure=factory.secure({...(socket?{socket}:{host:options.host,port:options.port}),servername:net.isIP(options.host)?undefined:options.host,rejectUnauthorized:true,minVersion:'TLSv1.2',checkServerIdentity:(_name,cert)=>tls.checkServerIdentity(options.host,cert)});
 secure.on('error',ignoreSocketError);await connected(secure,'secureConnect',deadline,'TLS_FAILED');
 if(!secure.authorized||!['TLSv1.2','TLSv1.3'].includes(secure.getProtocol()??'')){secure.destroy();throw new MailError('TLS_FAILED');}
 deadline.assert();return secure;
}
export async function writeMail(socket:net.Socket,data:string|Buffer,deadline:MailDeadline):Promise<void>{
 deadline.assert();
 await deadline.wait(new Promise<void>((resolve,reject)=>socket.write(data,error=>error?reject(new MailError('TRANSPORT_ERROR')):resolve())));
}
export function validCredential(value:string):boolean{return typeof value==='string'&&value.length>0&&Buffer.byteLength(value,'utf8')<=1024&&!/[\x00\r\n]/.test(value)&&isUnicode(value);}
export function isUnicode(value:string):boolean {for(let i=0;i<value.length;i++){const c=value.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){const next=value.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))return false;}else if(c>=0xdc00&&c<=0xdfff)return false;}return true;}
