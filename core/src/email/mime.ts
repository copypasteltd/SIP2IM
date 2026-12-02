import type {ParsedCommandMail,SmtpMessage} from './types.js';
import {isUnicode,MailError} from './wire.js';

export const MAX_MAIL_BYTES=128*1024;
/** Deliberately one ASCII mailbox, never a display name, comment or address list. */
export function isMailbox(value:string):boolean {
 if(typeof value!=='string'||value.length>254||/[^\x21-\x7e]/.test(value))return false;
 const parts=value.split('@');const local=parts[0],domain=parts[1];
 return parts.length===2&&!!local&&local.length<=64&&/^[A-Za-z0-9!#$%&'*+\/=?^_\x60{|}~.-]+$/.test(local)&&!local.startsWith('.')&&!local.endsWith('.')&&!local.includes('..')&&!!domain&&domain.length<=253&&domain.split('.').every(label=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}
function invalid():never {throw new MailError('COMMAND_REJECTED');}
function utf8(bytes:Buffer):string {try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return invalid();}}
function decodeBase64(body:string):Buffer {
 const compact=body.replace(/\r?\n/g,'');
 if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact))return invalid();
 const bytes=Buffer.from(compact,'base64');if(bytes.toString('base64')!==compact)return invalid();return bytes;
}
function quotedPrintable(body:string):Buffer {
 const out:number[]=[];
 for(let i=0;i<body.length;i++){
  const c=body.charCodeAt(i);
  if(c===61){if(body.slice(i+1,i+3)==='\r\n'){i+=2;continue;}if(body[i+1]==='\n'){i++;continue;}const hex=body.slice(i+1,i+3);if(!/^[0-9A-Fa-f]{2}$/.test(hex))return invalid();out.push(parseInt(hex,16));i+=2;}
  else {if(c>127||c<32&&c!==9&&c!==10&&c!==13)return invalid();out.push(c);}
 }
 return Buffer.from(out);
}
/** Narrow MIME profile. No HTML, attachments, forwarded/automatic/list mail. */
export function parseCommandMail(mail:Buffer):ParsedCommandMail|null {
 try{
  if(!Buffer.isBuffer(mail)||mail.length>MAX_MAIL_BYTES||mail.includes(0))return null;
  const raw=mail.toString('latin1');if(/\r(?!\n)/.test(raw))return null;
  const normalized=raw.replace(/\r\n/g,'\n'),boundary=normalized.indexOf('\n\n');
  if(boundary<0||boundary>16384)return null;
  const lines=normalized.slice(0,boundary).split('\n');if(lines.length>100||lines.some(line=>line.length>4096))return null;
  const headers=new Map<string,string>();let name:string|null=null;
  for(const line of lines){
   if(/^[ \t]/.test(line)){
    if(!name)return null;const value=headers.get(name)!+' '+line.trim();if(value.length>8192)return null;headers.set(name,value);continue;
   }
   const match=/^([A-Za-z0-9-]+):[ \t]*([^\x00-\x08\x0a-\x1f\x7f-\xff]*)$/.exec(line);if(!match)return null;
   name=match[1]!.toLowerCase();if(headers.has(name)&&!['received','authentication-results','dkim-signature'].includes(name))return null;headers.set(name,match[2]!.trim());
  }
  for(const key of headers.keys())if(key.startsWith('resent-')||key.startsWith('list-')||key==='content-disposition'||key==='content-id'||key==='content-location'||key==='x-autoreply'||key==='x-autorespond')return null;
  if(headers.has('auto-submitted')&&headers.get('auto-submitted')!.toLowerCase()!=='no')return null;
  if(headers.has('precedence')||headers.has('x-auto-response-suppress'))return null;
  const from=headers.get('from'),to=headers.get('to');if(!from||!to||!isMailbox(from)||!isMailbox(to)||headers.has('cc')||headers.has('bcc'))return null;
  if(headers.has('mime-version')&&headers.get('mime-version')!=='1.0')return null;
  const ct=headers.get('content-type');let charset='us-ascii';
  if(ct!==undefined){const match=/^text\/plain(?:\s*;\s*charset\s*=\s*(?:"(utf-8|us-ascii)"|(utf-8|us-ascii)))?\s*$/i.exec(ct);if(!match)return null;charset=(match[1]??match[2]??'us-ascii').toLowerCase();}
  const body=normalized.slice(boundary+2);const cte=(headers.get('content-transfer-encoding')??'7bit').toLowerCase();let bytes:Buffer;
  if(cte==='base64')bytes=decodeBase64(body);
  else if(cte==='quoted-printable')bytes=quotedPrintable(body);
  else if(cte==='7bit'||cte==='8bit')bytes=Buffer.from(body,'latin1');
  else return null;
  if(bytes.length>MAX_MAIL_BYTES||bytes.includes(0)||(charset==='us-ascii'||cte==='7bit')&&bytes.some(byte=>byte>127))return null;
  const text=utf8(bytes);if(!isUnicode(text)||/\r(?!\n)/.test(text))return null;
  return {from,to,body:text.replace(/\r\n/g,'\n')};
 }catch{return null;}
}
function encodedSubject(subject:string):string {
 if(subject.length<1||subject.length>512||/[\x00-\x1f\x7f]/.test(subject)||!isUnicode(subject))throw new MailError('PROTOCOL_ERROR');
 const chunks:string[]=[];let chunk='';
 for(const char of subject){if(Buffer.byteLength(chunk+char)>42){chunks.push('=?UTF-8?B?'+Buffer.from(chunk).toString('base64')+'?=');chunk='';}chunk+=char;}
 if(chunk)chunks.push('=?UTF-8?B?'+Buffer.from(chunk).toString('base64')+'?=');return chunks.join('\r\n ');
}
export function encodeSmtpMessage(message:SmtpMessage):Buffer {
 if(!message||!isMailbox(message.from)||!Array.isArray(message.to)||message.to.length<1||message.to.length>8||!message.to.every(isMailbox)||typeof message.text!=='string'||!isUnicode(message.text)||message.text.includes('\0')||Buffer.byteLength(message.text)>65536||typeof message.messageId!=='string'||message.messageId.length>254||!/^<?[A-Za-z0-9._-]+@[A-Za-z0-9.-]+>?$/.test(message.messageId)||message.messageId.startsWith('<')!==message.messageId.endsWith('>'))throw new MailError('PROTOCOL_ERROR');
 const id=message.messageId.startsWith('<')?message.messageId:'<'+message.messageId+'>';
 const content=Buffer.from(message.text.replace(/\r\n|\r|\n/g,'\r\n'),'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n')??'';
 const headers=['From: '+message.from,'To: '+message.to.join(',\r\n '),'Subject: '+encodedSubject(message.subject),'Date: '+new Date().toUTCString(),'Message-ID: '+id,'MIME-Version: 1.0','Content-Type: text/plain; charset=utf-8','Content-Transfer-Encoding: base64','Auto-Submitted: auto-generated'];
 return Buffer.from(headers.join('\r\n')+'\r\n\r\n'+content+'\r\n','ascii');
}
export function dotStuff(message:Buffer):Buffer {return Buffer.from(message.toString('ascii').replace(/(^|\r\n)\./g,'$1..'),'ascii');}
