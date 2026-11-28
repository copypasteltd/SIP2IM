import {expect,it} from 'vitest';
import type pg from 'pg';
import {DeviceAdminRepository} from '../src/devices/admin-repo.js';

const authority={actor:'admin-fixture',tokenHash:Buffer.alloc(32,5),ip:'127.0.0.1'};

it('serializes competing conditional renames using the database row lock',async()=>{
  let name='Original'; let locked=Promise.resolve();
  const queries:string[]=[];
  const pool={connect:async()=>{let unlock!:()=>void;return {query:async(sql:string,params?:unknown[])=>{
    queries.push(sql);
    if(sql==='BEGIN')return {command:'BEGIN'};
    if(sql==='SET TRANSACTION ISOLATION LEVEL READ COMMITTED')return {command:'SET'};
    if(sql.includes('FROM admin_session')||sql.startsWith('INSERT INTO audit_log'))return {rowCount:1};
    if(sql.includes('FOR UPDATE')){const previous=locked;locked=new Promise<void>(resolve=>{unlock=resolve});await previous;return {rowCount:1,rows:[{name}]};}
    if(sql.startsWith('UPDATE device SET name=')){name=params![1] as string;return {rowCount:1,rows:[{id:params![0],name}]};}
    if(sql==='COMMIT'){unlock();return {command:'COMMIT'};}
    throw Error(sql);
  },release:()=>{}};}} as unknown as pg.Pool;
  const first=new DeviceAdminRepository(pool),second=new DeviceAdminRepository(pool);
  expect(await Promise.all([first.update('d',{name:'A',expectedName:'Original'},authority),second.update('d',{name:'B',expectedName:'Original'},authority)])).toEqual([{id:'d',name:'A'},'conflict']);
  expect(name).toBe('A');expect(queries.filter(q=>q.startsWith('UPDATE device SET name='))).toHaveLength(1);
  expect(queries.filter(q=>q.startsWith('INSERT INTO audit_log'))).toHaveLength(1);
});

it('rejects invalid conditional patches before accessing the database',async()=>{
 const repo=new DeviceAdminRepository({} as pg.Pool);
 await expect(repo.update('d',{expectedName:'old'})).rejects.toThrow('Invalid conditional device rename');
 await expect(repo.update('d',{name:'new',expectedName:'old',enabled:false})).rejects.toThrow('Invalid conditional device rename');
 await expect(repo.update('d',{name:'new'})).rejects.toThrow('Device rename authority required');
});

it('distinguishes an absent device from a name mismatch',async()=>{
 const pool={connect:async()=>({query:async(sql:string)=>sql==='BEGIN'||sql==='COMMIT'?{command:sql}:sql.includes('FROM admin_session')?{rowCount:1,rows:[{}]}:{rowCount:0,rows:[]},release:()=>{}})} as unknown as pg.Pool;
 expect(await new DeviceAdminRepository(pool).update('missing',{name:'new',expectedName:'old'},authority)).toBe(false);
});
