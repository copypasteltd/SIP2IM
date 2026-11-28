import type pg from 'pg';
import {expect,it,vi} from 'vitest';
import {TelegramSmsCommandStore} from '../src/channels/telegram-sms-command.js';

const incoming={platformMessageId:'101',senderId:'9',senderName:null,chatType:'private',forwarded:false,isContact:null,
  text:'短信 +8613800000000 fixture',ts:1735689600000,
  identity:{version:1,accountId:'42',peer:{type:'user',id:'9'},namespace:'server',messageId:'101'}};

it('does not consult storage for a mismatched peer or short destination',async()=>{
  const connect=vi.fn();
  const store=new TelegramSmsCommandStore({connect} as unknown as pg.Pool);
  const admit=vi.fn();
  await expect(store.accept('42',{...incoming,identity:{...incoming.identity,peer:{type:'user',id:'10'}}},admit)).resolves.toBe(false);
  await expect(store.accept('42',{...incoming,text:'短信 112 fixture'},admit)).resolves.toBe(false);
  expect(connect).not.toHaveBeenCalled();
});

it('admits an old exact receipt only as a readback, never as a new command',async()=>{
  for(const hasPrior of [false,true]){
    const query=vi.fn(async(sql:string,_params?:unknown[])=>{
      if(sql.startsWith('SET '))return {rowCount:0,rows:[]};
      if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK')return {command:sql,rowCount:0,rows:[]};
      if(sql.startsWith('SELECT 1 FROM channel'))return {rowCount:1,rows:[{}]};
      if(sql.includes('FROM paired_user'))return {rowCount:1,rows:[{id:'fixture-pair',fresh:false}]};
      if(sql.startsWith('SELECT 1 FROM platform_inbox WHERE'))return {rowCount:0,rows:[]};
      if(sql.startsWith('SELECT 1 FROM platform_inbox_v1'))return {rowCount:hasPrior?1:0,rows:hasPrior?[{}]:[]};
      throw new Error('unexpected fixture write');
    });
    const store=new TelegramSmsCommandStore({connect:async()=>({query,release:()=>{}})} as unknown as pg.Pool);
    await expect(store.accept('42',incoming,()=>{})).resolves.toBe(hasPrior);
    const pair=query.mock.calls.find(([sql])=>sql.includes('FROM paired_user'));
    expect(pair?.[0]).toContain("paired_at < date_trunc('second'");
    expect(pair?.[0]).toContain("interval '10 minutes'");
    expect(pair?.[1]).toEqual(['42','9',incoming.ts]);
    expect(query.mock.calls.some(([sql])=>sql.startsWith('INSERT'))).toBe(false);
  }
});

it('commits one scoped message, task, request and reply, then acknowledges only the exact replay',async()=>{
  let receipt:unknown;
  const one={rowCount:1,rows:[{}]},none={rowCount:0,rows:[]};
  const query=vi.fn(async(sql:string,args:unknown[]=[])=>{
    if(sql.startsWith('SET '))return none;
    if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK')return {command:sql,...none};
    if(sql.startsWith('SELECT 1 FROM channel'))return one;
    if(sql.includes('FROM paired_user'))return {rowCount:1,rows:[{id:'fixture-pair',fresh:true}]};
    if(sql.startsWith('SELECT 1 FROM platform_inbox WHERE'))return none;
    if(sql.startsWith('INSERT INTO platform_inbox_v1')){
      if(receipt!==undefined)return none;
      receipt=args[3];return one;
    }
    if(sql.startsWith('SELECT 1 FROM platform_inbox_v1'))return args[3]===receipt?one:none;
    if(sql.includes("key='bot_locale'"))return {rowCount:1,rows:[{value:'en'}]};
    if(sql.startsWith('SELECT 1 FROM outbound_request'))return none;
    if(sql.startsWith('SELECT value FROM setting'))return {rowCount:1,rows:[{value:'fixture-device'}]};
    if(sql.startsWith('SELECT default_sim_id'))return {rowCount:1,rows:[{simId:'fixture-sim'}]};
    if(sql.startsWith('SELECT 1 FROM setting')||sql.startsWith('SELECT 1 FROM sim')||sql.startsWith('INSERT INTO '))return one;
    throw new Error('unexpected fixture query');
  });
  const store=new TelegramSmsCommandStore({connect:async()=>({query,release:()=>{}})} as unknown as pg.Pool);
  const admit=vi.fn();
  await expect(store.accept('42',incoming,admit)).resolves.toBe(true);
  const write=(table:string)=>query.mock.calls.filter(([sql])=>sql.startsWith('INSERT INTO '+table));
  const message=write('sms_message')[0]?.[1];
  const task=write('sms_task')[0]?.[1];
  const request=write('outbound_request')[0]?.[1];
  const reply=write('telegram_sms_reply')[0]?.[1];
  expect(message?.slice(1)).toEqual(['fixture-device','fixture-sim','+8613800000000','fixture']);
  expect(task).toEqual([expect.stringMatching(/^tsk_/),message?.[0],request?.[0],'tg-sms-v1:42:9:101']);
  expect(request?.slice(1,4)).toEqual(['fixture-pair','42',task?.[3]]);
  expect(request?.at(-1)).toBe(task?.[0]);
  expect(reply).toEqual([request?.[0],'queued',expect.stringContaining(String(request?.[0]))]);
  expect(reply?.[2]).not.toContain('+8613800000000');
  expect(write('sms_maintenance_admin_invalidation')[0]?.[1]).toEqual([task?.[0]]);
  expect(query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  expect(admit).toHaveBeenCalledTimes(2);
  await expect(store.accept('42',incoming,admit)).resolves.toBe(true);
  await expect(store.accept('42',{...incoming,text:incoming.text+' edited'},admit)).resolves.toBe(false);
  for(const table of ['sms_message','sms_task','outbound_request','telegram_sms_reply'])expect(write(table)).toHaveLength(1);
});
