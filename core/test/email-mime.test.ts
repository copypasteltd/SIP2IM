import {describe,it,expect} from 'vitest';
import {dotStuff,encodeSmtpMessage,isMailbox,parseCommandMail} from '../src/email/mime.js';
const envelope='From: owner@example.test\r\nTo: commands@example.test\r\n';
const mail=(headers:string,body='hello')=>Buffer.from(envelope+headers+'\r\n'+body,'utf8');
describe('bounded single plaintext MIME',()=>{
 it('accepts ASCII default, UTF8 base64, 8bit and strict quoted-printable',()=>{
  expect(parseCommandMail(mail(''))?.body).toBe('hello');
  expect(parseCommandMail(mail('Content-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\n',Buffer.from('你好😀').toString('base64')))?.body).toBe('你好😀');
  expect(parseCommandMail(mail('Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n','=E4=BD=A0=E5=A5=BD=\r\n!'))?.body).toBe('你好!');
  expect(parseCommandMail(mail('Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n','你好'))?.body).toBe('你好');
 });
 it('allows folded known headers and repeated transit headers but no duplicated authoritative headers',()=>{
  expect(parseCommandMail(mail('Received: one\r\nReceived: two\r\nContent-Type: text/plain;\r\n charset=utf-8\r\n'))).not.toBeNull();
  for(const header of ['From: owner@example.test','To: commands@example.test','Content-Type: text/plain','Content-Transfer-Encoding: 7bit']){
   const extra=header.startsWith('Content-')?header+'\r\n'+header+'\r\n':header+'\r\n';expect(parseCommandMail(mail(extra))).toBeNull();
  }
 });
 it.each(['Content-Type: multipart/mixed; boundary=a','Content-Type: text/html','Content-Type: text/plain; charset=latin1','Content-Type: text/plain; name=a','Content-Disposition: attachment','Content-Disposition: inline','List-Id: test','List-Post: mailto:list@example.test','Auto-Submitted: auto-replied','Precedence: bulk','Resent-From: owner@example.test','X-Autoreply: yes','Content-Transfer-Encoding: binary'])('rejects unsupported or automatic content %s',header=>{expect(parseCommandMail(mail(header+'\r\n'))).toBeNull();});
 it('rejects bad addresses, headers, control bytes and invalid Unicode encoding',()=>{
  for(const address of ['Owner <owner@example.test>','owner@example.test,other@example.test','owner(comment)@example.test','owner@example.test\r\nBcc: x@example.test'])expect(parseCommandMail(Buffer.from('From: '+address+'\r\nTo: commands@example.test\r\n\r\nhello'))).toBeNull();
  expect(parseCommandMail(Buffer.from(envelope+'\r\n\0'))).toBeNull();expect(parseCommandMail(Buffer.concat([mail('Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n',''),Buffer.from([0xc0,0xaf])]))).toBeNull();
  expect(parseCommandMail(mail('','中文'))).toBeNull();expect(parseCommandMail(Buffer.alloc(128*1024+1))).toBeNull();
 });
 it.each(['%%%%','Zg','Zh==','Zg== garbage','Zg==='])('rejects noncanonical base64 %s',body=>expect(parseCommandMail(mail('Content-Transfer-Encoding: base64\r\n',body))).toBeNull());
 it.each(['=','x=GG','=0','=00'])('rejects malformed quoted printable %s',body=>expect(parseCommandMail(mail('Content-Transfer-Encoding: quoted-printable\r\n',body))).toBeNull());
 it('rejects duplicate exact JSON body headers, oversized header sections and lone CR',()=>{expect(parseCommandMail(mail('X-Thing: '+ 'a'.repeat(17000)+'\r\n'))).toBeNull();expect(parseCommandMail(mail('','x\ry'))).toBeNull();});
});
describe('safe outbound MIME',()=>{
 const message={from:'gateway@example.test',to:['owner@example.test'],subject:'新短信 😀',text:'中文\n.body\n..more',messageId:'fixture@example.test'};
 it('emits only ASCII, folded UTF8 encoded words and base64 text, with no SMTPUTF8 need',()=>{
  const bytes=encodeSmtpMessage(message),wire=bytes.toString('ascii');expect(bytes.every(byte=>byte<128)).toBe(true);expect(wire).toContain('Subject: =?UTF-8?B?');expect(wire).toContain('Content-Transfer-Encoding: base64');expect(Buffer.from(wire.split('\r\n\r\n')[1]!.replace(/\r\n/g,''),'base64').toString()).toBe('中文\r\n.body\r\n..more');
 });
 it('dot-stuffs start-of-line only',()=>expect(dotStuff(Buffer.from('.one\r\n..two\r\nthree.dot\r\n')).toString()).toBe('..one\r\n...two\r\nthree.dot\r\n'));
 it('rejects envelope/header injection and unpaired surrogates',()=>{
  for(const override of [{from:'x@example.test\r\nRCPT TO:<y@example.test>'},{to:['x@example.test, y@example.test']},{subject:'ok\r\nBcc: y@example.test'},{messageId:'x\r\n.@example.test'},{text:'\ud800'}])expect(()=>encodeSmtpMessage({...message,...override})).toThrow();
 });
 it('accepts only bounded ASCII mailboxes',()=>{expect(isMailbox('owner+tag@example.test')).toBe(true);for(const bad of ['a@-x.test','a..b@x.test','.a@x.test','a.@x.test','ä@x.test','x y@example.test','a@x..test','a@x/test'])expect(isMailbox(bad)).toBe(false);});
});
