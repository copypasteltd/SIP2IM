import {createHash} from 'node:crypto';
import type pg from 'pg';
import {expect,it,vi} from 'vitest';
import {SimRepository} from '../src/devices/sim-repo.js';
import {registerAudit} from '../src/http/audit.js';
import {createServer} from '../src/http/server.js';

const id='sim_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const deviceId='dev_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const api='/api/sims/'+id;
const token='fixture-sim-session';
const actor='fixture-admin';
const hash=createHash('sha256').update(token).digest();
const ip='127.0.0.1';
const sqlSimLock='SELECT id,device_id,slot,sub_id,carrier,state,needs_review,last_seen_at FROM sim WHERE id=$1 AND retired_at IS NULL FOR UPDATE';
const sqlNumberLock='SELECT number FROM sim_number WHERE sim_id=$1 FOR UPDATE';
const sqlReviewLock='SELECT id FROM sim WHERE id=$1 AND retired_at IS NULL FOR NO KEY UPDATE';
const sqlSessionLock='SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 FOR SHARE';
const sqlSessionLive='SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 AND expires_at>clock_timestamp()';
const sqlAudit="INSERT INTO audit_log(id,action,target_type,target_id,detail,ip) VALUES($1,$2,'sim',$3,jsonb_build_object('actor',$4::text,'fields',to_jsonb($5::text[])),$6)";
const sqlReview='UPDATE sim SET needs_review=false,updated_at=now() WHERE id=$1 AND retired_at IS NULL';

const metadata={id,deviceId,slot:0,subId:null,carrier:null,state:'ready',lastSeenAt:0};
type Projection={number:string|null;numberKind:'e164'|'short'|'unknown';numberSource:'reported'|'manual'|null;needsReview:boolean};
const original:Projection={number:'12345',numberKind:'short',numberSource:'reported',needsReview:true};
const unconditional={method:'PUT',url:api+'/number',payload:{number:'345 67',actor:'untrusted actor',token:'untrusted token'}} as const;
const conditional={method:'PUT',url:api+'/number/conditional',payload:{number:'2345 6789',expectedNumber:original.number}} as const;
const review={method:'POST',url:api+'/review'} as const;
const cases=[
  {label:'unconditional number',request:unconditional,action:'sim.number.update',fields:['number'],locks:[sqlSimLock],write:expect.stringMatching(/^INSERT INTO sim_number/),projection:{...original,number:'34567',numberSource:'manual'}},
  {label:'conditional number',request:conditional,action:'sim.number.update',fields:['number'],locks:[sqlSimLock,sqlNumberLock],write:expect.stringMatching(/^INSERT INTO sim_number/),projection:{...original,number:'+85223456789',numberKind:'e164',numberSource:'manual'}},
  {label:'review',request:review,action:'sim.review',fields:['needsReview'],locks:[sqlReviewLock],write:sqlReview,projection:{...original,needsReview:false}},
] as const;

