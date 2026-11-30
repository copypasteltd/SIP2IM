import type pg from 'pg';
import {expect,it,vi} from 'vitest';
import {SettingsRepository,SettingsSessionChanged} from '../src/settings/repo.js';
import type {Settings} from '../src/settings/schema.js';

const defaults: Settings = { inboundPlatform:'qq', inboundRingTimeoutSec:20, outboundUserAnswerTimeoutSec:15, outboundCalleeAnswerTimeoutSec:30, outboundCallbackRingTimeoutSec:30, smsForward:true, smsRatePerMin:10, defaultDeviceId:null, botLocale:'zh-CN', heartbeatSec:30, offlineAfterSec:90, alertPushIntervalSec:1800, earlyMediaThresholdDbfs:-50 };
const snake=(key:string)=>key.replace(/[A-Z]/g,char=>'_'+char.toLowerCase());
const actor={action:'settings.update' as const,actor:'actor-fixture',tokenHash:Buffer.alloc(32,11),ip:'127.0.0.1'};
function fixture(options:{live?:boolean}={}){
  let persisted:Record<string,unknown>=Object.fromEntries(Object.entries(defaults).map(([key,value])=>[snake(key),value]));
  let draft={...persisted};
  const query=vi.fn(async(sql:string,args?:unknown[])=>{
    if(sql==='BEGIN'){draft={...persisted};return {rows:[],rowCount:0,command:'BEGIN'};}
    if(sql==='COMMIT'){persisted={...draft};return {rows:[],rowCount:0,command:'COMMIT'};}
    if(sql==='ROLLBACK'){draft={...persisted};return {rows:[],rowCount:0,command:'ROLLBACK'};}
    if(sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[],rowCount:1};
    if(sql.includes('FROM admin_session'))return {rows:[],rowCount:sql.includes('clock_timestamp()')&&options.live===false?0:1};
    if(sql.startsWith('SELECT key,value FROM setting'))return {rows:Object.entries(draft).map(([key,value])=>({key,value}))};
    if(sql.startsWith('INSERT INTO setting')){Object.assign(draft,JSON.parse(String(args?.[0])));return {rows:[],rowCount:1};}
    throw new Error('unexpected fixture SQL');
  });
  const pool={connect:async()=>({query,release:()=>{}})} as unknown as pg.Pool;
  return {repo:new SettingsRepository(pool),query,read:()=>persisted};
}

it('commits settings under the rechecked session without writing an audit record',async()=>{
  const f=fixture(),admit=vi.fn();
  await f.repo.update({heartbeatSec:44,botLocale:'en'},undefined,actor,admit);
  expect(f.read().heartbeat_sec).toBe(44);
  const writes=f.query.mock.calls;
  expect(writes.find(([sql])=>sql.includes('FROM admin_session'))?.[1]).toEqual([actor.tokenHash,actor.actor]);
  expect(writes.some(([sql])=>sql.includes('audit_log'))).toBe(false);
  expect(writes.at(-1)?.[0]).toBe('COMMIT');
  expect(admit).toHaveBeenCalledOnce();
});

it('does not write settings for a session that expires after locking',async()=>{
  const old=fixture({live:false});
  await expect(old.repo.update({heartbeatSec:44},undefined,actor)).rejects.toBeInstanceOf(SettingsSessionChanged);
  expect(old.query.mock.calls.some(([sql])=>sql.startsWith('INSERT INTO setting'))).toBe(false);
  expect(old.read().heartbeat_sec).toBe(30);
});
