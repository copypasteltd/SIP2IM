import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { sha256 } from './helpers.mjs';
import { documentForPackage, prepareRepack, repack, repackArgs, verifiedState } from './repack.mjs';
const checks=['--version exits 0 without DB','--help exits 0 without DB','--self-test exits 0 without DB','Argon2id native self-test','database connection test succeeds','empty database initialization returns confirmed completion','chosen administrator signs in','native runtime graceful stop'];
const binary=Buffer.from('synthetic binary');
function manifest(target){return {format:1,name:'SIP2IM',version:'0.1.0',target,binary:{path:target==='windows-x64'?'sip2im.exe':'sip2im',bytes:binary.length,sha256:sha256(binary)},resources:[],verification:{compiled:true,nativeSmoke:false,postgres:false,platformAccounts:true}};}
function report(platform){return {report:{platform,binarySha256:sha256(binary),ok:true,checks},digest:'a'.repeat(64)};}
async function put(root,name,bytes){const full=path.join(root,...name.split('/'));await mkdir(path.dirname(full),{recursive:true});await writeFile(full,bytes);}
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'sip2im-repack-'));t.after(()=>rm(root,{recursive:true,force:true}));for(const [name,bytes]of Object.entries({'package.json':JSON.stringify({version:'0.1.0'}),'README.md':'# current README\n[Guide](docs/INSTALL.md) <img src="docs/media/demo.png">','docs/INSTALL.md':'# current INSTALL\n[Quick](QUICKSTART.md)','docs/QUICKSTART.md':'# current QUICKSTART\n[Guide](INSTALL.md)','LICENSE':'current MIT','THIRD_PARTY_NOTICES.md':'current notices','tools/release/BUN-LICENSE.md':'Bun JavaScriptCore license','deploy/config.example.toml':'password=""','tools/release/install-native.sh':'# shell','tools/release/install-native.ps1':'# ps'}))await put(root,name,bytes);
 const stage=path.join(root,'built');for(const target of ['linux-x64','windows-x64']){const m=manifest(target);await put(stage,target+'/'+m.binary.path,binary);await put(stage,target+'/release-manifest.json',JSON.stringify(m));await put(stage,target+'/DEPENDENCY-LICENSES.txt','built exact dependency license text');await put(stage,target+'/INSTALL.md','obsolete staged INSTALL');}
 return {root,stage};}
