import {it,expect,vi} from 'vitest';import type pg from 'pg';import {parseSmsThreadKey,SmsHistory} from '../src/sms/history.js';
it('passes filters through and emits a stable page cursor',async()=>{const query=vi.fn(async(_sql:string,_values:unknown[])=>({rows:[{id:'b',cursorTime:'2026-01-01 00:00:00.123456+00',occurredAt:'1000'},{id:'a',occurredAt:'999'}]}));const history=new SmsHistory({query} as unknown as pg.Pool);const page=await history.list({deviceId:'device',peer:'peer',limit:1});expect(page.data).toHaveLength(1);expect(page.nextCursor).toBeTruthy();expect(query.mock.calls[0]![1].slice(0,3)).toEqual(['device',null,'peer']);await history.list({limit:1,cursor:page.nextCursor!});expect(query.mock.calls[1]![1][6]).toBe('b');await expect(history.list({limit:1,cursor:'broken'})).rejects.toThrow('BAD_CURSOR');});

it('reads only the Telegram state for each SMS row without changing its cursor or inventing a delivery',async()=>{
 const time='2026-01-01 00:00:00.123456+00';
 const matched={id:'matched',cursorTime:time,occurredAt:'1000',telegramForwardState:'accepted'};
 const absent={id:'absent',cursorTime:time,occurredAt:'1000',telegramForwardState:null};
 const older={id:'older',cursorTime:time,occurredAt:'1000'};
 const query=vi.fn(async(_sql:string,_params:unknown[])=>({rows:[matched,absent,older]}));
 const history=new SmsHistory({query} as unknown as pg.Pool);
 const page=await history.list({limit:2});
 expect(page.data.map(row=>JSON.parse(JSON.stringify(row)))).toEqual([
   {id:'matched',occurredAt:1000,telegramForwardState:'accepted',forwarding:{qq:null,telegram:null,email:null}},
   {id:'absent',occurredAt:1000,telegramForwardState:null,forwarding:{qq:null,telegram:null,email:null}},
 ]);
 expect(JSON.parse(Buffer.from(page.nextCursor!,'base64url').toString())).toEqual({time,id:'absent'});
 expect(query.mock.calls[0]![0]).toContain("(SELECT n.state FROM telegram_notification n WHERE n.sms_message_id=m.id AND n.kind='sms') AS \"telegramForwardState\"");
 query.mockResolvedValueOnce({rows:[older]});
 expect((await history.list({limit:2,cursor:page.nextCursor!})).data.map(row=>JSON.parse(JSON.stringify(row)))).toEqual([{id:'older',occurredAt:1000,forwarding:{qq:null,telegram:null,email:null}}]);
 expect(query.mock.calls[1]![1].slice(5,8)).toEqual([time,'absent',3]);
 const failure=new Error('synthetic notification lookup error');
 query.mockRejectedValueOnce(failure);
 await expect(history.list({limit:2})).rejects.toBe(failure);
});

it('parses the existing key losslessly without conflating an unassigned SIM with a different SIM',()=>{
 const peer='fixture:literal%2F/path?+#';
 expect(parseSmsThreadKey('device::'+peer)).toEqual({deviceId:'device',simId:null,peer});
 expect(parseSmsThreadKey('device:sim:'+peer)).toEqual({deviceId:'device',simId:'sim',peer});
 expect(parseSmsThreadKey('device::')).toEqual({deviceId:'device',simId:null,peer:''});
 for(const invalid of ['',':sim:peer','device:sim','device:null:peer','device::a\0b','device::'+'a'.repeat(65_537)]){
   expect(parseSmsThreadKey(invalid)).toBeNull();
 }
});

it('selects only the newest row for the exact SMS tuple and joins same-owner retained metadata',async()=>{
 const r={deviceId:'device',simId:null,peer:'fixture:peer',lastAt:'1000',lastDirection:'in',lastBody:'fixture',device:{id:'device',name:'Historical fixture',revoked:true},sim:null};
 const query=vi.fn(async(_sql:string,_values:unknown[])=>({rows:[r]}));
 const history=new SmsHistory({query} as unknown as pg.Pool);
 expect(await history.findThread({deviceId:'device',simId:null,peer:'fixture:peer'})).toMatchObject({...r,key:'device::fixture:peer',lastAt:1000});
 expect(query).toHaveBeenCalledOnce();
 const [sql,args]=query.mock.calls[0]!;
 expect(sql).toContain('WHERE device_id=$1 AND peer=$2 AND sim_id IS NULL');
 expect(sql).toContain('ORDER BY occurred_at DESC,id DESC LIMIT 1');
 expect(sql).toContain('s.id=page."simId" AND s.device_id=page."deviceId"');
 expect(args).toEqual(['device','fixture:peer']);
 query.mockResolvedValueOnce({rows:[]});
 expect(await history.findThread({deviceId:'device',simId:'old-sim',peer:'fixture:peer'})).toBeNull();
 expect(query.mock.calls[1]![0]).toContain('WHERE device_id=$1 AND peer=$2 AND sim_id=$3');
 expect(query.mock.calls[1]![1]).toEqual(['device','fixture:peer','old-sim']);
});
