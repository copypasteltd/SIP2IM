import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { assertProductionInputs, productionInventory } from './check-inputs.mjs';
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'sip2im-inputs-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const component of ['core','packages/protocol','web']){await mkdir(path.join(root,component),{recursive:true});await writeFile(path.join(root,component,'package.json'),JSON.stringify({name:component,dependencies:component==='core'?{alpha:'^1.0.0'}:{}}));await writeFile(path.join(root,component,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{},...(component==='core'?{'node_modules/alpha':{version:'1.0.0'},'node_modules/beta':{version:'2.0.0'}}:{})}}));}
 return root;
}
async function packageAt(root,relative,name,version,dependencies={}){const dir=path.join(root,relative);await mkdir(dir,{recursive:true});await writeFile(path.join(dir,'package.json'),JSON.stringify({name,version,main:'index.js',exports:'./index.js',dependencies}));await writeFile(path.join(dir,'index.js'),'throw new Error("dependency code must not execute during inventory");');return dir;}
test('resolves exports-restricted package metadata without executing dependency entrypoints',async t=>{
 const root=await fixture(t);await packageAt(root,'core/node_modules/alpha','alpha','1.0.0',{beta:'^2.0.0'});await packageAt(root,'core/node_modules/beta','beta','2.0.0');
 const records=await assertProductionInputs(root);assert.equal(records.length,2);assert.equal(records[0].installed,'1.0.0');
});
test('finds a drifted transitive dependency rather than accepting matching direct package versions',async t=>{
 const root=await fixture(t);await packageAt(root,'core/node_modules/alpha','alpha','1.0.0',{beta:'^2.0.0'});await packageAt(root,'core/node_modules/beta','beta','2.0.1');
 const result=await productionInventory(root);assert.equal(result.issues.length,1);assert.equal(result.issues[0].name,'beta');assert.equal(result.issues[0].locked,'2.0.0');assert.equal(result.issues[0].installed,'2.0.1');await assert.rejects(assertProductionInputs(root),/preflight failed/);
});
test('supports package-manager junction layouts and inspects the actual linked dependency graph',async t=>{
 const root=await fixture(t);const alpha=await packageAt(root,'store/alpha/node_modules/alpha','alpha','1.0.0',{beta:'^2.0.0'});const beta=await packageAt(root,'store/beta/node_modules/beta','beta','2.0.0');
 await mkdir(path.join(root,'core/node_modules'));try{await symlink(alpha,path.join(root,'core/node_modules/alpha'),'junction');await symlink(beta,path.join(root,'store/alpha/node_modules/beta'),'junction');}catch(error){if(error.code==='EPERM'){t.skip('junction creation not available');return;}throw error;}
 const records=await assertProductionInputs(root);assert.equal(records.length,2);assert.ok(records.every(x=>x.directory.startsWith(path.join(root,'store'))));
});
test('reports a missing locked runtime dependency before any compiler can start',async t=>{
 const root=await fixture(t),result=await productionInventory(root);assert.equal(result.issues.length,1);assert.equal(result.issues[0].name,'alpha');await assert.rejects(assertProductionInputs(root),/preflight failed/);
});
