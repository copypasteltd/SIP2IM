import {describe,it,expect} from 'vitest';
import net from 'node:net';
import tls from 'node:tls';
import type {MailSocketFactory} from '../src/email/wire.js';
// Public synthetic fixture identity; never used outside loopback tests.
const key="-----BEGIN PRIVATE KEY-----\nMIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDrZQ9T6DRtK98q\neUMP18HUGL2O5mq/W6ZYvuNqV5EHtQMSfv5FTThBb3AH7CP/dbRLwsdo1EAWhr7d\nIL4ZCpjAMvYR0rzTIxZfjCDXVp8+eYfu9ar1sd+9sf9EW5DRerW/s4nNvZXu0R1h\nLInvDFUpJZMhhrB0542pnnVlHW3ygkee/TF5ljbx2MQ9kK6RCL0mEi6HHVA/GCfS\np4K8qVnME0p+eZb/xZ8ii7oQCfhM/JWMqgqiHn+2Z2h37tKIY/vS2mm6ONhTiRX7\ndWYqmz6/1Tq4FvUGXbTfs2x8eohjf9CvJwgGEqZUDjQFjV9YQzN5FPESV33ql4cb\n/cVgnupLAgMBAAECggEAUs2eajAk/QAxRQIZ9oE5hA/d4l4oT78AEXi4i6hY8oKY\nnZGBhURIFTCLkqXc9dhkP0A5oCUFlEb67dM+O5XQLM/gYl2koYrWrG6hAM7OPo5G\npGbTqBDVeSebeWLSWvXU6CXSREa77qGtuYiOzsGiVVKL4n+8I6tuWCvO9O44xlSj\n+yYir3X3FPGdfiBQ6iLHAdoATZS9otLOsGk/q5YEW9N7gLiEd4Fis3ycag9DFo+Y\neK5PYEL0TFS5PVneboZu1igHjqLA7yF70eb/vrlwzG14BrzZ00jdkKr1TnyERYMe\nLq6Lh6qupOBr/M0JsaixmbgISJ1HOoM8r3dPieLoBQKBgQD6TUh7B1Y2b4BlrXwX\nlufJZlwc52ChhqZ+L5sw1uuZ88D3ch4scceQy0jV6jfzd1lJVYwtsExoz7CYpHzW\npfLEuoasVTLMyQ1xqGanY129Fht4B7wtAv9CTafW1azeLw344jiLQPdfYKekp9vb\nx2L+EuKFVVflwar+k6XW9Q3t/wKBgQDwwOaL4wbVw1PAJbvXX4oVWZfZ+8KqXHiC\nLJzXApmZVgLEcjxuqy1MWx9KevaGDLb1Q199mvCrvoJ4MAXsACYIdGcFRdxTBcc/\nhg64rH+RSePR2CkSIogp5WKSobmYkges3Hm7MS9wjbQ0dhLDNx/EujDSXvbEmOXK\nZyEw7dRbtQKBgQDDjJdgztWTB7+3MDdvsoz5sseqKTY8W5c9pHHJUU+V4nLSn0xl\niqrQO5F21lrKEmcmPPicRU0c4Y3lYzTI+bNV8SgAATwD89tV/avdgGseq+Pf/aMN\nQ3crVMIYvK0mlHqFBDAK00GwOTIgGKhS5042k4h3hLp8HLc71xxMeP1d/wKBgQCA\nwRlLDKI2Jh0fMM7xktW9L0oHuR3VkFiefY9vaaONnrMiLlnlccRrBnyIj5RSAnDC\nYEKsYPV/VAZgkoZIPZgZg28pIcB/4iI59c7fstkScWrWaf0lBrS9e0CpXLZuQwK5\nzruHgfl1/0K1n8PPBScHRfAgQctFPuP9yAO3MCoW1QKBgQDOVL3Y7aeQYbsWOJ2v\n3tYWhlhiXmtB4bshbSaxH8QbiZHPaErUGQdz+em9EhulOIyzc6mXj/xyAWfO6KnW\nfCxXPWOGUWlGCKXaFfPqphb9IElDpX+f46PQFMbU6nTfsAjaODItYs7ZdUNM7R62\nDufRMnCG+dfL6Sw47Iz+rHgzKw==\n-----END PRIVATE KEY-----";
const cert="-----BEGIN CERTIFICATE-----\nMIIDNzCCAh+gAwIBAgIUOw136WyjSFo8gSRUhtaAoj+tL38wDQYJKoZIhvcNAQEL\nBQAwHDEaMBgGA1UEAwwRbWFpbC5leGFtcGxlLnRlc3QwHhcNMjYxMjAyMjAwNjA5\nWhcNMzYxMTI5MjAwNjA5WjAcMRowGAYDVQQDDBFtYWlsLmV4YW1wbGUudGVzdDCC\nASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAOtlD1PoNG0r3yp5Qw/XwdQY\nvY7mar9bpli+42pXkQe1AxJ+/kVNOEFvcAfsI/91tEvCx2jUQBaGvt0gvhkKmMAy\n9hHSvNMjFl+MINdWnz55h+71qvWx372x/0RbkNF6tb+zic29le7RHWEsie8MVSkl\nkyGGsHTnjamedWUdbfKCR579MXmWNvHYxD2QrpEIvSYSLocdUD8YJ9KngrypWcwT\nSn55lv/FnyKLuhAJ+Ez8lYyqCqIef7ZnaHfu0ohj+9Laabo42FOJFft1ZiqbPr/V\nOrgW9QZdtN+zbHx6iGN/0K8nCAYSplQONAWNX1hDM3kU8RJXfeqXhxv9xWCe6ksC\nAwEAAaNxMG8wHQYDVR0OBBYEFIqV6667qdL1XnJ7UmUlqCK9b2i1MB8GA1UdIwQY\nMBaAFIqV6667qdL1XnJ7UmUlqCK9b2i1MA8GA1UdEwEB/wQFMAMBAf8wHAYDVR0R\nBBUwE4IRbWFpbC5leGFtcGxlLnRlc3QwDQYJKoZIhvcNAQELBQADggEBAGD1jtmR\nTLQlwEfGzo8gL6uRGMwU5KxjgGSkSo6XIK6ekJSjxTtk8Q9XmR76nkQ6ppkkbhYB\nfKny8gWdzyA2XER3tYly1YyGh6NzTRTayDZKbaSefJXkz2ufElM0TbOSCDyxWJr2\nj/mTHRwIj78OCQIWacniFqZ1RbfT6Oc/ry0oV/zgHVk6/6gKSYIakJD7wobeEm9B\nocd1IY2SbRSRiPakRdKQ3W1YZOlMMaf9iJ498BZqaxwQuhBhSkeuJAWPw80xp3gt\nFU6hPAVmZj/KNCjhGHnI6P7sjwbeclPFhvrdqz1pm61wsiSO2rxXWOCdPCn7bxRU\nRe2BE/F+GdU2XVU=\n-----END CERTIFICATE-----";
import {createSmtpTransport,checkSmtp} from '../src/email/smtp.js';
import {MailError} from '../src/email/wire.js';
import type {SmtpOptions} from '../src/email/types.js';
interface FixtureOptions {starttls?:boolean;noStarttls?:boolean;rejectRecipient?:boolean;rejectAuth?:boolean;login?:boolean;afterData?:'drop'|'reject'|'invalid';noQuit?:boolean;hangGreeting?:boolean;badReply?:boolean;badCode?:boolean}
async function fixture(flags:FixtureOptions={}){
 const commands:string[]=[],data:string[]=[];const sockets=new Set<net.Socket>();let connections=0;
 const context=tls.createSecureContext({key,cert,minVersion:'TLSv1.2'});
 const attach=(socket:net.Socket,greeting:boolean,encrypted:boolean)=>{
  sockets.add(socket);socket.on('error',()=>{});let buffer='',inData=false,login=0;
  const onData=(chunk:Buffer)=>{
   buffer+=chunk.toString('ascii');
   if(inData){const end=buffer.indexOf('\r\n.\r\n');if(end<0)return;data.push(buffer.slice(0,end+2));buffer=buffer.slice(end+5);inData=false;if(flags.afterData==='drop'){socket.destroy();return;}socket.write(flags.afterData==='reject'?'550 rejected\r\n':flags.afterData==='invalid'?'invalid\r\n':'250 accepted\r\n');}
   for(;;){const end=buffer.indexOf('\r\n');if(end<0)return;const line=buffer.slice(0,end);buffer=buffer.slice(end+2);
    if(login){commands.push('AUTH credential');if(login===1){login=2;socket.write('334 password\r\n');}else{login=0;socket.write('235 authenticated\r\n');}continue;}
    commands.push(line.startsWith('AUTH PLAIN')?'AUTH PLAIN':line);
    if(line.startsWith('EHLO'))socket.write(flags.badReply?'250-'+ 'x'.repeat(4097)+'\r\n':flags.badCode?'250-hello\r\n251 mismatch\r\n':!encrypted&&flags.starttls&&!flags.noStarttls?'250-fixture\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n':'250-fixture\r\n250 AUTH '+(flags.login?'LOGIN':'PLAIN')+'\r\n');
    else if(line==='STARTTLS'){
     socket.off('data',onData);socket.write('220 ready\r\n',()=>{const secure=new tls.TLSSocket(socket,{isServer:true,secureContext:context});attach(secure,false,true);});return;
    }
    else if(line.startsWith('AUTH PLAIN'))socket.write(flags.rejectAuth?'535 auth failed\r\n':'235 authenticated\r\n');
    else if(line==='AUTH LOGIN'){login=1;socket.write('334 username\r\n');}
    else if(line.startsWith('MAIL FROM'))socket.write('250 sender\r\n');
    else if(line.startsWith('RCPT TO'))socket.write(flags.rejectRecipient&&line.includes('second@')?'550 recipient rejected\r\n':'250 recipient\r\n');
    else if(line==='DATA'){inData=true;socket.write('354 data\r\n');}
    else if(line==='QUIT'){if(flags.noQuit)socket.destroy();else socket.end('221 bye\r\n');}
    else socket.write('500 unknown\r\n');
   }
  };
  socket.on('data',onData);if(greeting&&!flags.hangGreeting)socket.write('220 fixture\r\n');
 };
 const server=flags.starttls?net.createServer(s=>attach(s,true,false)):tls.createServer({key,cert,minVersion:'TLSv1.2'},s=>attach(s,true,true));
 server.on('connection',(s:net.Socket)=>{connections++;sockets.add(s);s.on('error',()=>{});});server.on('tlsClientError',()=>{});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as net.AddressInfo).port;
 const factory:MailSocketFactory={connect:input=>net.connect({...input,host:'127.0.0.1',port} as net.NetConnectOpts),secure:input=>{
  expect(input.rejectUnauthorized).toBe(true);expect(input.minVersion).toBe('TLSv1.2');return tls.connect({...input,...(input.socket?{}:{host:'127.0.0.1',port}),ca:cert});
 }};
 const options:SmtpOptions={host:'mail.example.test',port,security:flags.starttls?'starttls':'tls',username:'fixture-user',password:'fixture-app-password',assertCurrent:()=>{},beforeHandoff:async()=>{},timeoutMs:1500};
 return {commands,data,options,transport:createSmtpTransport(factory),port,connections:()=>connections,close:async()=>{for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
const message={from:'gateway@example.test',to:['owner@example.test','second@example.test'],subject:'合成测试 😀',text:'hello 中文\n.dot\nnext',messageId:'fixture@example.test'};
describe('real loopback SMTP over mandatory verified TLS',()=>{
 it.each([false,true])('supports implicit TLS / mandatory STARTTLS=%s and one durable body handoff',async starttls=>{
  const f=await fixture({starttls});let gate=0;try{const result=await f.transport.sendSmtp({...f.options,beforeHandoff:async()=>{expect(f.commands).toContain('DATA');expect(f.data).toHaveLength(0);gate++;}},message);expect(result).toEqual({outcome:'accepted',reason:'UPSTREAM_ACCEPTED',stage:'settled',dispatched:true});expect(gate).toBe(1);expect(f.data).toHaveLength(1);expect(f.connections()).toBe(1);expect(f.commands.filter(c=>c.startsWith('EHLO'))).toHaveLength(starttls?2:1);expect(Buffer.from(f.data[0]!.split('\r\n\r\n')[1]!.replace(/\r\n/g,''),'base64').toString()).toBe('hello 中文\r\n.dot\r\nnext');}finally{await f.close();}
 });
 it('auth-only check never sends MAIL, DATA or a message',async()=>{const f=await fixture();try{expect(await f.transport.checkSmtp(f.options)).toMatchObject({state:'ready',reason:'READY'});expect(f.commands).toEqual(['EHLO sip2im.invalid','AUTH PLAIN','QUIT']);expect(f.data).toEqual([]);}finally{await f.close();}});
 it('supports LOGIN without sending credentials before TLS upgrade',async()=>{const f=await fixture({starttls:true,login:true});try{expect(await f.transport.checkSmtp(f.options)).toMatchObject({state:'ready'});expect(f.commands.indexOf('STARTTLS')).toBeLessThan(f.commands.indexOf('AUTH LOGIN'));}finally{await f.close();}});
 it('rejects every message when any recipient is rejected, before DATA',async()=>{const f=await fixture({rejectRecipient:true});try{expect(await f.transport.sendSmtp(f.options,message)).toMatchObject({outcome:'rejected',reason:'UPSTREAM_REJECTED',dispatched:false});expect(f.commands).not.toContain('DATA');expect(f.data).toEqual([]);}finally{await f.close();}});
 it('requires STARTTLS and never falls back or authenticates plaintext',async()=>{const f=await fixture({starttls:true,noStarttls:true});try{expect(await f.transport.checkSmtp(f.options)).toMatchObject({state:'tls_failed',reason:'TLS_FAILED'});expect(f.commands).toEqual(['EHLO sip2im.invalid']);}finally{await f.close();}});
 it('rejects bad certificate/identity with no authentication and no production insecure mode',async()=>{const f=await fixture();try{expect(await checkSmtp({...f.options,host:'127.0.0.1'})).toMatchObject({state:'tls_failed',reason:'TLS_FAILED'});expect(await f.transport.checkSmtp({...f.options,host:'wrong.example.test'})).toMatchObject({state:'tls_failed',reason:'TLS_FAILED'});expect(f.commands).toEqual([]);}finally{await f.close();}});
 it('returns fixed auth failure without exposing server or credential text',async()=>{const f=await fixture({rejectAuth:true});try{expect(await f.transport.checkSmtp(f.options)).toMatchObject({state:'auth_failed',reason:'AUTH_FAILED'});expect(f.commands.some(c=>c.includes('fixture-app-password'))).toBe(false);}finally{await f.close();}});
 it.each(['drop','reject','invalid'] as const)('never autoresends after body: %s',async afterData=>{const f=await fixture({afterData});try{expect(await f.transport.sendSmtp(f.options,message)).toMatchObject({outcome:afterData==='reject'?'rejected':'unknown',dispatched:true});expect(f.data).toHaveLength(1);expect(f.connections()).toBe(1);}finally{await f.close();}});
 it('keeps final 250 accepted even if QUIT disconnects',async()=>{const f=await fixture({noQuit:true});try{expect(await f.transport.sendSmtp(f.options,message)).toMatchObject({outcome:'accepted',reason:'UPSTREAM_ACCEPTED'});}finally{await f.close();}});
 it('never writes message when durable gate rejects or config changes after gate',async()=>{const f=await fixture();try{expect(await f.transport.sendSmtp({...f.options,beforeHandoff:async()=>{throw new MailError('COMMIT_UNKNOWN');}},message)).toMatchObject({outcome:'unknown',reason:'COMMIT_UNKNOWN',dispatched:true});expect(f.data).toHaveLength(0);}finally{await f.close();}
  const g=await fixture();let current=true;try{expect(await g.transport.sendSmtp({...g.options,assertCurrent(){if(!current)throw new MailError('CONFIG_CHANGED');},beforeHandoff:async()=>{current=false;}},message)).toMatchObject({outcome:'unknown',reason:'CONFIG_CHANGED'});expect(g.data).toHaveLength(0);}finally{await g.close();}
 });
 it('bounds deadline while gate never completes and closes connection',async()=>{const f=await fixture();try{expect(await f.transport.sendSmtp({...f.options,timeoutMs:100,beforeHandoff:()=>new Promise(()=>{})},message)).toMatchObject({outcome:'unknown',reason:'DEADLINE_EXCEEDED'});expect(f.data).toEqual([]);expect(f.connections()).toBe(1);}finally{await f.close();}});
 it('aborts hanging admission and suppresses invalid local messages before connect',async()=>{const f=await fixture({hangGreeting:true});const abort=new AbortController();try{const flight=f.transport.sendSmtp({...f.options,signal:abort.signal},message);abort.abort(new MailError('CONFIG_CHANGED'));expect(await flight).toMatchObject({outcome:'suppressed',reason:'CONFIG_CHANGED'});expect(await f.transport.sendSmtp(f.options,{...message,from:'bad\r\nDATA'})).toMatchObject({outcome:'suppressed',dispatched:false});expect(f.data).toEqual([]);}finally{await f.close();}});
 it.each([{badReply:true},{badCode:true}])('rejects malformed/oversized replies',async flags=>{const f=await fixture(flags);try{expect(await f.transport.checkSmtp(f.options)).toMatchObject({state:'unavailable',reason:'PROTOCOL_ERROR'});expect(f.commands).toEqual(['EHLO sip2im.invalid']);}finally{await f.close();}});
});