type Options={session?:'missing'|'expired';sim?:'missing'|'retired';audit?:'reject'|'no-row';write?:'no-row';commit?:'lost'|'rolled-back'|'release-error';numberMissing?:boolean;alreadyReviewed?:boolean;reviewReadback?:'missing'|'failed'};
function fixture(options:Options={}) {
  const initial:Projection={...original,
    ...(options.numberMissing?{number:null,numberKind:'unknown',numberSource:null} as const:{}),
    ...(options.alreadyReviewed?{needsReview:false}:{})};
  let persisted={...initial};
  const audits:unknown[][]=[];
  let staged:{sim:Projection;audits:unknown[][]}|null=null;
  const result=(rows:unknown[]=[],rowCount=rows.length,command='SELECT')=>({rows,rowCount,command});
  const query=vi.fn(async(sql:string,args:unknown[]=[])=>{
    if(sql==='BEGIN'){staged={sim:{...persisted},audits:[]};return result([],0,sql);}
    if(sql==='ROLLBACK'){staged=null;return result([],0,sql);}
    if(!staged)throw new Error('Fixture statement outside transaction');
    if(sql==='COMMIT'){
      if(options.commit==='rolled-back'){staged=null;return result([],0,'ROLLBACK');}
      persisted=staged.sim;
      audits.push(...staged.audits);
      staged=null;
      if(options.commit==='lost')throw new Error('Fixture COMMIT response lost');
      return result([],0,sql);
    }
    if(sql==='SET TRANSACTION ISOLATION LEVEL READ COMMITTED')return result();
    if(sql===sqlSimLock||sql===sqlReviewLock){
      expect(args).toEqual([id]);
      if(options.sim)return result();
      return result([{id,device_id:deviceId,slot:0,sub_id:null,carrier:null,state:'ready',needs_review:staged.sim.needsReview,last_seen_at:new Date(0)}]);
    }
    if(sql===sqlNumberLock){expect(args).toEqual([id]);return result(staged.sim.number===null?[]:[{number:staged.sim.number}]);}
    if(sql===sqlSessionLock||sql===sqlSessionLive){
      expect(args).toEqual([hash,actor]);
      return (sql===sqlSessionLock?options.session==='missing':options.session==='expired')?result():result([{}]);
    }
    if(sql.startsWith('INSERT INTO sim_number')){
      expect(sql).toContain("VALUES($1,$2,$3,'manual') ON CONFLICT(sim_id)");
      expect(args[0]).toBe(id);
      if(options.write==='no-row')return result();
      Object.assign(staged.sim,{number:args[1],numberKind:args[2],numberSource:'manual'});
      return result([],1);
    }
    if(sql===sqlReview){
      expect(args).toEqual([id]);
      if(options.write==='no-row')return result();
      staged.sim.needsReview=false;
      return result([],1);
    }
    if(sql===sqlAudit){
      if(options.audit==='reject')throw new Error('Private fixture details: '+initial.number);
      if(options.audit==='no-row')return result();
      staged.audits.push(args);
      return result([],1);
    }
    throw new Error('Unexpected fixture SQL: '+sql);
  });
  const release=vi.fn((discard?:boolean)=>{if(options.commit==='release-error'&&!discard)throw new Error('Fixture release failed');});
  const connect=vi.fn(async()=>({query,release}));
  const repo=new SimRepository({connect} as unknown as pg.Pool);
  const app=createServer({login:async()=>null,authenticate:async value=>value===token?actor:null,admin:async()=>null,
    logout:async()=>{},changePassword:async()=>false,setLocale:async()=>{},health:async()=>true,getSettings:async()=>({}),
    createCode:async()=>({code:'000000',expiresAt:0}),bind:async()=>({error:'BINDING_INVALID'}),publicHost:'fixture.invalid',port:1,
    listDevices:async()=>({data:[],nextCursor:null}),deviceDetail:async()=>null,probeDevice:async()=>'ok',revokeDevice:async()=>false,
    listChannels:async()=>[],listCalls:async()=>({data:[],nextCursor:null}),listSms:async()=>({data:[],nextCursor:null}),
    listThreads:async()=>({data:[],nextCursor:null}),createSms:async()=>null,updateDevice:async()=>null,
    setSimNumber:(target,number,kind,expected,authority)=>repo.setNumber(target,number,kind,expected,authority),
    reviewSim:async(target,authority)=>{
      if(!await repo.review(target,authority))return null;
      expect(staged).toBeNull();
      if(options.reviewReadback==='missing')return null;
      if(options.reviewReadback==='failed')throw new Error('Fixture post-commit SIM readback failed');
      return {...metadata,...persisted};
    }});
  const legacyAudit=vi.fn(async (_entry:unknown)=>{});
  registerAudit(app,legacyAudit,vi.fn());
  // Await the whole response hook chain even when asserting that no legacy audit ran.
  let onResponseDone=()=>{};
  app.addHook('onResponse',async()=>{onResponseDone();});
  const request=async (args:{method:'PUT'|'POST';url:string;payload?:object},auth:string|null=token)=>{
    const hooksDone=new Promise<void>(resolve=>{onResponseDone=resolve;});
    const response=await app.inject({...args,headers:auth===null?{}:{authorization:'Bearer '+auth},remoteAddress:ip});
    await hooksDone;
    return response;
  };
  return {app,request,connect,release,legacyAudit,read:()=>({sim:{...persisted},audits:[...audits]}),
    statements:()=>query.mock.calls.map(([sql])=>sql)};
}

const errorBody=(code:string,details:unknown=null)=>({error:{code,message:code,details}});

