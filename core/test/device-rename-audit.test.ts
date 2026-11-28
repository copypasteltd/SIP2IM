import { createHash } from 'node:crypto';
import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import { createDeviceAdminOperations } from '../src/devices/admin-operations.js';
import { DeviceAdminRepository } from '../src/devices/admin-repo.js';
import { registerAudit } from '../src/http/audit.js';
import { createServer } from '../src/http/server.js';

const id='dev_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const simId='sim_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const oldName='fixture original name';
const name='fixture replacement name';
const token='fixture-rename-session';
const actor='fixture-admin';
const hash=createHash('sha256').update(token).digest();
const ip='127.0.0.1';
const url='/api/devices/'+id;
const initial={id,name:oldName,enabled:true,online:true,callEnabled:false,defaultSimId:null as string|null,model:'fixture-model'};
const renameCases=[
  { kind:'conditional', path:url+'/name', body:{name,expectedName:oldName}, fields:['name'] },
  { kind:'generic', path:url, body:{name}, fields:['name'] },
  { kind:'mixed', path:url, body:{name,enabled:false,callEnabled:true,defaultSimId:simId,
    actor:'untrusted actor',number:'+12025550100',token:'untrusted token'},fields:['callEnabled','defaultSimId','enabled','name'] },
] as const;

type Device=typeof initial;
type Options={auditFailure?:'reject'|'empty';session?:'missing'|'expired';device?:'missing'|'revoked';simRetired?:boolean;lostCommitReply?:boolean};
function fixture(options:Options={}) {
  let persisted={...initial};
  let persistedAudits:unknown[][]=[];
  let staged:{device:Device;audits:unknown[][]}|null=null;
  const result=(rows:unknown[]=[],rowCount=rows.length,command='SELECT')=>({rows,rowCount,command});
  const genericWrite=(device:Device,args:unknown[])=>{
    expect(args[0]).toBe(id);
    if(options.device || (args[4]===true && args[5]!==null && options.simRetired))return result();
    if(typeof args[1]==='string')device.name=args[1];
    if(typeof args[2]==='boolean')device.enabled=args[2];
    if(args[2]===false)device.online=false;
    if(typeof args[3]==='boolean')device.callEnabled=args[3];
    if(args[4]===true)device.defaultSimId=args[5] as string|null;
    return result([],1);
  };
  const query=vi.fn(async (sql:string,args:unknown[]=[])=>{
    if(sql==='BEGIN'){staged={device:{...persisted},audits:[]};return result([],0,sql);}
    if(sql==='ROLLBACK'){staged=null;return result([],0,sql);}
    if(!staged)throw new Error('Fixture write outside transaction');
    if(sql==='COMMIT'){
      persisted=staged.device;persistedAudits.push(...staged.audits);staged=null;
      if(options.lostCommitReply)throw new Error('fixture COMMIT reply lost');
      return result([],0,sql);
    }
    if(sql==='SET TRANSACTION ISOLATION LEVEL READ COMMITTED')return result([],0,'SET');
    if(sql.includes('FROM device WHERE')){
      expect(sql).toContain('revoked_at IS NULL FOR UPDATE');
      expect(args).toEqual([id]);
      return options.device?result():result([{id,name:staged.device.name}]);
    }
    if(sql.includes('FROM admin_session')){
      expect(sql).toContain('WHERE token_hash=$1 AND admin_id=$2');
      expect(args).toEqual([hash,actor]);
      if(sql.endsWith('FOR SHARE'))return options.session==='missing'?result():result([{}]);
      expect(sql).toContain('expires_at>clock_timestamp()');
      return options.session==='expired'?result():result([{}]);
    }
    if(sql.startsWith('UPDATE device SET name=COALESCE')){
      expect(sql).toContain('sim.device_id=device.id AND sim.retired_at IS NULL');
      return genericWrite(staged.device,args);
    }
    if(sql.startsWith('UPDATE device SET name=$2')){
      expect(sql).toContain('revoked_at IS NULL RETURNING id,name');
      expect(args).toEqual([id,name]);
      staged.device.name=name;
      return result([{id,name}]);
    }
    if(sql.startsWith('INSERT INTO audit_log')){
      expect(sql).toContain("'device.update','device',$2,jsonb_build_object('actor',$3::text,'fields',to_jsonb($4::text[])),$5");
      expect(staged.device.name).toBe(name);
      if(options.auditFailure==='reject')throw new Error('private fixture database error: '+name);
      if(options.auditFailure==='empty')return result();
      staged.audits.push(args);
      return result([],1);
    }
    throw new Error('Unexpected fixture SQL: '+sql);
  });
  const release=vi.fn();
  const connect=vi.fn(async()=>({query,release}));
  const direct=vi.fn(async (sql:string,args:unknown[])=>{
    expect(sql).toMatch(/^UPDATE device SET name=COALESCE/);
    expect(args[1]).toBeNull();
    return genericWrite(persisted,args);
  });
  const repo=new DeviceAdminRepository({connect,query:direct} as unknown as pg.Pool);
  const get=vi.fn(async()=>({...persisted}));
  const revokeSession=vi.fn();
  const revokeMedia=vi.fn();
  const operations=createDeviceAdminOperations({update:(target,patch,authority)=>repo.update(target,patch,authority),
    revoke:async()=> 'missing',get,revokeSession,revokeMedia});
  const app=createServer({login:async()=>null,authenticate:async value=>value===token?actor:null,admin:async()=>null,
    logout:async()=>{},changePassword:async()=>false,setLocale:async()=>{},health:async()=>true,getSettings:async()=>({}),
    createCode:async()=>({code:'000000',expiresAt:0}),bind:async()=>({error:'BINDING_INVALID'}),publicHost:'fixture.invalid',port:1,
    listDevices:async()=>({data:[],nextCursor:null}),deviceDetail:async()=>null,probeDevice:async()=>'ok',revokeDevice:async()=>false,
    listChannels:async()=>[],listCalls:async()=>({data:[],nextCursor:null}),listSms:async()=>({data:[],nextCursor:null}),
    listThreads:async()=>({data:[],nextCursor:null}),createSms:async()=>null,setSimNumber:async()=>null,reviewSim:async()=>null,
    updateDevice:operations.updateDevice});
  const postAudit=vi.fn(async (_value:unknown)=>{});
  registerAudit(app,postAudit,vi.fn());
  // Each fixture issues requests serially. Await the hook chain even when asserting no legacy audit.
  let responseHookDone=()=>{};
  app.addHook('onResponse',async()=>{responseHookDone();});
  const patch=async (path:string,payload:object,auth=token)=>{
    const hooksFinished=new Promise<void>(resolve=>{responseHookDone=resolve;});
    const response=await app.inject({method:'PATCH',url:path,payload,
      headers:{authorization:'Bearer '+auth},remoteAddress:ip});
    await hooksFinished;
    return response;
  };
  return {app,patch,query,direct,connect,release,get,revokeSession,revokeMedia,postAudit,
    read:()=>({device:persisted,audits:persistedAudits})};
}

