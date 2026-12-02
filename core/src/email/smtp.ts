import type net from 'node:net';
import type {EmailObservation,EmailResult,SmtpMessage,SmtpOptions} from './types.js';
import {asciiLine,BoundedLineReader,connectMail,MailDeadline,MailError,mailReason,nativeMailSockets,readBoundedLine,upgradeMail,validCredential,writeMail} from './wire.js';
import type {MailSocketFactory} from './wire.js';
import {dotStuff,encodeSmtpMessage} from './mime.js';

interface Reply {code:number;lines:string[]}
async function reply(reader:BoundedLineReader):Promise<Reply>{
 const lines:string[]=[];let size=0,code:number|undefined;
 for(let i=0;i<100;i++){
  const line=asciiLine(await readBoundedLine(reader));size+=line.length+2;
  if(size>65536)throw new MailError('PROTOCOL_ERROR');
  const parsed=/^([2-5][0-9]{2})([ -])(.*)$/.exec(line);if(!parsed)throw new MailError('PROTOCOL_ERROR');
  const next=Number(parsed[1]);if(code!==undefined&&next!==code)throw new MailError('PROTOCOL_ERROR');code=next;lines.push(parsed[3]!);
  if(parsed[2]===' ')return {code,lines};
 }
 throw new MailError('PROTOCOL_ERROR');
}
function expected(result:Reply,codes:number[],auth=false):void {
 if(codes.includes(result.code))return;
 if(result.code>=400)throw new MailError(auth?'AUTH_FAILED':'UPSTREAM_REJECTED');
 throw new MailError('PROTOCOL_ERROR');
}
class SmtpConnection {
 private socket!:net.Socket;
 private reader:BoundedLineReader|undefined;
 constructor(readonly options:SmtpOptions,readonly deadline:MailDeadline,private readonly factory:MailSocketFactory){}
 private async command(command:string):Promise<Reply>{await writeMail(this.socket,command+'\r\n',this.deadline);return reply(this.reader!);}
 async open():Promise<void>{
  if(!validCredential(this.options.username)||!validCredential(this.options.password))throw new MailError('NOT_CONFIGURED');
  this.socket=await connectMail(this.options,this.deadline,this.factory);this.reader=new BoundedLineReader(this.socket,this.deadline);
  expected(await reply(this.reader),[220]);let hello=await this.command('EHLO sip2im.invalid');expected(hello,[250]);
  if(this.options.security==='starttls'){
   if(!hello.lines.some(line=>/^STARTTLS(?:\s|$)/i.test(line)))throw new MailError('TLS_FAILED');
   const result=await this.command('STARTTLS');if(result.code!==220)throw new MailError('TLS_FAILED');
   this.reader.detach();this.reader=undefined;
   this.socket=await upgradeMail(this.options,this.deadline,this.socket,this.factory);this.reader=new BoundedLineReader(this.socket,this.deadline);
   hello=await this.command('EHLO sip2im.invalid');expected(hello,[250]);
  }
  const methods=hello.lines.filter(line=>/^AUTH(?:[ =]|$)/i.test(line)).flatMap(line=>line.slice(4).replace(/^=/,' ').trim().toUpperCase().split(/\s+/));
  if(methods.includes('PLAIN')){
   const auth=Buffer.from('\0'+this.options.username+'\0'+this.options.password,'utf8').toString('base64');
   let result=await this.command('AUTH PLAIN '+auth);if(result.code===334)result=await this.command(auth);expected(result,[235],true);
  }else if(methods.includes('LOGIN')){
   expected(await this.command('AUTH LOGIN'),[334],true);
   expected(await this.command(Buffer.from(this.options.username,'utf8').toString('base64')),[334],true);
   expected(await this.command(Buffer.from(this.options.password,'utf8').toString('base64')),[235],true);
  }else throw new MailError('AUTH_FAILED');
 }
 async envelope(message:SmtpMessage):Promise<void>{
  expected(await this.command('MAIL FROM:<'+message.from+'>'),[250]);
  for(const recipient of message.to)expected(await this.command('RCPT TO:<'+recipient+'>'),[250,251]);
  expected(await this.command('DATA'),[354]);
 }
 async data(body:Buffer):Promise<Reply>{
  await writeMail(this.socket,Buffer.concat([dotStuff(body),Buffer.from('.\r\n','ascii')]),this.deadline);
  return reply(this.reader!);
 }
 async quit():Promise<void>{expected(await this.command('QUIT'),[221]);}
 dispose():void {this.reader?.dispose();this.deadline.finish();}
}
function observation(error:unknown):EmailObservation {
 const reason=mailReason(error);
 return {state:reason==='AUTH_FAILED'?'auth_failed':reason==='TLS_FAILED'?'tls_failed':'unavailable',reason,observedAt:Date.now()};
}
/** Scoped factory is for synthetic sockets; the production API never accepts insecure TLS flags. */
export function createSmtpTransport(factory:MailSocketFactory){
 return {
  async sendSmtp(options:SmtpOptions,message:SmtpMessage):Promise<EmailResult>{
   let connection:SmtpConnection|undefined,handoff=false;
   try{
    options={...options};
    message={...message,to:Array.isArray(message.to)?[...message.to]:message.to};
    const body=encodeSmtpMessage(message);
    // Sending without the runtime's durable one-way admission gate is forbidden.
    if(typeof options.beforeHandoff!=='function')throw new MailError('NOT_CONFIGURED');
    const deadline=new MailDeadline(options);connection=new SmtpConnection(options,deadline,factory);
    await connection.open();await connection.envelope(message);
    // No further network or await occurs between gate completion, synchronous
    // ownership/scope recheck, and the one body+terminator write.
    deadline.assert();
    handoff=true; // Once the gate starts, its DB commit may be unobserved on timeout.
    await deadline.wait(options.beforeHandoff());
    deadline.assert();
    const final=await connection.data(body);
    if(final.code===250){try{await connection.quit();}catch{/* QUIT cannot undo final acceptance. */}return {outcome:'accepted',reason:'UPSTREAM_ACCEPTED',stage:'settled',dispatched:true};}
    if(final.code>=400)return {outcome:'rejected',reason:'UPSTREAM_REJECTED',stage:'settled',dispatched:true};
    throw new MailError('PROTOCOL_ERROR');
   }catch(error){
    const reason=mailReason(error);
    if(handoff)return {outcome:'unknown',reason,stage:'handoff',dispatched:true};
    return {outcome:reason==='UPSTREAM_REJECTED'||reason==='AUTH_FAILED'?'rejected':'suppressed',reason,stage:'admission',dispatched:false};
   }finally{connection?.dispose();}
  },
  async checkSmtp(options:SmtpOptions):Promise<EmailObservation>{
   let connection:SmtpConnection|undefined;
   try{options={...options};const deadline=new MailDeadline(options);connection=new SmtpConnection(options,deadline,factory);await connection.open();await connection.quit();return {state:'ready',reason:'READY',observedAt:Date.now()};}
   catch(error){return observation(error);}finally{connection?.dispose();}
  }
 };
}
const production=createSmtpTransport(nativeMailSockets);
export const sendSmtp=production.sendSmtp;
export const checkSmtp=production.checkSmtp;
