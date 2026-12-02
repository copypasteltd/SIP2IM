import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {normalizeNumber} from '../sms/create.js';
import type {EmailCommand,EmailSnapshot,GeneratedEmailCommand} from './types.js';
import {isMailbox,parseCommandMail} from './mime.js';
import {isUnicode} from './wire.js';
export {parseCommandMail} from './mime.js';

export interface GenerateCommandInput {deviceId:string;simId:string;to:string;body:string;requestId?:string;expiresInSec?:number}
export class EmailCommandError extends Error {
 constructor(readonly code:'EMAIL_DISABLED'|'EMAIL_COMMAND_REJECTED'|'EMAIL_NOT_CONFIGURED'){super(code);this.name='EmailCommandError';}
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const scopeId=/^[A-Za-z0-9_-]{1,128}$/;
const deviceId=/^dev_[A-Za-z0-9_-]{1,124}$/;
const simId=/^sim_[A-Za-z0-9_-]{1,124}$/;
const prefix='sip2im-email-sms-v1\n';
function reject():never {throw new EmailCommandError('EMAIL_COMMAND_REJECTED');}
function keyOf(snapshot:EmailSnapshot):Buffer {
 const raw=snapshot.secrets.commandKey;
 if(typeof raw!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(raw))throw new EmailCommandError('EMAIL_NOT_CONFIGURED');
 const key=Buffer.from(raw,'base64url');if(key.length!==32||key.toString('base64url')!==raw)throw new EmailCommandError('EMAIL_NOT_CONFIGURED');return key;
}
function scopeValid(snapshot:EmailSnapshot):boolean{return [snapshot.scope.installationId,snapshot.scope.epoch,snapshot.scope.keyId].every(value=>typeof value==='string'&&scopeId.test(value));}
function validBody(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=1000&&isUnicode(value)&&!value.includes('\0');}
function safeTime(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;}
function commandArray(command:EmailCommand):unknown[]{return [1,command.installationId,command.epoch,command.keyId,command.requestId,command.issuedAt,command.expiresAt,command.deviceId,command.simId,command.to,command.body];}
function mac(json:string,key:Buffer):Buffer{return createHmac('sha256',key).update(prefix+json,'utf8').digest();}

/** Generates text only. Mailbox baseline readiness is enforced by the route/runtime. */
export function generateCommand(snapshot:EmailSnapshot,input:GenerateCommandInput,now:number):GeneratedEmailCommand {
 if(!snapshot.config.enabled||!snapshot.config.smsCommandsEnabled)throw new EmailCommandError('EMAIL_DISABLED');
 if(!scopeValid(snapshot)||!isMailbox(snapshot.config.pop3.mailboxAddress))throw new EmailCommandError('EMAIL_NOT_CONFIGURED');
 const key=keyOf(snapshot);
 if(!input||typeof input!=='object'||Object.keys(input).some(name=>!['deviceId','simId','to','body','requestId','expiresInSec'].includes(name))||!deviceId.test(input.deviceId)||!simId.test(input.simId)||!validBody(input.body)||typeof input.to!=='string'||input.to.length>128||!safeTime(now))return reject();
 const target=normalizeNumber(input.to);if(!target||target.kind!=='e164')return reject();
 const requestId=input.requestId??randomUUID(),seconds=input.expiresInSec??300;
 if(!uuid.test(requestId)||!Number.isInteger(seconds)||seconds<60||seconds>600||!safeTime(now+seconds*1000))return reject();
 const command:EmailCommand={installationId:snapshot.scope.installationId,epoch:snapshot.scope.epoch,keyId:snapshot.scope.keyId,requestId,issuedAt:now,expiresAt:now+seconds*1000,deviceId:input.deviceId,simId:input.simId,to:target.number,body:input.body};
 const json=JSON.stringify(commandArray(command));
 return {requestId,expiresAt:command.expiresAt,to:snapshot.config.pop3.mailboxAddress,subject:'SIP2IM SMS command',body:'SIP2IM-SMS/1\n'+Buffer.from(json,'utf8').toString('base64url')+'\n'+mac(json,key).toString('hex')};
}
/** Untrusted mail is rejected without exposing its body or a parser exception. */
export function verifyCommandMail(snapshot:EmailSnapshot,mail:Buffer,now:number,activatedAt:number):EmailCommand|null {
 try{
  if(!snapshot.config.enabled||!snapshot.config.smsCommandsEnabled||!scopeValid(snapshot)||!safeTime(now)||!safeTime(activatedAt)||activatedAt>now)return null;
  const parsed=parseCommandMail(mail);if(!parsed||parsed.to!==snapshot.config.pop3.mailboxAddress||!snapshot.config.pop3.allowedSenders.includes(parsed.from))return null;
  // A transport may add one final line ending, never arbitrary extra lines/content.
  const body=parsed.body.endsWith('\n')?parsed.body.slice(0,-1):parsed.body;
  const lines=body.split('\n');if(lines.length!==3||lines[0]!=='SIP2IM-SMS/1'||!lines[1]||lines[1].length>20000||!/^[A-Za-z0-9_-]+$/.test(lines[1])||!/^[0-9a-f]{64}$/.test(lines[2]??''))return null;
  const bytes=Buffer.from(lines[1],'base64url');if(bytes.toString('base64url')!==lines[1])return null;
  const json=new TextDecoder('utf-8',{fatal:true}).decode(bytes),array:unknown=JSON.parse(json);
  if(!Array.isArray(array)||array.length!==11||JSON.stringify(array)!==json)return null;
  const [version,installationId,epoch,keyId,requestId,issuedAt,expiresAt,device,sim,to,text]=array;
  if(version!==1||installationId!==snapshot.scope.installationId||epoch!==snapshot.scope.epoch||keyId!==snapshot.scope.keyId||typeof requestId!=='string'||!uuid.test(requestId)||!safeTime(issuedAt)||!safeTime(expiresAt)||issuedAt<activatedAt||issuedAt>now+30000||expiresAt<=now||expiresAt-issuedAt<60000||expiresAt-issuedAt>600000||typeof device!=='string'||!deviceId.test(device)||typeof sim!=='string'||!simId.test(sim)||typeof to!=='string'||to.length>128||!validBody(text))return null;
  const target=normalizeNumber(to);if(!target||target.kind!=='e164'||target.number!==to)return null;
  const expected=mac(json,keyOf(snapshot)),given=Buffer.from(lines[2]!,'hex');if(given.length!==expected.length||!timingSafeEqual(given,expected))return null;
  return {installationId,epoch,keyId,requestId,issuedAt,expiresAt,deviceId:device,simId:sim,to,body:text};
 }catch{return null;}
}
