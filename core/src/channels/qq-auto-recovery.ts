import {createHash} from 'node:crypto';
import type {BusinessHealthSnapshot} from './business-health.js';
import type {BusinessScope} from '@voipgw/protocol';
import type {LoginOperationResult} from './login-operations.js';
export type RecoveryCandidate={accountId:string;scope:BusinessScope;key:string;evidence:BusinessHealthSnapshot['evidence']};
export interface QqAutoRecoveryOptions {
 enabled():boolean;
 health():BusinessHealthSnapshot|null;
 transport():{accountId:string;scope:BusinessScope|null;blockedReason?:string}|null;
 operationIdle():Promise<boolean>;
 claim(candidate:RecoveryCandidate):Promise<boolean>;
 releaseUnsentClaim(candidate:RecoveryCandidate):Promise<void>;
 execute(admit:()=>void):Promise<LoginOperationResult>;
 admit():void;
}
/** At most one automatic attempt per fixed persisted failure, shared with the normal durable login gate. */
export class QqAutoRecovery {
 private stopped=false;
 private flight?:Promise<void>;
 constructor(private readonly options:QqAutoRecoveryOptions){}
 private candidate():RecoveryCandidate|null {
  if(this.stopped||!this.options.enabled())return null;
  this.options.admit();
  const h=this.options.health(),transport=this.options.transport();
  if(!h||h.fenced||h.busy||!h.authLatched||h.authentication!=='reauth_required'||!h.accountId||h.recovery||!transport?.scope||transport.accountId!==h.accountId)return null;
  if(h.evidence.source!=='kernel_response'||h.evidence.reason!=='QQ_AUTH_REQUIRED'||h.evidence.observedAt===null)return null;
  const key=createHash('sha256').update(JSON.stringify([h.accountId,h.evidence.source,h.evidence.observedAt,h.evidence.reason,h.evidence.kernelResult??null])).digest('hex');
  return{accountId:h.accountId,scope:{...transport.scope},key,evidence:{...h.evidence}};
 }
 tick():Promise<void>{if(this.stopped)return Promise.resolve();return this.flight??=this.run().finally(()=>{this.flight=undefined;});}
 private async run():Promise<void>{
  const selected=this.candidate();if(!selected||!await this.options.operationIdle())return;
  const same=()=>{const now=this.candidate();return!!now&&now.key===selected.key&&JSON.stringify(now.scope)===JSON.stringify(selected.scope);};
  if(!same()||!await this.options.claim(selected))return;
  // An uncertain claim is never followed by dispatch or an automatic replay.
  const admit=()=>{this.options.admit();if(!same())throw Error('QQ recovery authority changed');};
  try{admit();}catch(error){await this.options.releaseUnsentClaim(selected);throw error;}
  const result=await this.options.execute(admit);
  if(result.kind==='rejected'||result.kind==='blocked')await this.options.releaseUnsentClaim(selected);
 }
 async stop():Promise<void>{this.stopped=true;await this.flight;}
}
