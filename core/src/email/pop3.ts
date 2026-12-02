import type net from 'node:net';
import type {Pop3Item,Pop3Options,Pop3Session} from './types.js';
import {asciiLine,BoundedLineReader,connectMail,MailDeadline,MailError,nativeMailSockets,readBoundedLine,upgradeMail,validCredential,writeMail} from './wire.js';
import type {MailSocketFactory} from './wire.js';
import {MAX_MAIL_BYTES} from './mime.js';

const MAX_ITEMS=2048;
class PopConnection implements Pop3Session {
 private socket!:net.Socket;
 private reader:BoundedLineReader|undefined;
 private closed=false;
 private busy=false;
 private inventory:Map<number,Pop3Item>|null=null;
 constructor(private readonly options:Pop3Options,private readonly deadline:MailDeadline,private readonly factory:MailSocketFactory){}
 private async status():Promise<boolean>{
  const line=asciiLine(await readBoundedLine(this.reader!));
  if(/^\+OK(?:[ \t]|$)/.test(line))return true;
  if(/^-ERR(?:[ \t]|$)/.test(line))return false;
  throw new MailError('PROTOCOL_ERROR');
 }
 private async command(command:string):Promise<boolean>{await writeMail(this.socket,command+'\r\n',this.deadline);return this.status();}
 private async multiline(maxLines:number,maxBytes:number,reason:'MAILBOX_LIMIT'|'PROTOCOL_ERROR',maxLine=4096):Promise<Buffer[]>{
  const lines:Buffer[]=[];let total=0;
  for(;;){
   let line=await readBoundedLine(this.reader!,maxLine);if(line.length===1&&line[0]===46)return lines;
   if(line[0]===46){if(line[1]!==46)throw new MailError('PROTOCOL_ERROR');line=line.subarray(1);}
   total+=line.length+2;if(total>maxBytes||lines.length>=maxLines)throw new MailError(reason);
   lines.push(line);
  }
 }
 private async capa():Promise<Set<string>>{
  if(!await this.command('CAPA'))throw new MailError('UIDL_REQUIRED');
  const lines=await this.multiline(100,65536,'PROTOCOL_ERROR');
  return new Set(lines.map(line=>asciiLine(line).split(/[ \t]/,1)[0]!.toUpperCase()));
 }
 async open():Promise<void>{
  if(!validCredential(this.options.username)||!validCredential(this.options.password)||/[^\x21-\x7e]/.test(this.options.username)||/[^\x20-\x7e]/.test(this.options.password))throw new MailError('NOT_CONFIGURED');
  this.socket=await connectMail(this.options,this.deadline,this.factory);this.reader=new BoundedLineReader(this.socket,this.deadline);
  if(!await this.status())throw new MailError('UPSTREAM_REJECTED');
  let capabilities=await this.capa();
  if(this.options.security==='starttls'){
   if(!capabilities.has('STLS'))throw new MailError('TLS_FAILED');
   if(!await this.command('STLS'))throw new MailError('TLS_FAILED');
   this.reader.detach();this.reader=undefined;
   this.socket=await upgradeMail(this.options,this.deadline,this.socket,this.factory);this.reader=new BoundedLineReader(this.socket,this.deadline);
   capabilities=await this.capa();
  }
  if(!capabilities.has('UIDL'))throw new MailError('UIDL_REQUIRED');
  if(!await this.command('USER '+this.options.username)||!await this.command('PASS '+this.options.password))throw new MailError('AUTH_FAILED');
 }
 private async operation<T>(work:()=>Promise<T>):Promise<T>{
  this.deadline.assert();if(this.closed||this.busy)throw new MailError('PROTOCOL_ERROR');this.busy=true;
  try{return await work();}catch(error){this.dispose();throw error;}finally{this.busy=false;}
 }
 list():Promise<Pop3Item[]>{return this.operation(async()=>{
  if(!await this.command('UIDL'))throw new MailError('UIDL_REQUIRED');
  const rows=await this.multiline(MAX_ITEMS,192*1024,'MAILBOX_LIMIT');
  const items:Pop3Item[]=[];const uidls=new Set<string>(),numbers=new Set<number>();
  for(const row of rows){
   const match=/^([1-9][0-9]{0,9}) ([\x21-\x7e]{1,70})$/.exec(asciiLine(row));if(!match)throw new MailError('MAILBOX_INVALID');
   const number=Number(match[1]),uidl=match[2]!;
   if(!Number.isSafeInteger(number)||number>2147483647||numbers.has(number)||uidls.has(uidl))throw new MailError('MAILBOX_INVALID');
   numbers.add(number);uidls.add(uidl);items.push({number,uidl});
  }
  // LIST sizes are necessary to reject overlarge mail before RETR. The two
  // complete inventories must agree; never truncate, guess or evict entries.
  if(!await this.command('LIST'))throw new MailError('MAILBOX_INVALID');
  const sizes=await this.multiline(MAX_ITEMS,65536,'MAILBOX_LIMIT');const byNumber=new Map(items.map(item=>[item.number,item]));const seen=new Set<number>();
  for(const row of sizes){
   const match=/^([1-9][0-9]{0,9}) ([0-9]{1,10})$/.exec(asciiLine(row));if(!match)throw new MailError('MAILBOX_INVALID');
   const number=Number(match[1]),size=Number(match[2]),item=byNumber.get(number);
   if(!item||seen.has(number)||!Number.isSafeInteger(size))throw new MailError('MAILBOX_INVALID');
   if(size>MAX_MAIL_BYTES)throw new MailError('MAILBOX_LIMIT');item.size=size;seen.add(number);
  }
  if(seen.size!==items.length)throw new MailError('MAILBOX_INVALID');
  this.inventory=byNumber;return items.map(item=>({...item}));
 });}
 retrieve(number:number):Promise<Buffer>{return this.operation(async()=>{
  if(!Number.isSafeInteger(number)||!this.inventory?.has(number))throw new MailError('MAILBOX_INVALID');
  if(!await this.command('RETR '+number))throw new MailError('UPSTREAM_REJECTED');
  const rows=await this.multiline(MAX_MAIL_BYTES/2,MAX_MAIL_BYTES,'MAILBOX_LIMIT',MAX_MAIL_BYTES);
  const parts:Buffer[]=[];for(const row of rows){parts.push(row,Buffer.from('\r\n','ascii'));}return Buffer.concat(parts);
 });}
 async close():Promise<void>{
  if(this.closed)return;
  if(this.busy){this.dispose();return;}
  try{this.deadline.assert();if(!await this.command('QUIT'))throw new MailError('UPSTREAM_REJECTED');}
  finally{this.dispose();}
 }
 dispose():void {this.closed=true;this.inventory=null;this.reader?.dispose();this.deadline.finish();}
}
/** Test-only factory dependency; production options cannot disable TLS validation. */
export function createPop3Transport(factory:MailSocketFactory){return {
 async openPop3(options:Pop3Options):Promise<Pop3Session>{
  options={...options};
  const deadline=new MailDeadline(options),connection=new PopConnection(options,deadline,factory);
  try{await connection.open();return connection;}catch(error){connection.dispose();throw error;}
 }
};}
export const openPop3=createPop3Transport(nativeMailSockets).openPop3;
