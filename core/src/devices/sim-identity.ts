export interface SimIdentity {subId:number|null;carrier:string|null;mcc:string|null;mnc:string|null;state:string}

export function confirmedSimChange(old:SimIdentity,current:SimIdentity):boolean {
  if(current.state==='absent')return old.state!=='absent';
  if(old.state==='absent'&&(current.state==='ready'||current.state==='locked'))return true;
  if(old.subId!==null&&current.subId!==null&&old.subId!==current.subId)return true;
  // A presentation label may change with language or carrier branding. Only compare complete home PLMNs.
  const plmn=(sim:SimIdentity)=>sim.mcc!==null&&sim.mnc!==null&&/^[0-9]{3}$/.test(sim.mcc)&&/^[0-9]{2,3}$/.test(sim.mnc)?sim.mcc+':'+sim.mnc:null;
  const before=plmn(old),after=plmn(current);
  return before!==null&&after!==null&&before!==after;
}
