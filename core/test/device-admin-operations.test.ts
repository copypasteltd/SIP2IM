import {describe,expect,it,vi} from 'vitest';
import {createDeviceAdminOperations,DeviceRevokeTeardownUnconfirmed} from '../src/devices/admin-operations.js';
import type {DeviceRevocation,DeviceRevokeAuthority} from '../src/devices/device-revocation.js';
import {TransactionCommitUnknown} from '../src/db/pool.js';

const authority:DeviceRevokeAuthority={actor:'fixture-admin',tokenHash:Buffer.alloc(32,1),ip:'192.0.2.1'};

function deferred<T>() { let resolve!:(value:T)=>void; let reject!:(error:unknown)=>void; const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;}); return {promise,resolve,reject}; }

describe('device admin operations',()=>{
  it('returns the committed rename without a later device list',async()=>{
    const list=vi.fn(async()=>{throw Error('list unavailable');});
    const ops=createDeviceAdminOperations({update:async()=>({id:'a',name:'new'}),revoke:async()=> 'revoked',get:list,revokeSession:()=>{},revokeMedia:()=>{}});
    expect(await ops.updateDevice('a',{name:'new',expectedName:'old'})).toEqual({id:'a',name:'new'});
    expect(list).not.toHaveBeenCalled();
  });
  it('finishes disable revocation before re-enable, while other devices proceed',async()=>{
    const gate=deferred<boolean>(); const events:string[]=[];
    const ops=createDeviceAdminOperations({
      update:vi.fn(async(id,patch)=>{events.push('update:'+id+':'+patch.enabled); if(id==='a'&&patch.enabled===false)return gate.promise; return true;}),
      revoke:async()=> 'revoked',get:async id=>({id}),
      revokeSession:(id,code)=>{events.push('session:'+id+':'+code);},revokeMedia:id=>{events.push('media:'+id);}
    });
    const disable=ops.updateDevice('a',{enabled:false});
    const enable=ops.updateDevice('a',{enabled:true});
    const other=ops.updateDevice('b',{enabled:true});
    await other;
    expect(events).toEqual(['update:a:false','update:b:true']);
    gate.resolve(true); await Promise.all([disable,enable]);
    expect(events).toEqual(['update:a:false','update:b:true','session:a:4011','media:a','update:a:true']);
  });
  it('orders revoke and patch in both directions and does not close handles for a missing revoked target',async()=>{
    const gate=deferred<DeviceRevocation>(); const events:string[]=[];
    const ops=createDeviceAdminOperations({update:async(id)=>{events.push('patch:'+id);return id!=='missing';},revoke:async(id)=>{events.push('revoke:'+id);return id==='a'?gate.promise:'missing';},get:async id=>id==='a'?{id}:null,revokeSession:id=>{events.push('session:'+id);},revokeMedia:id=>{events.push('media:'+id);}});
    const revoke=ops.revokeDevice('a',authority); const patch=ops.updateDevice('a',{enabled:true});
    await vi.waitFor(()=>expect(events).toEqual(['revoke:a']));
    gate.resolve('revoked'); await Promise.all([revoke,patch]);
    expect(events).toEqual(['revoke:a','session:a','media:a','patch:a']);
    expect(await ops.updateDevice('missing',{enabled:false})).toBeNull();
    expect(await ops.revokeDevice('missing',authority)).toBe(false);
    expect(events.slice(-4)).toEqual(['patch:missing','session:missing','media:missing','revoke:missing']);
  });
  it.each(['disable','revoke'] as const)('cleans up on an uncertain %s commit and preserves nested errors',async action=>{
    const commitError=new TransactionCommitUnknown(new Error('commit outcome unknown')); const releaseError=new Error('release failed');
    const databaseError=new AggregateError([commitError,releaseError],'database failure');
    const sessionError=new Error('session failure'); const mediaError=new Error('media failure'); const events:string[]=[];
    const mutation=async()=>{events.push('database');throw databaseError;};
    const ops=createDeviceAdminOperations({update:mutation,revoke:mutation,get:async()=>{throw new Error('unexpected list');},
      revokeSession:(_id,code)=>{events.push('session:'+code);throw sessionError;},
      revokeMedia:()=>{events.push('media');throw mediaError;}});
    const error=await (action==='disable'?ops.updateDevice('a',{enabled:false}):ops.revokeDevice('a',authority)).catch(error=>error);
    if (!(error instanceof AggregateError)) throw new Error('Expected an aggregate revocation failure');
    expect(error.errors[0]).toBe(databaseError);
    expect(error.errors[0]).toMatchObject({ errors: [commitError, releaseError] });
    expect(error.errors[1]).toBeInstanceOf(AggregateError);
    expect(error.errors[1]).toMatchObject({ errors: [sessionError, mediaError] });
    expect(events).toEqual(['database',action==='disable'?'session:4011':'session:4010','media']);
  });
  it('keeps the existing disable-only cleanup on a later no-op',async()=>{
    let calls=0; const events:string[]=[]; const sessionError=new Error('session failed');
    const ops=createDeviceAdminOperations({update:async()=>++calls===1,revoke:async()=> 'missing',get:async id=>({id}),
      revokeSession:(_id,code)=>{events.push('session:'+code);if(calls===1)throw sessionError;},
      revokeMedia:()=>{events.push('media');}});
    await expect(ops.updateDevice('a',{enabled:false})).rejects.toBe(sessionError);
    await expect(ops.updateDevice('a',{enabled:false})).resolves.toBeNull();
    expect(events).toEqual(['session:4011','media','session:4011','media']);
  });
  it('does not use an already-revoked row to confirm a previously failed close',async()=>{
    const failure=new Error('fixture close error');
    const revoke=vi.fn<(_id:string,_authority:DeviceRevokeAuthority)=>Promise<DeviceRevocation>>()
      .mockResolvedValueOnce('revoked').mockResolvedValueOnce('already-revoked');
    const close=vi.fn().mockImplementationOnce(()=>{throw failure;});
    const media=vi.fn();
    const ops=createDeviceAdminOperations({update:async()=>false,revoke,get:async()=>null,revokeSession:close,revokeMedia:media});
    await expect(ops.revokeDevice('a',authority)).rejects.toBeInstanceOf(DeviceRevokeTeardownUnconfirmed);
    await expect(ops.revokeDevice('a',authority)).rejects.toMatchObject({cause:failure});
    expect(revoke.mock.calls).toEqual([['a',authority],['a',authority]]);
    expect(close.mock.calls).toEqual([['a',4010]]);
    expect(media.mock.calls).toEqual([['a']]);
  });
  it('does not disconnect a device when actor authorization or the audit insert fails before COMMIT',async()=>{
    const failure=new Error('fixture pre-commit failure');
    const close=vi.fn(); const media=vi.fn();
    const ops=createDeviceAdminOperations({update:async()=>false,revoke:async()=>{throw failure;},get:async()=>null,revokeSession:close,revokeMedia:media});
    await expect(ops.revokeDevice('a',authority)).rejects.toBe(failure);
    expect(close).not.toHaveBeenCalled(); expect(media).not.toHaveBeenCalled();
  });
  it('does not tear down connections for unrelated failed updates',async()=>{
    const failure=new Error('update failed'); const session=vi.fn(); const media=vi.fn();
    const ops=createDeviceAdminOperations({update:async()=>{throw failure;},revoke:async()=> 'missing',get:async()=>null,revokeSession:session,revokeMedia:media});
    await expect(ops.updateDevice('a',{name:'new'})).rejects.toBe(failure);
    expect(session).not.toHaveBeenCalled(); expect(media).not.toHaveBeenCalled();
  });
  it('waits for a patch to finish before revoking the same device',async()=>{
    const gate=deferred<boolean>(); const events:string[]=[];
    const ops=createDeviceAdminOperations({update:async()=>{events.push('patch');return gate.promise;},revoke:async()=>{events.push('revoke');return 'revoked';},get:async id=>id==='a'?{id}:null,revokeSession:()=>{events.push('session');},revokeMedia:()=>{events.push('media');}});
    const patch=ops.updateDevice('a',{enabled:false}); const revoke=ops.revokeDevice('a',authority);
    await vi.waitFor(()=>expect(events).toEqual(['patch'])); gate.resolve(true);
    await Promise.all([patch,revoke]);
    expect(events).toEqual(['patch','session','media','revoke','session','media']);
  });
  it('releases queued and future operations when a database or revocation effect throws',async()=>{
    const gate=deferred<boolean>(); const events:string[]=[]; let failEffect=false;
    const ops=createDeviceAdminOperations({update:async(id,patch)=>{events.push('update:'+patch.enabled); if(patch.enabled===false)return gate.promise; return true;},revoke:async()=> 'revoked',get:async id=>id==='a'?{id}:null,revokeSession:()=>{events.push('session');if(failEffect){failEffect=false;throw new Error('session failed');}},revokeMedia:()=>{events.push('media');}});
    const failed=ops.updateDevice('a',{enabled:false}); const rejected=expect(failed).rejects.toThrow('database failed');
    const next=ops.updateDevice('a',{enabled:true}); gate.reject(new Error('database failed')); await rejected; await next;
    failEffect=true; await expect(ops.revokeDevice('a',authority)).rejects.toBeInstanceOf(DeviceRevokeTeardownUnconfirmed);
    await expect(ops.revokeDevice('b',authority)).resolves.toBe(true);
    expect(events).toEqual(['update:false','session','media','update:true','session','media','session','media']);
  });
  it('does not confirm cancellation after a local socket teardown failed', async () => {
    const failure = new Error('Socket teardown failed');
    const revokeSession = vi.fn().mockImplementationOnce(() => { throw failure; });
    const ops = createDeviceAdminOperations({ update: async () => false, revoke:async()=> 'missing',
      get: async () => null, revokeSession, revokeMedia: () => {} });
    await expect(ops.teardownRevokedDevice('a')).rejects.toBe(failure);
    await expect(ops.teardownRevokedDevice('a')).rejects.toBe(failure);
    expect(revokeSession).toHaveBeenCalledTimes(1);
    await expect(ops.teardownRevokedDevice('b')).resolves.toBeUndefined();
  });
  it('cleans up a separately committed cancellation without writing the device again', async () => {
    const events: string[] = [];
    const revoke = vi.fn(async ():Promise<DeviceRevocation> => 'revoked');
    const ops = createDeviceAdminOperations({ update: async () => true, revoke, get: async () => null,
      revokeSession: (id, code) => { events.push(id + ':' + code); },
      revokeMedia: id => { events.push('media:' + id); } });
    await ops.teardownRevokedDevice('a');
    expect(events).toEqual(['a:4010', 'media:a']);
    expect(revoke).not.toHaveBeenCalled();
  });
});
