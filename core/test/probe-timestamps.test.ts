import {afterEach,describe,expect,it,vi} from 'vitest';
import type pg from 'pg';
import {DeviceEvents} from '../src/devices/events.js';
import {MAX_PROBE_CLOCK_SKEW_MS,probeStatusParameters,probeStatusSql} from '../src/devices/probe-timestamps.js';

const now=Date.parse('2026-01-10T12:00:00Z');
type Probe={result:string;probedAt:number;detail:null};
type Row={value:Probe;observedAt:number;receivedAt:number};
const probe=(result:string,probedAt:number):Probe=>({result,probedAt,detail:null});
afterEach(()=>vi.restoreAllMocks());
function setup(initial?:Row){
 let row=initial,clock=now,receipt=now;const events=new Map<string,string>();const receipts=new Map<string,number>();const calls:string[]=[];let probeSql='';
 vi.spyOn(Date,'now').mockImplementation(()=>clock);
 const client={release(){},async query(sql:string,args:unknown[]=[]){
  calls.push(sql);
  if(sql==='COMMIT'||sql==='ROLLBACK')return {rowCount:0,rows:[],command:sql};
  if(sql.startsWith('SELECT id FROM device WHERE'))return {rowCount:1,rows:[{id:'d'}]};
  if(sql.startsWith('INSERT INTO device_event')){const id=args[0] as string;if(events.has(id))return {rowCount:0,rows:[]};events.set(id,args[3] as string);receipts.set(id,receipt);return {rowCount:1,rows:[{id}]};}
  if(sql.startsWith('SELECT device_id=$2'))return {rowCount:1,rows:[{matches:events.get(args[0] as string)===args[3]}]};
  if(sql.startsWith('SELECT 1 WHERE')){const ts=(args[0] as Date).getTime(),bad=ts<receipt-7200000||ts>receipt+300000;return {rowCount:bad?1:0,rows:bad?[{}]:[]};}
  if(sql===probeStatusSql){
   probeSql=sql;const at=(args[3] as Date).getTime(),snapshot=(args[4] as Date).getTime(),received=receipts.get(args[5] as string)!,anchor=Math.min(received,(args[6] as Date).getTime()),skew=args[7] as number,observed=Math.min(at,received);
   const admitted=at>=0&&at<=snapshot&&snapshot<=anchor+300000&&(at<=anchor||snapshot<=anchor+skew);
   const replace=!row||row.observedAt>row.receivedAt||row.value.probedAt>row.receivedAt+skew||row.value.probedAt<0||(row.value.probedAt<at&&row.observedAt<=observed);
   if(admitted&&replace){row={value:JSON.parse(args[2] as string),observedAt:observed,receivedAt:received};return {rowCount:1,rows:[]};}
  }
  return {rowCount:0,rows:[]};
 }};
 const service=new DeviceEvents({connect:async()=>client} as unknown as pg.Pool);
 const send=async(id:string,value:Probe,ts=clock)=>service.handle('d',{id,type:'status.snapshot',ts,payload:{sims:[],capabilityLevel:'L1',probes:{dial:value},permissions:[]}});
 return {send,events,calls,advance(at:number,tx=at){clock=at;receipt=tx;},get row(){return row;},get probeSql(){return probeSql;}};
}
describe('probe timestamps',()=>{
 it.each([0,783,5000,5001])('bounds positive skew at exactly %dms and retains raw evidence',async skew=>{
  const f=setup();const value=probe('ok',now+skew);expect(await f.send('matrix',value,now+skew)).toBe('inserted');
  expect(JSON.parse(f.events.get('matrix')!).probes.dial).toEqual(value);
  if(skew<=5000){expect(f.row).toEqual({value,observedAt:now,receivedAt:now});}else expect(f.row).toBeUndefined();
 });
 it('keeps future evidence durable without projecting false success or changing a prior result',async()=>{
  const f=setup({value:probe('fail',now-1000),observedAt:now-1000,receivedAt:now-1000}),future=probe('ok',now+86400000);
  expect(await f.send('future',future)).toBe('inserted');expect(JSON.parse(f.events.get('future')!).probes.dial).toEqual(future);expect(f.row?.value.result).toBe('fail');expect(await f.send('future',future)).toBe('duplicate');
  expect(f.probeSql).toContain('$4::timestamptz <= $5::timestamptz');expect(f.probeSql).toContain('e.received_at');expect(f.probeSql).not.toContain('now()');
 });
 it('recovers a previously poisoned row with valid older evidence',async()=>{
  const f=setup({value:probe('ok',now+86400000),observedAt:now+86400000,receivedAt:now-1000}),valid=probe('fail',now-3600000);
  await f.send('recovery',valid);expect(f.row?.value).toEqual(valid);expect(f.row?.observedAt).toBe(valid.probedAt);expect(f.probeSql).toContain('device_status.observed_at>device_status.received_at');
 });
 it('repairs a legacy poisoned raw ordering key even when observed_at was already clipped',async()=>{
  const f=setup({value:probe('ok',now+86400000),observedAt:now-1000,receivedAt:now-1000});await f.send('repair-key',probe('fail',now-2000));expect(f.row?.value.result).toBe('fail');
 });
 it('preserves stale evidence and respects ordering for trustworthy rows',async()=>{
  const f=setup(),stale=probe('ok',now-8*86400000);await f.send('stale',stale);expect(f.row?.observedAt).toBe(stale.probedAt);const recent=probe('fail',now-1000);await f.send('recent',recent);await f.send('old',stale);expect(f.row?.value).toEqual(recent);
 });
 it('projects an old snapshot probe at its original time without applying old SIM state',async()=>{
  const f=setup(),old=probe('ok',now-3*3600000);expect(await f.send('old-snapshot',old,old.probedAt)).toBe('inserted');expect(f.row?.observedAt).toBe(old.probedAt);expect(JSON.parse(f.events.get('old-snapshot')!).probes.dial).toEqual(old);expect(f.calls.some(sql=>sql.startsWith('UPDATE sim')||sql.startsWith('UPDATE device SET capability'))).toBe(false);
 });
 it('keeps an excessively future snapshot durable without projecting even a past probe',async()=>{
  const f=setup();await f.send('future-snapshot',probe('ok',now-1000),now+300001);expect(f.events.has('future-snapshot')).toBe(true);expect(f.row).toBeUndefined();expect(f.calls.some(sql=>sql.startsWith('UPDATE device SET capability'))).toBe(false);
 });
 it('keeps the first result on a timestamp tie and recovers small legacy future skew',async()=>{
  const f=setup({value:probe('fail',now-1000),observedAt:now-1000,receivedAt:now-1000});await f.send('tie',probe('ok',now-1000));expect(f.row?.value.result).toBe('fail');
  const legacy=setup({value:probe('ok',now-1000),observedAt:now-1000,receivedAt:now-1001});await legacy.send('recover-skew',probe('fail',now-2000));expect(legacy.row?.value.result).toBe('fail');
 });
 it('never freshens a clipped probe in duplicate or later snapshots after server catches up',async()=>{
  const f=setup(),value=probe('ok',now+783);await f.send('first',value,now+783);const first=f.row;f.advance(now+10000);expect(await f.send('first',value,now+783)).toBe('duplicate');await f.send('cached',probe('fail',value.probedAt));expect(f.row).toEqual(first);
 });
 it('uses raw ordering when two different probes normalize to the same time',async()=>{
  const f=setup();await f.send('one',probe('fail',now+500),now+500);await f.send('two',probe('ok',now+783),now+783);expect(f.row?.value.result).toBe('ok');await f.send('old',probe('fail',now+500),now+1000);expect(f.row?.value.result).toBe('ok');await f.send('deny',probe('fail',now+1000),now+1000);expect(f.row?.value.result).toBe('fail');expect(f.row?.observedAt).toBe(now);
 });
 it('does not regress on server clock rollback or out-of-order device clocks',async()=>{
  const f=setup();await f.send('one',probe('ok',now+783),now+783);const first=f.row;f.advance(now-100);await f.send('rollback',probe('fail',now+1000),now+1000);expect(f.row).toEqual(first);f.advance(now+10000);await f.send('older',probe('fail',now+500));expect(f.row).toEqual(first);
 });
 it('does not admit large future data after pool or transaction delay',async()=>{
  const f=setup();f.advance(now,now+10000);await f.send('delayed',probe('ok',now+6000),now+6000);expect(f.row).toBeUndefined();f.advance(now+20000);expect(await f.send('delayed',probe('ok',now+6000),now+6000)).toBe('duplicate');expect(f.row).toBeUndefined();
 });
 it('retains a raw event with an unrepresentable probe timestamp without sending invalid Date to SQL',async()=>{
  const f=setup(),bad=probe('ok',8640000000000001);expect(await f.send('bad-probe',bad)).toBe('inserted');expect(JSON.parse(f.events.get('bad-probe')!).probes.dial).toEqual(bad);expect(f.probeSql).toBe('');expect(f.row).toBeUndefined();
 });
 it.each([-1,0,NaN,Infinity,8640000000000001])('skips invalid or unobserved probe time %s without throwing',async at=>{const f=setup();await f.send('invalid',probe('ok',at));expect(f.row).toBeUndefined();});
 it('handles Date limit boundaries without JS anchor arithmetic overflow',async()=>{
  const f=setup(),limit=8640000000000000;f.advance(limit-5000);await f.send('max',probe('ok',limit),limit);expect(f.row?.observedAt).toBe(limit-5000);expect(probeStatusParameters('d','dial',probe('ok',limit),limit,'max',limit)?.[7]).toBe(MAX_PROBE_CLOCK_SKEW_MS);
 });
 it('rejects an unrepresentable direct event timestamp before opening a transaction',async()=>{
  let opened=false;const service=new DeviceEvents({connect:async()=>{opened=true;throw Error('unexpected');}} as unknown as pg.Pool);expect(await service.handle('d',{id:'bad',type:'status.snapshot',ts:8640000000000001,payload:{}})).toBe('rejected');expect(opened).toBe(false);
 });
 it('projects valid probes from an older snapshot while leaving SIM state untouched',async()=>{
  const calls:string[]=[];const client={release(){},async query(sql:string){calls.push(sql);if(sql==='COMMIT'||sql==='ROLLBACK')return {rowCount:0,rows:[],command:sql};if(sql.startsWith('SELECT id FROM device'))return {rowCount:1,rows:[{}]};if(sql.startsWith('INSERT INTO device_event'))return {rowCount:1,rows:[{}]};if(sql.startsWith('SELECT 1 FROM device_event'))return {rowCount:1,rows:[{}]};return {rowCount:0,rows:[]};}};
  const events=new DeviceEvents({connect:async()=>client} as unknown as pg.Pool);expect(await events.handle('d',{id:'corrected',type:'status.snapshot',ts:now,payload:{sims:[],simsAuthoritative:true,capabilityLevel:'L1',probes:{dial:probe('fail',now-1000)},permissions:[]}})).toBe('inserted');expect(calls.findIndex(sql=>sql.startsWith('INSERT INTO device_status'))).toBeLessThan(calls.findIndex(sql=>sql.startsWith('SELECT 1 FROM device_event')));expect(calls.some(sql=>sql.startsWith('UPDATE sim')||sql.startsWith('UPDATE device SET capability'))).toBe(false);
 });
 it('rejects probe times after their snapshot even if before server time',async()=>{const f=setup();await f.send('inconsistent',probe('ok',now-1000),now-2000);expect(f.row).toBeUndefined();});
 it('does not turn the zero/unobserved placeholder into fresh evidence',async()=>{const f=setup();await f.send('unobserved',probe('skipped',0));expect(f.row).toBeUndefined();});
});
