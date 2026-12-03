import type {AdapterLoginTransport} from './adapter-manager.js';
/** The durable operation identity must survive the final admission wrapper unchanged. */
export function admittedLoginTransport(transport:AdapterLoginTransport,assertAdmission:()=>void):AdapterLoginTransport {
 return {prepareLogin(platform,type,payload){
  assertAdmission();const send=transport.prepareLogin(platform,type,payload);
  return (observeLate,operationId)=>{assertAdmission();return send(observeLate,operationId);};
 }};
}
