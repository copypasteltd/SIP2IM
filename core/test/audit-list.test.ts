import {it,expect,vi} from 'vitest';import type pg from 'pg';import {listAudit} from '../src/http/audit-list.js';
it('paginates by exact timestamp and rejects malformed cursors',async()=>{const query=vi.fn(async(_sql:string,_args:unknown[])=>({rows:[{id:'aud_01ARZ3NDEKTSV4RRFFQ69G5FAV',cursorTime:'2026-01-01 00:00:00.123456+00',ts:'1'},{id:'aud_01ARZ3NDEKTSV4RRFFQ69G5FAW',cursorTime:'2026-01-01 00:00:00.123123+00',ts:'1'}]}));const pool={query} as unknown as pg.Pool;const page=await listAudit(pool,1);await listAudit(pool,1,page.nextCursor!);expect(query.mock.calls[1]![1][0]).toBe('2026-01-01 00:00:00.123456+00');await expect(listAudit(pool,1,'invalid')).rejects.toThrow('BAD_CURSOR');});

it('uses exact filters and rejects a cursor from another filtered feed',async()=>{
  const query=vi.fn(async(_sql:string,_args:unknown[])=>({rows:[
    {id:'aud_01ARZ3NDEKTSV4RRFFQ69G5FAV',cursorTime:'2026-01-01 00:00:00.123456+00',ts:'1'},
    {id:'aud_01ARZ3NDEKTSV4RRFFQ69G5FAW',cursorTime:'2026-01-01 00:00:00.123123+00',ts:'1'},
  ]}));
  const pool={query} as unknown as pg.Pool;
  const filters={action:'device.update',targetType:'device',targetId:'dev_fixture',since:0,until:10};
  const first=await listAudit(pool,1,undefined,filters);
  expect(query.mock.calls[0]?.[1]).toEqual([null,null,2,'device.update','device','dev_fixture',new Date(0),new Date(10)]);
  await listAudit(pool,1,first.nextCursor!,filters);
  expect(query.mock.calls[1]?.[1][0]).toBe('2026-01-01 00:00:00.123456+00');
  await expect(listAudit(pool,1,first.nextCursor!,{...filters,targetId:'dev_other'})).rejects.toThrow('BAD_CURSOR');
  const legacy=Buffer.from(JSON.stringify({time:'2026-01-01 00:00:00.123456+00',id:'aud_01ARZ3NDEKTSV4RRFFQ69G5FAV'})).toString('base64url');
  await expect(listAudit(pool,1,legacy,filters)).rejects.toThrow('BAD_CURSOR');
  expect(query).toHaveBeenCalledTimes(2);
});
