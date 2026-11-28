import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {ulid} from 'ulid';
export interface AuditRecord {action:string;targetType:string|null;targetId:string|null;ip:string}
const actions:Record<string,{action:string;targetType:string|null}>={
 'POST /api/devices/binding-codes':{action:'device.binding_code.create',targetType:null},
 'POST /api/devices/binding-codes/v2':{action:'device.binding_code.create',targetType:null},
 'POST /api/devices/binding-codes/:id/cancel':{action:'device.binding_code.cancel',targetType:'binding_code'},
 'PATCH /api/devices/:id':{action:'device.update',targetType:'device'},
 // The conditional rename has only a transaction-bound audit path.
 // Device DELETE has only a transaction-bound audit path.
 'POST /api/devices/:id/probe':{action:'device.probe',targetType:'device'},
 // Manual SIM numbers and review have transaction-bound audit records.
 'POST /api/sms':{action:'sms.create',targetType:null},
 // Settings and inbound-channel selection have transaction-bound audit records.
 'POST /api/channels/:platform/login':{action:'channel.login',targetType:'channel'},
 'POST /api/channels/:platform/login/submit':{action:'channel.login.submit',targetType:'channel'},
 'POST /api/channels/:platform/logout':{action:'channel.logout',targetType:'channel'},
 'DELETE /api/channels/:platform/paired-user':{action:'channel.paired_user.revoke',targetType:'channel'},
 'PUT /api/auth/password':{action:'admin.password.update',targetType:'admin'},
 // Alert acknowledgements record their audit row within the write transaction.
 'PUT /api/auth/locale':{action:'admin.locale.update',targetType:'admin'}
};
export class AuditRepository {constructor(private readonly pool:pg.Pool){}async record(record:AuditRecord):Promise<void>{await this.pool.query('INSERT INTO audit_log(id,action,target_type,target_id,detail,ip) VALUES ($1,$2,$3,$4,$5,$6)',['aud_'+ulid(),record.action,record.targetType,record.targetId,'{}',record.ip]);}}
// Generic device PATCH uses its legacy hook only when no rename transaction accounted for the patch.
const auditedDeviceRenames=new WeakSet<FastifyRequest>();
export function markDeviceRenameAudited(req:FastifyRequest):void { auditedDeviceRenames.add(req); }
/** Records successful writes after the response; does not imply transactional audit durability. */
export function registerAudit(app:FastifyInstance,record:(item:AuditRecord)=>Promise<void>,onError:(error:unknown)=>void):void {app.addHook('onResponse',async(req,reply)=>{if(reply.statusCode<200||reply.statusCode>=300||auditedDeviceRenames.has(req))return;const entry=actions[req.method+' '+req.routeOptions.url];if(!entry)return;const params=req.params as {id?:unknown;platform?:unknown}|undefined;try{await record({action:entry.action,targetType:entry.targetType,targetId:typeof params?.id==='string'?params.id:typeof params?.platform==='string'?params.platform:null,ip:req.ip});}catch(error){onError(error);}});}
