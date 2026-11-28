import type pg from 'pg';
import {expect,it,vi} from 'vitest';
import {BadPairingHistoryCursor,listPairingHistory} from '../src/channels/pairing-history.js';

it('reads active and revoked pairings and rejects a cursor from another platform',async()=>{
  const query=vi.fn(async(_sql:string,_args:unknown[])=>({rows:[
    {id:'fixture1',platform:'qq',displayName:'Fixture',pairedAt:1,revokedAt:2,revokeReason:'replaced',cursorTime:'2026-01-01 00:00:00.123456+00',platformUserId:'not projected'},
    {id:'fixture2',platform:'qq',displayName:null,pairedAt:0,revokedAt:null,revokeReason:null,cursorTime:'2026-01-01 00:00:00.123455+00'},
  ]}));
  const pool={query} as unknown as pg.Pool;
  const page=await listPairingHistory(pool,'qq',1);
  expect(page.data).toEqual([{id:'fixture1',platform:'qq',displayName:'Fixture',pairedAt:1,revokedAt:2,revokeReason:'replaced'}]);
  expect(page.nextCursor).not.toBeNull();
  await listPairingHistory(pool,'qq',1,page.nextCursor!);
  expect(query.mock.calls[1]?.[1]).toEqual(['qq','2026-01-01 00:00:00.123456+00','fixture1',2]);
  await expect(listPairingHistory(pool,'telegram',1,page.nextCursor!)).rejects.toThrow(BadPairingHistoryCursor);
  expect(query).toHaveBeenCalledTimes(2);
});