test('repack CLI keeps verification reports separate and docs mode has no output requirement',()=>{
 const options=repackArgs(['--version','0.1.0','--stage-dir','stage','--verified','linux.json','--verified','windows.json','--docs']);assert.equal(options.docs,true);assert.equal(options.verified.length,2);assert.equal(options.outdest,undefined);
 assert.throws(()=>repackArgs(['--version','0.1.0','--stage-dir','stage']),/outdest/);assert.throws(()=>repackArgs(['--version','0.1.0','--bundle','unknown','--docs']));
});
test('promotes only digest-matched successful native and PostgreSQL evidence',()=>{
 const m=manifest('linux-x64'),state=verifiedState(m,binary,[report('linux')]);assert.equal(state.nativeSmoke,true);assert.equal(state.postgres,true);assert.equal(state.platformAccounts,false);assert.equal(state.acceptance.checks,8);
 const unchanged=verifiedState(m,binary,[]);assert.equal(unchanged.nativeSmoke,false);assert.equal(unchanged.postgres,false);assert.equal(unchanged.platformAccounts,false);
 assert.throws(()=>verifiedState(m,Buffer.from('changed'),[report('linux')]),/binary differs/);
 assert.throws(()=>verifiedState(m,binary,[{...report('linux'),report:{...report('linux').report,binarySha256:'b'.repeat(64)}}]),/another binary/);
 assert.throws(()=>verifiedState(m,binary,[{...report('linux'),report:{...report('linux').report,checks:[]}}]),/missing/);
 assert.throws(()=>verifiedState(m,binary,[report('linux'),report('linux')]),/Multiple/);
});
test('current repository documents replace old stage documents, including HTML image links',async t=>{
 const {root,stage}=await fixture(t),plans=await prepareRepack({version:'0.1.0',stageDir:stage,bundle:'native',verified:[]},root);assert.equal(plans.length,2);
 for(const plan of plans){const install=plan.entries.find(x=>x.name==='INSTALL.md').bytes.toString();assert.ok(install.includes('current INSTALL'));assert.ok(!install.includes('obsolete'));const readme=plan.entries.find(x=>x.name==='README.md').bytes.toString();assert.ok(readme.includes('[Guide](INSTALL.md)'));assert.ok(readme.includes('/blob/v0.1.0/docs/media/demo.png'));}
});
test('docs-only validation writes nothing and changed binary fails before output creation',async t=>{
 const {root,stage}=await fixture(t),outdest=path.join(root,'final');const options={version:'0.1.0',stageDir:stage,bundle:'native',verified:[],docs:true,outdest};const result=await repack(options,root);assert.equal(result[0].validatedOnly,true);await assert.rejects(readFile(path.join(outdest,'SHA256SUMS')),{code:'ENOENT'});
 await put(stage,'linux-x64/sip2im','changed bytes');await assert.rejects(repack({...options,docs:false},root),/binary differs/);await assert.rejects(readFile(path.join(outdest,'SHA256SUMS')),{code:'ENOENT'});
});
test('writes native packages into a fresh destination and never overwrites final output',async t=>{
 const {root,stage}=await fixture(t),outdest=path.join(root,'final'),options={version:'0.1.0',stageDir:stage,bundle:'native',verified:[],outdest};const summary=await repack(options,root);assert.equal(summary.length,2);assert.equal(summary[0].target,'linux-x64');assert.ok((await readFile(path.join(outdest,'SHA256SUMS'),'utf8')).includes('sip2im-0.1.0-windows-x64.zip'));await assert.rejects(repack(options,root),{code:'EEXIST'});
});
test('separate Web package includes complete dist and dependency license text',async t=>{
 const {root,stage}=await fixture(t);
 for(const [name,text]of Object.entries({'web/dist/index.html':'<script src="/assets/index-12345678.js"></script>','web/dist/assets/index-12345678.js':'script','web/dist/assets/capture.worklet-12345678.js':'capture','web/dist/assets/playback.worklet-12345678.js':'playback','web/dist/favicon.ico':'icon','core/migrations/0001_init.sql':'SELECT 1;'}))await put(root,name,text);
 const [plan]=await prepareRepack({version:'0.1.0',stageDir:stage,bundle:'web',verified:[]},root);assert.equal(plan.name,'sip2im-0.1.0-web.zip');assert.ok(plan.entries.some(x=>x.name==='dist/favicon.ico'));assert.ok(plan.entries.some(x=>x.name==='DEPENDENCY-LICENSES.txt'));assert.ok(plan.entries.find(x=>x.name==='README.md').bytes.toString().includes('not a standalone server'));assert.ok(plan.entries.some(x=>x.name==='bundle-manifest.json'));
});
test('backend review bundle contains complete current adapter modules and rejects private deploy state',async t=>{
 const {root,stage}=await fixture(t);
 const fixed=['core/package.json','core/package-lock.json','core/tsconfig.json','packages/protocol/package.json','packages/protocol/package-lock.json','packages/protocol/tsconfig.json','adapters/README.md','adapters/qq/package.json','adapters/qq/package-lock.json','adapters/qq/README.md','adapters/telegram/pyproject.toml','adapters/telegram/README.md'];for(const name of fixed)await put(root,name,'synthetic review input');
 const trees=['core/src/main.ts','core/dist/serve.js','core/migrations/0001_init.sql','core/migrations/0039_email_current_state.sql','core/migrations/0040_email_alert_current.sql','core/migrations/0041_login_retired_unknown.sql','core/src/email/runtime.ts','packages/protocol/src/index.ts','packages/protocol/dist/index.js','adapters/qq/src/napcat-backend.mjs','adapters/qq/src/business-result.mjs','adapters/qq/src/main.mjs','adapters/qq/src/napcat-login.mjs','adapters/qq/src/qr-challenge.mjs','adapters/qq/src/koishi-voice.mjs','adapters/telegram/src/voipgw_tg/voice.py','adapters/telegram/src/voipgw_tg/pcm_framing.py'];for(const name of trees)await put(root,name,'synthetic review source');
 await put(root,'adapters/qq/node_modules/private.js','excluded');await put(root,'adapters/telegram/src/voipgw_tg/__pycache__/private.py','excluded');
 const [plan]=await prepareRepack({version:'0.1.0',stageDir:stage,bundle:'backend',verified:[]},root);assert.equal(plan.name,'sip2im-0.1.0-backend-source.tar.gz');for(const name of trees)assert.ok(plan.entries.some(x=>x.name===name),name);assert.ok(!plan.entries.some(x=>x.name.includes('node_modules')||x.name.includes('__pycache__')));assert.ok(plan.entries.find(x=>x.name==='README.md').bytes.toString().includes('not a self-contained executable'));
 await put(root,'deploy/config.toml','synthetic private state');await assert.rejects(prepareRepack({version:'0.1.0',stageDir:stage,bundle:'backend',verified:[]},root),/Private state/);
});
test('package links preserve included guides and version remote repository references',()=>{
 const converted=documentForPackage('[Guide](docs/INSTALL.md#english) <img src="docs/media/logo.png"> [Src](core/src/main.ts)','README.md','0.1.0');assert.ok(converted.includes('(INSTALL.md#english)'));assert.ok(converted.includes('src="https://github.com/copypasteltd/SIP2IM/blob/v0.1.0/docs/media/logo.png"'));assert.ok(converted.includes('/v0.1.0/core/src/main.ts'));
});
