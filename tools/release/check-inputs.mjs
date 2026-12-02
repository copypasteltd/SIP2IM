import { createRequire } from 'node:module';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { regularBytes } from './helpers.mjs';
async function json(file){return JSON.parse(await regularBytes(file,8*1024*1024,true));}
export async function resolvePackage(name, parentManifest){
  const require=createRequire(parentManifest);
  let file;
  try {file=require.resolve(name+'/package.json');}
  catch(error){
    if(!['ERR_PACKAGE_PATH_NOT_EXPORTED','MODULE_NOT_FOUND'].includes(error.code))throw error;
    file=require.resolve(name);let directory=path.dirname(file);
    for(;;){const candidate=path.join(directory,'package.json');try{const m=await json(candidate);if(m.name===name){file=candidate;break;}}catch(e){if(e.code!=='ENOENT')throw e;}const next=path.dirname(directory);if(next===directory)throw Error('Package manifest unresolved: '+name);directory=next;}
  }
  file=await realpath(file);
  const metadata=await json(file);if(metadata.name!==name)throw Error('Package identity mismatch: '+name);
  return {file,directory:path.dirname(file),metadata};
}
function lockDependency(lock,parentSlot,name){
  let slot=parentSlot;
  for(;;){const candidate=(slot?slot+'/':'')+'node_modules/'+name;if(lock.packages?.[candidate])return {slot:candidate,entry:lock.packages[candidate]};
    if(!slot)throw Error('Dependency is absent from lock: '+name);
    const index=slot.lastIndexOf('/node_modules/');slot=index>=0?slot.slice(0,index):'';
  }
}
export async function productionInventory(root){
  const records=[],issues=[];
  for(const component of ['core','packages/protocol','web']){
    const manifest=path.join(root,component,'package.json'),lock=await json(path.join(root,component,'package-lock.json'));
    const seen=new Set();
    async function visit(parentFile,parentSlot,dependencies,optional=false){
      for(const name of Object.keys(dependencies??{})){
        if(name==='@voipgw/protocol'||name.startsWith('@node-rs/argon2-'))continue;
        let expected,resolved;
        try{expected=lockDependency(lock,parentSlot,name);if(expected.entry.link)continue;resolved=await resolvePackage(name,parentFile);}
        catch(error){if(!optional)issues.push({component,name,parentSlot,error:error.code??error.message});continue;}
        const identity=expected.slot+'|'+resolved.file;if(seen.has(identity))continue;seen.add(identity);
        const record={component,name,slot:expected.slot,locked:expected.entry.version,installed:resolved.metadata.version,directory:resolved.directory};records.push(record);
        if(record.locked!==record.installed)issues.push(record);
        await visit(resolved.file,expected.slot,resolved.metadata.dependencies);
        await visit(resolved.file,expected.slot,resolved.metadata.optionalDependencies,true);
      }
    }
    const metadata=await json(manifest);await visit(manifest,'',metadata.dependencies);await visit(manifest,'',metadata.optionalDependencies,true);
  }
  return {records,issues};
}
export async function assertProductionInputs(root){const result=await productionInventory(root);if(result.issues.length)throw Error('Production dependency preflight failed: '+JSON.stringify(result.issues));return result.records;}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const result=await productionInventory(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'));
 console.log(JSON.stringify({checked:result.records.length,issues:result.issues},null,2));if(result.issues.length)process.exitCode=1;
}
