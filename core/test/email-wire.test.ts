import {describe,it,expect} from 'vitest';
import net from 'node:net';
import {PassThrough} from 'node:stream';
import {BoundedLineReader,MailDeadline,MailError,asciiLine,connectMail,mailReason,readBoundedLine,upgradeMail} from '../src/email/wire.js';
import type {MailSocketFactory} from '../src/email/wire.js';
import type tls from 'node:tls';
function stream(){return new PassThrough() as unknown as net.Socket;}
const options={host:'mail.example.test',port:465,security:'tls' as const,assertCurrent:()=>{},timeoutMs:300};
describe('bounded mail line and lifetime',()=>{
 it('reads fragmented CRLF and preserves buffered next lines',async()=>{
  const d=new MailDeadline(options),s=stream(),r=new BoundedLineReader(s,d);
  const first=readBoundedLine(r);s.write('one\r');s.write('\ntwo\r\n');expect((await first).toString()).toBe('one');expect((await readBoundedLine(r)).toString()).toBe('two');r.dispose();d.finish();
 });
 it.each(['bare\n','bad\rinside\r\n','x'.repeat(4097)+'\r\n'])('rejects malformed/oversized protocol lines',async wire=>{
  const d=new MailDeadline(options),s=stream(),r=new BoundedLineReader(s,d);const p=readBoundedLine(r);s.write(wire);await expect(p).rejects.toMatchObject({reason:'PROTOCOL_ERROR'});r.dispose();d.finish();
 });
 it('accepts exactly 4096 bytes and rejects excess buffered flood',async()=>{
  const d=new MailDeadline(options),s=stream(),r=new BoundedLineReader(s,d);const p=readBoundedLine(r);s.write('x'.repeat(4096)+'\r\n');expect((await p).length).toBe(4096);const next=readBoundedLine(r);s.write(Buffer.alloc(192*1024+1));await expect(next).rejects.toMatchObject({reason:'PROTOCOL_ERROR'});r.dispose();d.finish();
 });
 it('bounds total elapsed time, aborts and destroys sockets',async()=>{
  const d=new MailDeadline({...options,timeoutMs:20}),s=stream();d.bind(s);const r=new BoundedLineReader(s,d);await expect(readBoundedLine(r)).rejects.toMatchObject({reason:'DEADLINE_EXCEEDED'});expect(s.destroyed).toBe(true);r.dispose();d.finish();
  const abort=new AbortController(),second=new MailDeadline({...options,signal:abort.signal}),socket=stream();second.bind(socket);const pending=second.wait(new Promise(()=>{}));abort.abort(new MailError('OWNERSHIP_LOST'));await expect(pending).rejects.toMatchObject({reason:'OWNERSHIP_LOST'});expect(socket.destroyed).toBe(true);second.finish();
 });
 it('rechecks ownership and refuses pending plaintext at TLS boundary',async()=>{
  let current=true;const d=new MailDeadline({...options,assertCurrent(){if(!current)throw new MailError('CONFIG_CHANGED');}}),s=stream(),r=new BoundedLineReader(s,d);s.write('injected\r\n');expect(()=>r.detach()).toThrow('PROTOCOL_ERROR');current=false;await expect(readBoundedLine(r)).rejects.toMatchObject({reason:'CONFIG_CHANGED'});r.dispose();d.finish();
 });
 it('never propagates raw errors and rejects non-ASCII control replies',()=>{expect(mailReason(new Error('secret server text'))).toBe('TRANSPORT_ERROR');expect(mailReason({reason:'COMMIT_UNKNOWN'})).toBe('COMMIT_UNKNOWN');expect(()=>asciiLine(Buffer.from([0xff]))).toThrow('PROTOCOL_ERROR');});
 it('enforces verified TLS>=1.2, identity check, SNI, and no plaintext fallback',async()=>{
  let passed:tls.ConnectionOptions|undefined,connects=0;
  const secure=stream() as unknown as tls.TLSSocket;Object.assign(secure,{authorized:true,getProtocol:()=> 'TLSv1.3'});
  const factory:MailSocketFactory={connect(){connects++;return stream();},secure(input){passed=input;queueMicrotask(()=>secure.emit('secureConnect'));return secure;}};
  const d=new MailDeadline(options);expect(await connectMail(options,d,factory)).toBe(secure);expect(connects).toBe(0);expect(passed).toMatchObject({rejectUnauthorized:true,minVersion:'TLSv1.2',servername:'mail.example.test'});expect(passed?.checkServerIdentity?.('mail.example.test',{subjectaltname:'DNS:other.example.test'} as tls.PeerCertificate)).toBeInstanceOf(Error);d.finish();
 });
 it.each([{authorized:false,protocol:'TLSv1.3'},{authorized:true,protocol:'TLSv1.1'}])('rejects unauthorized/old TLS',async ({authorized,protocol})=>{
  const secure=stream() as unknown as tls.TLSSocket;Object.assign(secure,{authorized,getProtocol:()=>protocol});const factory:MailSocketFactory={connect:()=>stream(),secure(){queueMicrotask(()=>secure.emit('secureConnect'));return secure;}};
  const d=new MailDeadline(options);await expect(upgradeMail(options,d,undefined,factory)).rejects.toMatchObject({reason:'TLS_FAILED'});expect(secure.destroyed).toBe(true);d.finish();
 });
});
