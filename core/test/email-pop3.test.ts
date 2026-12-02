import {describe,it,expect} from 'vitest';
import net from 'node:net';
import tls from 'node:tls';
import type {MailSocketFactory} from '../src/email/wire.js';
// Public synthetic fixture identity; never used outside loopback tests.
const key="-----BEGIN PRIVATE KEY-----\nMIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDrZQ9T6DRtK98q\neUMP18HUGL2O5mq/W6ZYvuNqV5EHtQMSfv5FTThBb3AH7CP/dbRLwsdo1EAWhr7d\nIL4ZCpjAMvYR0rzTIxZfjCDXVp8+eYfu9ar1sd+9sf9EW5DRerW/s4nNvZXu0R1h\nLInvDFUpJZMhhrB0542pnnVlHW3ygkee/TF5ljbx2MQ9kK6RCL0mEi6HHVA/GCfS\np4K8qVnME0p+eZb/xZ8ii7oQCfhM/JWMqgqiHn+2Z2h37tKIY/vS2mm6ONhTiRX7\ndWYqmz6/1Tq4FvUGXbTfs2x8eohjf9CvJwgGEqZUDjQFjV9YQzN5FPESV33ql4cb\n/cVgnupLAgMBAAECggEAUs2eajAk/QAxRQIZ9oE5hA/d4l4oT78AEXi4i6hY8oKY\nnZGBhURIFTCLkqXc9dhkP0A5oCUFlEb67dM+O5XQLM/gYl2koYrWrG6hAM7OPo5G\npGbTqBDVeSebeWLSWvXU6CXSREa77qGtuYiOzsGiVVKL4n+8I6tuWCvO9O44xlSj\n+yYir3X3FPGdfiBQ6iLHAdoATZS9otLOsGk/q5YEW9N7gLiEd4Fis3ycag9DFo+Y\neK5PYEL0TFS5PVneboZu1igHjqLA7yF70eb/vrlwzG14BrzZ00jdkKr1TnyERYMe\nLq6Lh6qupOBr/M0JsaixmbgISJ1HOoM8r3dPieLoBQKBgQD6TUh7B1Y2b4BlrXwX\nlufJZlwc52ChhqZ+L5sw1uuZ88D3ch4scceQy0jV6jfzd1lJVYwtsExoz7CYpHzW\npfLEuoasVTLMyQ1xqGanY129Fht4B7wtAv9CTafW1azeLw344jiLQPdfYKekp9vb\nx2L+EuKFVVflwar+k6XW9Q3t/wKBgQDwwOaL4wbVw1PAJbvXX4oVWZfZ+8KqXHiC\nLJzXApmZVgLEcjxuqy1MWx9KevaGDLb1Q199mvCrvoJ4MAXsACYIdGcFRdxTBcc/\nhg64rH+RSePR2CkSIogp5WKSobmYkges3Hm7MS9wjbQ0dhLDNx/EujDSXvbEmOXK\nZyEw7dRbtQKBgQDDjJdgztWTB7+3MDdvsoz5sseqKTY8W5c9pHHJUU+V4nLSn0xl\niqrQO5F21lrKEmcmPPicRU0c4Y3lYzTI+bNV8SgAATwD89tV/avdgGseq+Pf/aMN\nQ3crVMIYvK0mlHqFBDAK00GwOTIgGKhS5042k4h3hLp8HLc71xxMeP1d/wKBgQCA\nwRlLDKI2Jh0fMM7xktW9L0oHuR3VkFiefY9vaaONnrMiLlnlccRrBnyIj5RSAnDC\nYEKsYPV/VAZgkoZIPZgZg28pIcB/4iI59c7fstkScWrWaf0lBrS9e0CpXLZuQwK5\nzruHgfl1/0K1n8PPBScHRfAgQctFPuP9yAO3MCoW1QKBgQDOVL3Y7aeQYbsWOJ2v\n3tYWhlhiXmtB4bshbSaxH8QbiZHPaErUGQdz+em9EhulOIyzc6mXj/xyAWfO6KnW\nfCxXPWOGUWlGCKXaFfPqphb9IElDpX+f46PQFMbU6nTfsAjaODItYs7ZdUNM7R62\nDufRMnCG+dfL6Sw47Iz+rHgzKw==\n-----END PRIVATE KEY-----";
const cert="-----BEGIN CERTIFICATE-----\nMIIDNzCCAh+gAwIBAgIUOw136WyjSFo8gSRUhtaAoj+tL38wDQYJKoZIhvcNAQEL\nBQAwHDEaMBgGA1UEAwwRbWFpbC5leGFtcGxlLnRlc3QwHhcNMjYxMjAyMjAwNjA5\nWhcNMzYxMTI5MjAwNjA5WjAcMRowGAYDVQQDDBFtYWlsLmV4YW1wbGUudGVzdDCC\nASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAOtlD1PoNG0r3yp5Qw/XwdQY\nvY7mar9bpli+42pXkQe1AxJ+/kVNOEFvcAfsI/91tEvCx2jUQBaGvt0gvhkKmMAy\n9hHSvNMjFl+MINdWnz55h+71qvWx372x/0RbkNF6tb+zic29le7RHWEsie8MVSkl\nkyGGsHTnjamedWUdbfKCR579MXmWNvHYxD2QrpEIvSYSLocdUD8YJ9KngrypWcwT\nSn55lv/FnyKLuhAJ+Ez8lYyqCqIef7ZnaHfu0ohj+9Laabo42FOJFft1ZiqbPr/V\nOrgW9QZdtN+zbHx6iGN/0K8nCAYSplQONAWNX1hDM3kU8RJXfeqXhxv9xWCe6ksC\nAwEAAaNxMG8wHQYDVR0OBBYEFIqV6667qdL1XnJ7UmUlqCK9b2i1MB8GA1UdIwQY\nMBaAFIqV6667qdL1XnJ7UmUlqCK9b2i1MA8GA1UdEwEB/wQFMAMBAf8wHAYDVR0R\nBBUwE4IRbWFpbC5leGFtcGxlLnRlc3QwDQYJKoZIhvcNAQELBQADggEBAGD1jtmR\nTLQlwEfGzo8gL6uRGMwU5KxjgGSkSo6XIK6ekJSjxTtk8Q9XmR76nkQ6ppkkbhYB\nfKny8gWdzyA2XER3tYly1YyGh6NzTRTayDZKbaSefJXkz2ufElM0TbOSCDyxWJr2\nj/mTHRwIj78OCQIWacniFqZ1RbfT6Oc/ry0oV/zgHVk6/6gKSYIakJD7wobeEm9B\nocd1IY2SbRSRiPakRdKQ3W1YZOlMMaf9iJ498BZqaxwQuhBhSkeuJAWPw80xp3gt\nFU6hPAVmZj/KNCjhGHnI6P7sjwbeclPFhvrdqz1pm61wsiSO2rxXWOCdPCn7bxRU\nRe2BE/F+GdU2XVU=\n-----END CERTIFICATE-----";
import {createPop3Transport,openPop3} from '../src/email/pop3.js';
import {MailError} from '../src/email/wire.js';
import {generateCommand,verifyCommandMail} from '../src/email/command.js';
import {defaultEmailConfig} from '../src/email/types.js';
import type {Pop3Options,EmailSnapshot} from '../src/email/types.js';
interface FixtureOptions {starttls?:boolean;noStarttls?:boolean;noUidl?:boolean;rejectAuth?:boolean;uidl?:string[];sizes?:string[];body?:string;hang?:'greeting'|'uidl';dropRetrieve?:boolean;rawBody?:string}
async function fixture(flags:FixtureOptions={}){
 const commands:string[]=[],sockets=new Set<net.Socket>();let connections=0;
 const context=tls.createSecureContext({key,cert,minVersion:'TLSv1.2'});
 const attach=(socket:net.Socket,greeting:boolean,encrypted:boolean)=>{
  sockets.add(socket);socket.on('error',()=>{});let buffer='';
  const onData=(chunk:Buffer)=>{
   buffer+=chunk.toString('ascii');for(;;){const end=buffer.indexOf('\r\n');if(end<0)return;const line=buffer.slice(0,end);buffer=buffer.slice(end+2);commands.push(line.startsWith('PASS ')?'PASS credential':line);
    if(line==='CAPA')socket.write('+OK capabilities\r\n'+(!encrypted&&flags.starttls&&!flags.noStarttls?'STLS\r\n':'')+(flags.noUidl?'':'UIDL\r\n')+'USER\r\n.\r\n');
    else if(line==='STLS'){
     socket.off('data',onData);socket.write('+OK upgrade\r\n',()=>{const secure=new tls.TLSSocket(socket,{isServer:true,secureContext:context});attach(secure,false,true);});return;
    }
    else if(line.startsWith('USER '))socket.write('+OK user\r\n');
    else if(line.startsWith('PASS '))socket.write(flags.rejectAuth?'-ERR auth failed\r\n':'+OK pass\r\n');
    else if(line==='UIDL'){if(flags.hang!=='uidl')socket.write('+OK uidl\r\n'+(flags.uidl??['1 uid-fixture']).map(row=>row+'\r\n').join('')+'.\r\n');}
    else if(line==='LIST')socket.write('+OK list\r\n'+(flags.sizes??['1 '+Buffer.byteLength(flags.body??'.hello\r\nworld\r\n')]).map(row=>row+'\r\n').join('')+'.\r\n');
    else if(line.startsWith('RETR ')){
     if(flags.dropRetrieve){socket.write('+OK message\r\npartial\r\n');socket.destroy();return;}
     socket.write('+OK message\r\n'+(flags.rawBody??(flags.body??'.hello\r\nworld\r\n').replace(/(^|\r\n)\./g,'$1..'))+'.\r\n');
    }
    else if(line==='QUIT')socket.end('+OK bye\r\n');else socket.write('-ERR unsupported\r\n');
   }
  };
  socket.on('data',onData);if(greeting&&flags.hang!=='greeting')socket.write('+OK fixture\r\n');
 };
 const server=flags.starttls?net.createServer(s=>attach(s,true,false)):tls.createServer({key,cert,minVersion:'TLSv1.2'},s=>attach(s,true,true));
 server.on('connection',(s:net.Socket)=>{connections++;sockets.add(s);s.on('error',()=>{});});server.on('tlsClientError',()=>{});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as net.AddressInfo).port;
 const factory:MailSocketFactory={connect:input=>net.connect({...input,host:'127.0.0.1',port} as net.NetConnectOpts),secure:input=>{
  expect(input.rejectUnauthorized).toBe(true);expect(input.minVersion).toBe('TLSv1.2');return tls.connect({...input,...(input.socket?{}:{host:'127.0.0.1',port}),ca:cert});
 }};
 const options:Pop3Options={host:'mail.example.test',port,security:flags.starttls?'starttls':'tls',username:'fixture-user',password:'fixture-app-password',assertCurrent:()=>{},timeoutMs:1500};
 return {commands,options,transport:createPop3Transport(factory),connections:()=>connections,close:async()=>{for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
describe('real TLS loopback nonmutating bounded POP3',()=>{
 it.each([false,true])('authenticates after implicit TLS/mandatory STLS=%s and retrieves dot-unstuffed mail',async starttls=>{
  const f=await fixture({starttls});try{const session=await f.transport.openPop3(f.options);expect(await session.list()).toEqual([{number:1,uidl:'uid-fixture',size:15}]);expect((await session.retrieve(1)).toString()).toBe('.hello\r\nworld\r\n');await session.close();await session.close();expect(f.commands.filter(c=>c==='RETR 1')).toHaveLength(1);expect(f.connections()).toBe(1);expect(f.commands.some(c=>/^(DELE|RSET)/.test(c))).toBe(false);if(starttls)expect(f.commands.indexOf('STLS')).toBeLessThan(f.commands.indexOf('USER fixture-user'));}finally{await f.close();}
 });
 it('list/check path does not RETR, DELE or RSET',async()=>{const f=await fixture();try{const s=await f.transport.openPop3(f.options);await s.list();await s.close();expect(f.commands).toEqual(['CAPA','USER fixture-user','PASS credential','UIDL','LIST','QUIT']);}finally{await f.close();}});
 it('supports an empty complete inventory',async()=>{const f=await fixture({uidl:[],sizes:[]});try{const s=await f.transport.openPop3(f.options);expect(await s.list()).toEqual([]);await s.close();}finally{await f.close();}});
 it('requires UIDL and mandatory STLS with no plaintext auth fallback',async()=>{
  for(const flags of [{noUidl:true},{starttls:true,noStarttls:true}]){const f=await fixture(flags);try{await expect(f.transport.openPop3(f.options)).rejects.toMatchObject({reason:flags.noUidl?'UIDL_REQUIRED':'TLS_FAILED'});expect(f.commands).toEqual(['CAPA']);}finally{await f.close();}}
 });
 it('rejects auth with fixed reason and no raw credential logging',async()=>{const f=await fixture({rejectAuth:true});try{await expect(f.transport.openPop3(f.options)).rejects.toMatchObject({reason:'AUTH_FAILED'});expect(f.commands.some(c=>c.includes('fixture-app-password'))).toBe(false);}finally{await f.close();}});
 it('rejects real untrusted/mismatched TLS identities',async()=>{const f=await fixture();try{await expect(openPop3({...f.options,host:'127.0.0.1'})).rejects.toMatchObject({reason:'TLS_FAILED'});await expect(f.transport.openPop3({...f.options,host:'wrong.example.test'})).rejects.toMatchObject({reason:'TLS_FAILED'});expect(f.commands).toEqual([]);}finally{await f.close();}});
 it.each([
  {uidl:['1 duplicate','2 duplicate'],sizes:['1 1','2 1']},
  {uidl:['1 first','1 second'],sizes:['1 1']},
  {uidl:['0 bad'],sizes:['1 1']},
  {uidl:['1 '+ 'x'.repeat(71)],sizes:['1 1']},
  {uidl:['1 bad value'],sizes:['1 1']},
  {uidl:['1 good'],sizes:[]},
  {uidl:['1 good'],sizes:['1 1','1 1']},
  {uidl:['1 good'],sizes:['2 1']}
 ])('rejects invalid/duplicate UIDL and inconsistent LIST',async flags=>{const f=await fixture(flags);try{const s=await f.transport.openPop3(f.options);await expect(s.list()).rejects.toMatchObject({reason:'MAILBOX_INVALID'});expect(f.commands.some(c=>c.startsWith('RETR'))).toBe(false);await s.close();}finally{await f.close();}});
 it('accepts exactly 2048 unique UIDLs but refuses a 2049th without eviction',async()=>{
  for(const count of [2048,2049]){const f=await fixture({uidl:Array.from({length:count},(_,i)=>(i+1)+' uid-'+i),sizes:Array.from({length:count},(_,i)=>(i+1)+' 1')});try{const s=await f.transport.openPop3(f.options);if(count===2048)expect(await s.list()).toHaveLength(2048);else await expect(s.list()).rejects.toMatchObject({reason:'MAILBOX_LIMIT'});await s.close();}finally{await f.close();}}
 });
 it('checks LIST message size before retrieval and bounds actual RETR independently',async()=>{
  const f=await fixture({sizes:['1 131073']});try{const s=await f.transport.openPop3(f.options);await expect(s.list()).rejects.toMatchObject({reason:'MAILBOX_LIMIT'});expect(f.commands).not.toContain('RETR 1');}finally{await f.close();}
  const g=await fixture({body:'x'.repeat(131071)+'\r\n',sizes:['1 1']});try{const s=await g.transport.openPop3(g.options);await s.list();await expect(s.retrieve(1)).rejects.toMatchObject({reason:'MAILBOX_LIMIT'});}finally{await g.close();}
 });
 it('accepts exact 128KiB message bytes',async()=>{const body='x'.repeat(131070)+'\r\n',f=await fixture({body});try{const s=await f.transport.openPop3(f.options);await s.list();expect((await s.retrieve(1)).length).toBe(131072);await s.close();}finally{await f.close();}});
 it('roundtrips a maximal signed CJK body through an over-4096-byte MIME8bit bodyline',async()=>{
  const config=defaultEmailConfig();config.enabled=true;config.smsCommandsEnabled=true;config.pop3.mailboxAddress='commands@example.test';config.pop3.allowedSenders=['owner@example.test'];
  const snapshot:EmailSnapshot={config,scope:{installationId:'install_fixture',epoch:'epoch_fixture',keyId:'key_fixture',revision:1},secrets:{smtpPassword:null,pop3Password:null,commandKey:Buffer.alloc(32,7).toString('base64url')}};
  const now=1800000000000,body='汉'.repeat(1000),g=generateCommand(snapshot,{deviceId:'dev_fixture',simId:'sim_fixture',to:'13800138000',body},now);
  expect(g.body.split('\n')[1]!.length).toBeGreaterThan(4096);
  const content='From: owner@example.test\r\nTo: commands@example.test\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n'+g.body.replace(/\n/g,'\r\n')+'\r\n',f=await fixture({body:content});
  try{const s=await f.transport.openPop3(f.options);await s.list();expect(verifyCommandMail(snapshot,await s.retrieve(1),now,now)?.body).toBe(body);await s.close();}finally{await f.close();}
 });
 it('refuses unlisted targets, malformed dot stuffing and truncated retrieve without retries',async()=>{
  const f=await fixture();try{const s=await f.transport.openPop3(f.options);await expect(s.retrieve(1)).rejects.toMatchObject({reason:'MAILBOX_INVALID'});expect(f.commands).not.toContain('RETR 1');}finally{await f.close();}
  for(const flags of [{rawBody:'.bad\r\n'},{dropRetrieve:true}]){const g=await fixture(flags);try{const s=await g.transport.openPop3(g.options);await s.list();await expect(s.retrieve(1)).rejects.toMatchObject({reason:flags.rawBody?'PROTOCOL_ERROR':'TRANSPORT_ERROR'});expect(g.connections()).toBe(1);}finally{await g.close();}}
 });
 it('honors one total deadline and abort/config fencing across open/list/retrieve',async()=>{
  const f=await fixture({hang:'greeting'});try{await expect(f.transport.openPop3({...f.options,timeoutMs:30})).rejects.toMatchObject({reason:'DEADLINE_EXCEEDED'});}finally{await f.close();}
  const g=await fixture({hang:'uidl'}),abort=new AbortController();try{const s=await g.transport.openPop3({...g.options,signal:abort.signal});const listing=s.list();abort.abort(new MailError('CONFIG_CHANGED'));await expect(listing).rejects.toMatchObject({reason:'CONFIG_CHANGED'});await s.close();}finally{await g.close();}
 });
});
