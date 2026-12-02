import type pg from 'pg';
import {describe,it,expect,vi} from 'vitest';
import {SMS_FORWARD_REASONS,prepareQqSmsForward,prepareTelegramSmsForward,settleTelegramSmsForward,
  projectSmsForwardResult,readSmsForwardResult,type SmsForwardResult} from '../src/channels/sms-forward-results.js';
import {SmsHistory} from '../src/sms/history.js';
import {DeviceEvents} from '../src/devices/events.js';

const time='2026-12-02T12:00:00.000Z';
const base=():SmsForwardResult=>({schemaVersion:1,state:'suppressed',scope:null,attemptId:null,reason:'not_ready',stage:'admission',settledAt:time,noRetry:true});
const intent={accountId:'30003',authEpoch:null,scope:null};

describe('fixed SMS forwarding projections',()=>{
  it('never interprets NULL or malformed JSON as pending/accepted and never returns auth identifiers',()=>{
    for(const value of [null,undefined,{},[],{state:'accepted'},{...base(),schemaVersion:2},{...base(),noRetry:false},
      {...base(),reason:'raw token body'},{...base(),body:'copy forbidden'},{...base(),settledAt:'2026-02-30T00:00:00Z'},
      {...base(),settledAt:null},{...base(),stage:'body'},{...base(),attemptId:'unbounded user input'}])expect(projectSmsForwardResult(value)).toBeNull();
    expect(projectSmsForwardResult(base())).toEqual({schemaVersion:1,state:'suppressed',reason:'not_ready',stage:'admission',settledAt:time,noRetry:true});
    const json=JSON.stringify(projectSmsForwardResult(base()));expect(json).not.toMatch(/scope|accountId|attemptId|authEpoch|body/);
    for(const reason of SMS_FORWARD_REASONS)expect(projectSmsForwardResult({...base(),reason})?.reason).toBe(reason);
  });
  it('keeps active prepared unobserved, handoff unknown, and rejects scope identity contradictions',()=>{
    const projection:SmsForwardResult={...base(),state:'prepared',scope:{...intent,pairId:'pair_fixture',policyRevision:time},reason:null,settledAt:null};
    expect(projectSmsForwardResult(projection)).toMatchObject({state:'not_observed',reason:null,settledAt:null});
    expect(projectSmsForwardResult({...projection,state:'handoff',attemptId:'00000000-0000-4000-8000-000000000001'})).toMatchObject({state:'unknown',reason:'transport_unknown'});
    expect(readSmsForwardResult({...projection,state:'handoff'})).toBeNull();
    expect(readSmsForwardResult({...projection,scope:{...projection.scope,authEpoch:'00000000-0000-4000-8000-000000000001'}})).toBeNull();
  });
  it('snapshots only newly committed intent metadata without another body or device-lock inversion',async()=>{
    const query=vi.fn(async(_sql:string,_args:unknown[])=>({rowCount:1,rows:[]}));const client={query} as unknown as pg.PoolClient;
    await prepareQqSmsForward(client,'sms_fixture',intent);const [sql,args]=query.mock.calls[0]!;
    expect(sql).toContain('WITH eligibility');expect(sql).toContain('m.qq_forward_result IS NULL');
    expect(sql).not.toMatch(/FOR (?:UPDATE|SHARE)|m\.body/);expect(args.slice(0,2)).toEqual(['sms_fixture','30003']);
    await prepareQqSmsForward(client,'sms_blocked',{suppressedReason:'reauth_required'});
    expect(JSON.parse(query.mock.calls[1]![1][1] as string)).toMatchObject({state:'suppressed',scope:null,reason:'reauth_required',noRetry:true});
    await prepareTelegramSmsForward(client,'sms_fixture');expect(query.mock.calls[2]![0]).toContain('m.telegram_forward_result IS NULL');
  });
  it('Telegram settlement updates only its existing versioned original scope and leaves old NULL untouched',async()=>{
    const query=vi.fn(async(_sql:string,_args:unknown[])=>({rowCount:0,rows:[]}));
    await settleTelegramSmsForward({query} as unknown as pg.PoolClient,'9','accepted','accepted');
    const [sql,args]=query.mock.calls[0]!;expect(sql).toContain("m.telegram_forward_result->>'schemaVersion'='1'");
    expect(sql).toContain("m.telegram_forward_result->'scope'->>'pairId'=n.paired_user_id");expect(sql).not.toContain('COALESCE');
    expect(args).toEqual(['9','accepted','accepted','settled']);
  });
  it('history returns only allowlisted platform projections and does not use legacy notification evidence',async()=>{
    const privateProjection={...base(),scope:{...intent,pairId:'private_pair',policyRevision:time}};
    const query=vi.fn(async()=>({rows:[{id:'sms_fixture',occurredAt:'10',qqForwardResult:privateProjection,telegramForwardResult:null,telegramForwardState:'accepted'}]}));
    const page=await new SmsHistory({query} as unknown as pg.Pool).list({limit:2});
    expect(page.data).toEqual([{id:'sms_fixture',cursorTime:undefined,occurredAt:10,telegramForwardState:'accepted',
      forwarding:{qq:projectSmsForwardResult(privateProjection),telegram:null,email:null}}]);
    expect(JSON.stringify(page.data)).not.toMatch(/private_pair|accountId|authEpoch|qqForwardResult/);
  });
  it('writes a blocked result only on new inbound insert, never on replay or in place of the device ACK',async()=>{
    let duplicate=false;const event={v:1 as const,id:'evt_00000000000000000000000001',type:'sms.received',ts:1000,
      payload:{slot:null,subId:null,from:'fixture_peer',fromKind:'unknown',body:'synthetic',parts:1,receivedAt:1000}};
    const query=vi.fn(async(sql:string,_args:unknown[]=[])=>{
      if(/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)( |$)/.test(sql))return {command:sql.split(' ')[0],rows:[],rowCount:0};
      if(sql.startsWith('SET '))return {rows:[],rowCount:0};
      if(sql.startsWith('INSERT INTO device_event'))return {rows:[],rowCount:duplicate?0:1};
      if(sql.includes(' AS matches FROM ')||sql.includes(') AS matches FROM'))return {rows:[{matches:true}],rowCount:1};
      return {rows:[],rowCount:1};
    });const pool={connect:async()=>({query,release:()=>{}})} as unknown as pg.Pool;
    const events=new DeviceEvents(pool,{qqForwardIntent:()=>({...intent,blockedReason:'reauth_required'})});
    expect(await events.handle('dev_fixture',event)).toBe('inserted');
    const intentWrite=query.mock.calls.findIndex(([sql])=>sql.startsWith('WITH eligibility'));
    expect(intentWrite).toBeGreaterThan(-1);expect(query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
    duplicate=true;expect(await events.handle('dev_fixture',event)).toBe('duplicate');
    expect(query.mock.calls.filter(([sql])=>sql.startsWith('WITH eligibility'))).toHaveLength(1);
  });
});
