import{lstatSync,readFileSync,writeFileSync,renameSync,unlinkSync}from'node:fs';
import{dirname}from'node:path';
import{randomUUID}from'node:crypto';
const valid=id=>typeof id==='string'&&/^[1-9][0-9]{4,12}$/.test(id);
function check(path){const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||(process.platform!=='win32'&&((s.mode&0o077)!==0||s.uid!==process.getuid?.())))throw Error('Private QQ identity cache required');return s;}
/** A single account identity hint, never a login status, credential or authorization proof. */
export function accountIdentityCache(path){
 let current=null;
 try{const s=check(path);if(s.size>256)throw Error('Invalid QQ identity cache');const row=JSON.parse(readFileSync(path,'utf8'));if(Object.keys(row).sort().join(',')!=='accountId,version'||row.version!==1||!valid(row.accountId))throw Error('Invalid QQ identity cache');current=row.accountId;}catch(error){if(error.code!=='ENOENT')throw error;}
 return{get accountId(){return current;},observe(accountId){
  if(!valid(accountId))throw Error('Invalid observed QQ identity');if(current===accountId)return;
  const dir=lstatSync(dirname(path));if(!dir.isDirectory()||dir.isSymbolicLink())throw Error('QQ runtime directory required');
  try{check(path);}catch(error){if(error.code!=='ENOENT')throw error;}
  const next=path+'.'+randomUUID()+'.next';
  try{writeFileSync(next,JSON.stringify({version:1,accountId})+String.fromCharCode(10),{flag:'wx',mode:0o600});renameSync(next,path);current=accountId;}catch(error){try{unlinkSync(next);}catch{}throw error;}
 }};
}
