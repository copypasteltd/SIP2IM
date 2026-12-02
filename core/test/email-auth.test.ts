import type pg from'pg';
import{it,expect,vi}from'vitest';
import{authenticateEmailSession}from'../src/email/auth.js';
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return{promise,resolve};};
it('rejects expiry that passes while waiting for pool or SQL even if a stale row returns',async()=>{
 let now=1000;const gate=deferred<{rowCount:number;rows:{adminId:string;expiresAt:Date}[]}>();
 const query=vi.fn(()=>gate.promise);const work=authenticateEmailSession({query}as unknown as pg.Pool,'synthetic-token',()=>now);
 now=3000;gate.resolve({rowCount:1,rows:[{adminId:'adm_fixture',expiresAt:new Date(2000)}]});
 await expect(work).resolves.toBeNull();expect(query.mock.calls).toHaveLength(1);
});
it('uses DB current time plus post-wait local expiry and hashes the bearer',async()=>{
 const query=vi.fn(async(_sql:string,_values:unknown[])=>({rowCount:1,rows:[{adminId:'adm_fixture',expiresAt:new Date(4000)}]}));
 await expect(authenticateEmailSession({query}as unknown as pg.Pool,'synthetic-token',()=>3000)).resolves.toBe('adm_fixture');
 expect(query.mock.calls[0]![0]).toContain('expires_at>clock_timestamp()');expect(query.mock.calls[0]![1][0]).toBeInstanceOf(Buffer);expect(String(query.mock.calls[0]![1][0])).not.toContain('synthetic-token');
 await expect(authenticateEmailSession({query}as unknown as pg.Pool,'synthetic-token',()=>4000)).resolves.toBeNull();
});
it('rejects invalid or missing identity/expiry without granting authority',async()=>{
 for(const rows of [[],[{adminId:'adm_fixture',expiresAt:new Date(NaN)}],[{adminId:'',expiresAt:new Date(4000)}]]){
 const query=vi.fn(async()=>({rowCount:rows.length,rows}));await expect(authenticateEmailSession({query}as unknown as pg.Pool,'fixture',()=>1000)).resolves.toBeNull();}
 const query=vi.fn();await expect(authenticateEmailSession({query}as unknown as pg.Pool,'')).resolves.toBeNull();expect(query).not.toHaveBeenCalled();
});
