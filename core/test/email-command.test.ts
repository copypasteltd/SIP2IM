import {describe,it,expect} from 'vitest';
import {createHmac} from 'node:crypto';
import {generateCommand,verifyCommandMail} from '../src/email/command.js';
import {defaultEmailConfig} from '../src/email/types.js';
import type {EmailSnapshot} from '../src/email/types.js';
const now=1800000000000;
function snapshot():EmailSnapshot {const config=defaultEmailConfig();config.enabled=true;config.smsCommandsEnabled=true;config.pop3.mailboxAddress='commands@example.test';config.pop3.allowedSenders=['owner@example.test'];return {config,scope:{installationId:'install_fixture',epoch:'epoch_fixture',keyId:'key_fixture',revision:1},secrets:{smtpPassword:null,pop3Password:null,commandKey:Buffer.alloc(32,5).toString('base64url')}};}
const input={deviceId:'dev_fixture',simId:'sim_fixture',to:'13800138000',body:'Synthetic 短信 😀\nsecond line',requestId:'12345678-1234-4234-8234-123456789abc'};
function mail(body:string,headers=''):Buffer{return Buffer.from('From: owner@example.test\r\nTo: commands@example.test\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n'+headers+'\r\n'+body.replace(/\n/g,'\r\n'),'utf8');}
function signed(array:unknown[],s=snapshot(),json=JSON.stringify(array)):string{return 'SIP2IM-SMS/1\n'+Buffer.from(json).toString('base64url')+'\n'+createHmac('sha256',Buffer.from(s.secrets.commandKey!,'base64url')).update('sip2im-email-sms-v1\n'+json).digest('hex');}
function arrayOf(body:string):unknown[]{return JSON.parse(Buffer.from(body.split('\n')[1]!,'base64url').toString());}
describe('strict email command envelope',()=>{
 it('generates exact canonical 11 fields and verifies bound target without sending',()=>{
  const s=snapshot(),g=generateCommand(s,input,now);const array=arrayOf(g.body);
  expect(array).toEqual([1,'install_fixture','epoch_fixture','key_fixture',input.requestId,now,now+300000,input.deviceId,input.simId,'+8613800138000',input.body]);
  expect(g).toMatchObject({to:'commands@example.test',subject:'SIP2IM SMS command',expiresAt:now+300000});
  expect(verifyCommandMail(s,mail(g.body+'\n'),now,now-1)).toMatchObject({deviceId:input.deviceId,to:'+8613800138000',body:input.body});
 });
 it('roundtrips diverse valid Unicode bodies with exact bytes preserved',()=>{
  const s=snapshot();for(let i=0;i<80;i++){const body=['中文','😀','line\nnext','é','<>"&\t','\r\n'][i%6]!.repeat(i+1);const g=generateCommand(s,{...input,body},now);expect(verifyCommandMail(s,mail(g.body),now,now)?.body).toBe(body);}
 });
 it.each(['110','112','119','120','122','999','12345','+12025550100','+85366112233'])('rejects emergency, short or unsupported target %s',to=>{expect(()=>generateCommand(snapshot(),{...input,to},now)).toThrow('EMAIL_COMMAND_REJECTED');});
 it.each(['','\ud800','\udfff','bad\0body','x'.repeat(1001)])('rejects invalid body',body=>{expect(()=>generateCommand(snapshot(),{...input,body},now)).toThrow('EMAIL_COMMAND_REJECTED');});
 it('is disabled by default and never echoes secrets',()=>{const s=snapshot();s.config.enabled=false;expect(()=>generateCommand(s,input,now)).toThrow('EMAIL_DISABLED');s.config.enabled=true;s.secrets.commandKey='not-a-key';expect(()=>generateCommand(s,input,now)).toThrow('EMAIL_NOT_CONFIGURED');});
 it.each([59,601,1.5,NaN])('rejects out-of-contract expiry %s',expiresInSec=>expect(()=>generateCommand(snapshot(),{...input,expiresInSec},now)).toThrow('EMAIL_COMMAND_REJECTED'));
 it.each(['bad','DEV_fixture','dev_'+'.'.repeat(10),'dev_'+ 'x'.repeat(125)])('rejects invalid device IDs %s',deviceId=>expect(()=>generateCommand(snapshot(),{...input,deviceId},now)).toThrow('EMAIL_COMMAND_REJECTED'));
 it('rejects extra input fields and invalid request UUID',()=>{expect(()=>generateCommand(snapshot(),{...input,extra:true} as typeof input,now)).toThrow();expect(()=>generateCommand(snapshot(),{...input,requestId:'not-uuid'},now)).toThrow();});
 it('rejects wrong sender, To, scope, disabled, epoch and baseline/future/expired commands',()=>{
  const s=snapshot(),g=generateCommand(s,input,now),m=mail(g.body);
  expect(verifyCommandMail(s,Buffer.from(m.toString().replace('owner@','spoof@')),now,now)).toBeNull();
  expect(verifyCommandMail(s,Buffer.from(m.toString().replace('To: commands@','To: other@')),now,now)).toBeNull();
  const retired=snapshot();retired.scope.epoch='new_epoch';expect(verifyCommandMail(retired,m,now,now)).toBeNull();
  expect(verifyCommandMail(s,m,now,now+1)).toBeNull();expect(verifyCommandMail(s,m,now-30001,now-60000)).toBeNull();expect(verifyCommandMail(s,m,g.expiresAt,now)).toBeNull();
 });
 it('rejects tampering at every signed field and invalid array shape',()=>{
  const s=snapshot(),g=generateCommand(s,input,now),original=arrayOf(g.body);
  for(let i=0;i<11;i++){const array=[...original];array[i]=typeof array[i]==='number'?Number(array[i])+1:String(array[i])+'x';const altered='SIP2IM-SMS/1\n'+Buffer.from(JSON.stringify(array)).toString('base64url')+'\n'+g.body.split('\n')[2];expect(verifyCommandMail(s,mail(altered),now,now)).toBeNull();}
  expect(verifyCommandMail(s,mail(signed([...original,'extra'])),now,now)).toBeNull();
  expect(verifyCommandMail(s,mail(signed(original,s,' '+JSON.stringify(original))),now,now)).toBeNull();
 });
 it('rejects noncanonical numbers, wrong time windows and nonnormalized targets even when signed',()=>{
  const s=snapshot(),g=generateCommand(s,input,now),a=arrayOf(g.body);
  for(const [index,value] of [[5,now-1],[5,now+30001],[6,now+59999],[6,now+600001],[9,'13800138000'],[4,'not-a-uuid'],[10,'\ud800']] as [number,unknown][]){const next=[...a];next[index]=value;expect(verifyCommandMail(s,mail(signed(next)),now,now)).toBeNull();}
 });
 it('rejects extra envelope lines, noncanonical base64 and malformed JSON',()=>{const s=snapshot(),g=generateCommand(s,input,now);for(const bad of [g.body+'\n\n',g.body.replace('\n','\nextra\n'),g.body.replace(/.$/,'Z'),'SIP2IM-SMS/1\ne30\n'+'0'.repeat(64)])expect(verifyCommandMail(s,mail(bad),now,now)).toBeNull();});
});
