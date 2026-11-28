import {transactionOutcome} from '../settings/transaction-outcome.js';
import type {DeviceRevocation,DeviceRevokeAuthority} from './device-revocation.js';

export type DevicePatch = {name?:string;enabled?:boolean;callEnabled?:boolean;defaultSimId?:string|null;expectedName?:string};

export type DeviceRenameAuthority = {actor:string;tokenHash:Buffer;ip:string};
export class DeviceRenameSessionChanged extends Error {}
export class DeviceRevokeTeardownUnconfirmed extends Error {
  constructor(cause: unknown) { super('Revoked device connection cleanup is unconfirmed', { cause }); }
}

/** Serializes admin mutations per device within this process, not across Core instances. */
export function createDeviceAdminOperations(deps:{
  update(id:string,patch:DevicePatch,authority?:DeviceRenameAuthority):Promise<boolean|'conflict'|{id:string;name:string}>;
  revoke(id:string,authority:DeviceRevokeAuthority):Promise<DeviceRevocation>;
  get(id:string):Promise<unknown|null>;
  revokeSession(id:string,code?:4010|4011):void;
  revokeMedia(id:string):void;
}) {
  const pending=new Map<string,Promise<void>>();
  const unconfirmedTeardown = new Map<string, unknown>();
  function run<T>(id:string,operation:()=>Promise<T>):Promise<T> {
    const previous=pending.get(id)??Promise.resolve();
    const result=previous.then(operation);
    // A rejected operation must release its successor and its key.
    const tail=result.then(()=>{},()=>{});
    pending.set(id,tail);
    void tail.then(()=>{if(pending.get(id)===tail)pending.delete(id);});
    return result;
  }
  function revokeConnections(id:string,code?:4010|4011):void {
    const errors:unknown[]=[];
    try { deps.revokeSession(id,code); } catch(error) { errors.push(error); }
    try { deps.revokeMedia(id); } catch(error) { errors.push(error); }
    if (!errors.length) return;
    const failure = errors.length === 1 ? errors[0] : new AggregateError(errors, 'device connection revocation failed');
    if (!unconfirmedTeardown.has(id)) unconfirmedTeardown.set(id, failure);
    throw failure;
  }
  async function mutateAndRevoke(id:string,mutation:()=>Promise<boolean>,code?:4010|4011,auditedRename=false):Promise<boolean> {
    let ok=false; let failed=false; let primary:unknown;
    try { ok=await mutation(); } catch(error) {
      // An uncommitted audited rename must not disconnect the device. If COMMIT
      // might have applied (or release failed afterward), retain the disable cleanup.
      if (auditedRename && !transactionOutcome(error)) throw error;
      failed=true; primary=error;
    }
    // No matching row (for example, an ineligible DEFAULT SIM) means no disable.
    if (auditedRename && !failed && !ok) return false;
    try { revokeConnections(id,code); } catch(cleanupError) {
      if(failed)throw new AggregateError([primary,cleanupError],'device mutation and connection revocation failed');
      throw cleanupError;
    }
    if(failed)throw primary;
    return ok;
  }
  async function revokeDevice(id:string,authority:DeviceRevokeAuthority):Promise<boolean> {
    let result:DeviceRevocation;
    try { result=await deps.revoke(id,authority); }
    catch(error) {
      // Keep potentially revoked handles fenced if COMMIT may have taken effect. Do not retry the write.
      if(!transactionOutcome(error)) throw error;
      try { revokeConnections(id,4010); } catch(cleanupError) {
        throw new AggregateError([error,cleanupError],'device revocation and connection cleanup failed');
      }
      throw error;
    }
    if(result==='missing') return false;
    // A failed close may have removed the handle. A repeated DELETE cannot prove it closed.
    if(result==='already-revoked' && unconfirmedTeardown.has(id)) {
      throw new DeviceRevokeTeardownUnconfirmed(unconfirmedTeardown.get(id));
    }
    try { revokeConnections(id,4010); }
    catch(error) { throw new DeviceRevokeTeardownUnconfirmed(error); }
    if(unconfirmedTeardown.has(id)) throw new DeviceRevokeTeardownUnconfirmed(unconfirmedTeardown.get(id));
    return result==='revoked';
  }

  return {
    updateDevice:(id:string,patch:DevicePatch,authority?:DeviceRenameAuthority)=>run(id,async()=>{
      const ok=patch.enabled===false
        ? await mutateAndRevoke(id,async()=>await deps.update(id,patch,authority)===true,4011,patch.name!==undefined)
        : await deps.update(id,patch,authority);
      if(ok==='conflict')return {error:'DEVICE_NAME_CONFLICT' as const};
      if(!ok)return null;
      if(typeof ok==='object')return ok;
      return deps.get(id);
    }),
    revokeDevice:(id:string,authority:DeviceRevokeAuthority)=>run(id,()=>revokeDevice(id,authority)),
    // The caller has already committed a durable cancellation and revoked the credential.
    teardownRevokedDevice:(id:string)=>run(id,async()=>{
      // A failed close can already have removed the handle. Only a clean process
      // restart establishes that a later attempt no longer needs that handle.
      if (unconfirmedTeardown.has(id)) throw unconfirmedTeardown.get(id);
      revokeConnections(id,4010);
    })
  };
}