it.each(renameCases)('commits one low-field audit with the $kind rename',async ({kind,path,body,fields})=>{
  const f=fixture();
  try {
    const response=await f.patch(path,body);
    const device=kind==='mixed'?{...initial,name,enabled:false,online:false,callEnabled:true,defaultSimId:simId}:{...initial,name};
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({data:kind==='conditional'?{id,name}:device});
    expect(f.read()).toEqual({device,audits:[[expect.stringMatching(/^aud_[0-9A-HJKMNP-TV-Z]{26}$/),id,actor,fields,ip]]});
    const sql=f.query.mock.calls.map(([statement])=>statement);
    expect(sql).toEqual(['BEGIN','SET TRANSACTION ISOLATION LEVEL READ COMMITTED',
      expect.stringContaining('FOR UPDATE'),expect.stringContaining('FOR SHARE'),expect.stringContaining('clock_timestamp()'),
      expect.stringMatching(/^UPDATE device/),expect.stringMatching(/^INSERT INTO audit_log/),'COMMIT']);
    expect(f.connect).toHaveBeenCalledOnce();
    expect(f.direct).not.toHaveBeenCalled();
    expect(f.get).toHaveBeenCalledTimes(kind==='conditional'?0:1);
    expect(f.revokeSession.mock.calls).toEqual(kind==='mixed'?[[id,4011]]:[]);
    expect(f.revokeMedia.mock.calls).toEqual(kind==='mixed'?[[id]]:[]);
    expect(f.postAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it.each(renameCases)('rolls back the $kind patch when audit insertion fails or records no row',async ({path,body})=>{
  for(const auditFailure of ['reject','empty'] as const){
    const f=fixture({auditFailure});
    try {
      const response=await f.patch(path,body);
      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({error:{code:'INTERNAL',message:'INTERNAL',details:null}});
      expect(f.query.mock.calls.slice(-3).map(([sql])=>sql)).toEqual([
        expect.stringMatching(/^UPDATE device/),expect.stringMatching(/^INSERT INTO audit_log/),'ROLLBACK']);
      expect(f.release).toHaveBeenCalledWith(true);
      expect(f.read()).toEqual({device:initial,audits:[]});
      expect(f.get).not.toHaveBeenCalled();
      expect(f.revokeSession).not.toHaveBeenCalled();
      expect(f.revokeMedia).not.toHaveBeenCalled();
      expect(f.postAudit).not.toHaveBeenCalled();
    } finally {await f.app.close();}
  }
});

it('does not retry a mixed disable after a lost COMMIT reply and still tears down connections',async()=>{
  const f=fixture({lostCommitReply:true});
  try {
    const response=await f.patch(url,{name,enabled:false});
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({error:{code:'INTERNAL',message:'INTERNAL',details:null}});
    expect(f.connect).toHaveBeenCalledOnce();
    expect(f.query.mock.calls.slice(-2).map(([sql])=>sql)).toEqual(['COMMIT','ROLLBACK']);
    expect(f.read().device).toEqual({...initial,name,enabled:false,online:false});
    expect(f.read().audits).toHaveLength(1);
    expect(f.revokeSession).toHaveBeenCalledWith(id,4011);
    expect(f.revokeMedia).toHaveBeenCalledWith(id);
    expect(f.postAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it.each(['missing','expired'] as const)('rejects a %s original session after admission without mutation or teardown',async session=>{
  const f=fixture({session});
  try {
    const response=await f.patch(url,{name,enabled:false});
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({error:{code:'UNAUTHORIZED',message:'UNAUTHORIZED',details:null}});
    expect(f.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
    expect(f.query.mock.calls.some(([sql])=>sql.startsWith('UPDATE device')||sql.startsWith('INSERT INTO audit_log'))).toBe(false);
    expect(f.read()).toEqual({device:initial,audits:[]});
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeMedia).not.toHaveBeenCalled();
    expect(f.postAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it('keeps the existing early authorization, strict conditional payload and conflict response',async()=>{
  const f=fixture();
  try {
    expect((await f.patch(url+'/name',{name,expectedName:oldName},'not authorized')).statusCode).toBe(401);
    expect((await f.patch(url+'/name',{name,expectedName:oldName,enabled:false})).statusCode).toBe(400);
    expect(f.connect).not.toHaveBeenCalled();
    const conflict=await f.patch(url+'/name',{name,expectedName:'another fixture name'});
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({error:{code:'CONFLICT',message:'CONFLICT',details:null}});
    expect(f.read()).toEqual({device:initial,audits:[]});
    expect(f.postAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it.each([{device:'missing'},{device:'revoked'},{simRetired:true}] as const)('does not audit an unmatched rename (%o)',async options=>{
  const f=fixture(options);
  try {
    const response=await f.patch(url,{name,enabled:false,defaultSimId:simId});
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({error:{code:'NOT_FOUND',message:'NOT_FOUND',details:null}});
    expect(f.read()).toEqual({device:initial,audits:[]});
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeMedia).not.toHaveBeenCalled();
    expect(f.postAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it.each([false,true])('retains legacy onResponse audit for a non-name device PATCH (DEFAULT SIM: %s)',async withDefaultSim=>{
  const f=fixture();
  try {
    const response=await f.patch(url,{enabled:false,callEnabled:true,...(withDefaultSim?{defaultSimId:simId}:{})});
    expect(response.statusCode).toBe(200);
    expect(f.read()).toEqual({device:{...initial,enabled:false,online:false,callEnabled:true,defaultSimId:withDefaultSim?simId:null},audits:[]});
    expect(f.connect).toHaveBeenCalledTimes(withDefaultSim?1:0);
    expect(f.direct).toHaveBeenCalledTimes(withDefaultSim?0:1);
    expect(f.postAudit.mock.calls).toEqual([[{action:'device.update',targetType:'device',targetId:id,ip}]]);
  } finally {await f.app.close();}
});