it.each(cases)('commits one parameterized audit with $label and retains the DTO',async ({request,action,fields,locks,write,projection})=>{
  const f=fixture();
  try {
    const response=await f.request(request);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({data:{...metadata,...projection}});
    expect(f.read()).toEqual({sim:projection,audits:[[expect.stringMatching(/^aud_[0-9A-HJKMNP-TV-Z]{26}$/),action,id,actor,fields,ip]]});
    expect(f.statements()).toEqual(['BEGIN','SET TRANSACTION ISOLATION LEVEL READ COMMITTED',...locks,
      sqlSessionLock,sqlSessionLive,write,sqlAudit,'COMMIT']);
    expect(f.connect).toHaveBeenCalledOnce();
    expect(f.legacyAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it.each(cases)('rolls back $label on a failed or missing audit insert',async ({request,write})=>{
  for(const audit of ['reject','no-row'] as const){
    const f=fixture({audit});
    try {
      const response=await f.request(request);
      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual(errorBody('INTERNAL'));
      expect(f.statements().slice(-3)).toEqual([write,sqlAudit,'ROLLBACK']);
      expect(f.release).toHaveBeenCalledWith(true);
      expect(f.read()).toEqual({sim:original,audits:[]});
      expect(f.legacyAudit).not.toHaveBeenCalled();
    } finally {await f.app.close();}
  }
});

it.each(cases)('rejects $label after locking if the original admin session is lost or expired',async ({request,locks})=>{
  for(const session of ['missing','expired'] as const){
    const f=fixture({session});
    try {
      const response=await f.request(request);
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual(errorBody('UNAUTHORIZED'));
      expect(f.statements().slice(2)).toEqual([...locks,sqlSessionLock,...(session==='expired'?[sqlSessionLive]:[]),'ROLLBACK']);
      expect(f.read()).toEqual({sim:original,audits:[]});
      expect(f.legacyAudit).not.toHaveBeenCalled();
    } finally {await f.app.close();}
  }
});

it.each(cases)('preserves missing/retired SIM errors for $label without auditing',async ({request})=>{
  for(const sim of ['missing','retired'] as const){
    const f=fixture({sim});
    try {
      const response=await f.request(request);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(errorBody('SIM_NOT_FOUND'));
      expect(f.read()).toEqual({sim:original,audits:[]});
      expect(f.statements()).not.toContain(sqlAudit);
      expect(f.legacyAudit).not.toHaveBeenCalled();
    } finally {await f.app.close();}
  }
});

it.each(cases)('never repeats $label or adds a fallback audit after a COMMIT or release failure',async ({request,projection})=>{
  for(const commit of ['lost','rolled-back','release-error'] as const){
    const f=fixture({commit});
    try {
      const response=await f.request(request);
      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual(errorBody('INTERNAL'));
      expect(f.connect).toHaveBeenCalledOnce();
      expect(f.statements().slice(-2)).toEqual(commit==='release-error'?[sqlAudit,'COMMIT']:['COMMIT','ROLLBACK']);
      expect(f.read().sim).toEqual(commit==='rolled-back'?original:projection);
      expect(f.read().audits).toHaveLength(commit==='rolled-back'?0:1);
      expect(f.legacyAudit).not.toHaveBeenCalled();
    } finally {await f.app.close();}
  }
});

it('keeps early authorization, validation and exact conditional conflict without a success audit',async()=>{
  const f=fixture();
  try {
    for(const {request} of cases){
      const noAuth=await f.request(request,null);
      expect(noAuth.statusCode).toBe(401);
      expect(noAuth.json()).toEqual(errorBody('UNAUTHORIZED'));
    }
    for(const payload of [{number:'34567'},{...conditional.payload,extra:'not a known field'}]){
      const badInput=await f.request({...conditional,payload});
      expect(badInput.statusCode).toBe(400);
      expect(badInput.json()).toEqual(errorBody('BAD_REQUEST'));
    }
    const invalid=await f.request({...unconditional,payload:{number:'fixture invalid'}});
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual(errorBody('NUMBER_INVALID'));
    expect(f.connect).not.toHaveBeenCalled();
    const stale=await f.request({...conditional,payload:{number:'34567',expectedNumber:' 12345 '}});
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual(errorBody('CONFLICT',{currentNumber:original.number}));
    expect(f.statements()).toEqual(['BEGIN','SET TRANSACTION ISOLATION LEVEL READ COMMITTED',sqlSimLock,sqlNumberLock,sqlSessionLock,sqlSessionLive,'COMMIT']);
    expect(f.read()).toEqual({sim:original,audits:[]});
    expect(f.legacyAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it('preserves expectedNumber null and audits review of a row already marked reviewed',async()=>{
  const f=fixture({numberMissing:true,alreadyReviewed:true});
  try {
    const response=await f.request({...conditional,payload:{number:'2345 6789',expectedNumber:null}});
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({data:{...metadata,needsReview:false,number:'+85223456789',numberKind:'e164',numberSource:'manual'}});
    expect((await f.request(review)).statusCode).toBe(200);
    expect(f.statements()).toContain(sqlReview);
    expect(f.read().audits.map(args=>args[1])).toEqual(['sim.number.update','sim.review']);
    expect(f.legacyAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it.each(['missing','failed'] as const)('retains the committed review and audit when subsequent readback is %s',async reviewReadback=>{
  const f=fixture({reviewReadback});
  try {
    const response=await f.request(review);
    expect(response.statusCode).toBe(reviewReadback==='missing'?404:500);
    expect(response.json()).toEqual(errorBody(reviewReadback==='missing'?'SIM_NOT_FOUND':'INTERNAL'));
    expect(f.statements().slice(-2)).toEqual([sqlAudit,'COMMIT']);
    expect(f.read().sim).toEqual({...original,needsReview:false});
    expect(f.read().audits).toHaveLength(1);
    expect(f.connect).toHaveBeenCalledOnce();
    expect(f.legacyAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});

it.each(cases)('does not audit $label when its mutation reports no affected row',async ({request,action})=>{
  const f=fixture({write:'no-row'});
  try {
    const response=await f.request(request);
    expect(response.statusCode).toBe(action==='sim.review'?404:500);
    expect(f.statements()).not.toContain(sqlAudit);
    expect(f.read()).toEqual({sim:original,audits:[]});
    expect(f.legacyAudit).not.toHaveBeenCalled();
  } finally {await f.app.close();}
});
