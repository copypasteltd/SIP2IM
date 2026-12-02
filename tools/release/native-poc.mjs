import { rename, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadNative, freshDirectory, lockedNative, parseArgs, regularBytes, targets } from './helpers.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const options=parseArgs(process.argv.slice(2));
if(options.help){console.log('Use build.mjs arguments; downloads only locked target Argon2 packages and compiles an isolated password fixture.');process.exit(0);}
await regularBytes(options.bun);await freshDirectory(options.outDir);
const lock=JSON.parse(await regularBytes(path.join(root,'core/package-lock.json')));
const deps=await freshDirectory(path.join(options.outDir,'release-deps'));
const entrypoint=path.join(options.outDir,'argon2-poc.mjs');
await writeFile(entrypoint,'import {hash,verify,Algorithm} from "@node-rs/argon2";\nconst password="SIP2IM synthetic native-only test";\nconst encoded=await hash(password,{algorithm:Algorithm.Argon2id,memoryCost:19456,timeCost:2,parallelism:1});\nif(!encoded.startsWith("$argon2id$")||!await verify(encoded,password)||await verify(encoded,"wrong"))throw new Error("Argon2 native test failed");\nconsole.log(JSON.stringify({ok:true,platform:process.platform,arch:process.arch,algorithm:"argon2id"}));\n',{flag:'wx',mode:0o600});
function run(exe,args,cwd){const env={...process.env};for(const k of ['NODE_OPTIONS','NODE_PATH','BUN_OPTIONS','NAPI_RS_NATIVE_LIBRARY_PATH','NAPI_RS_FORCE_WASI'])delete env[k];const r=spawnSync(exe,args,{cwd,env,stdio:'inherit',timeout:300000});if(r.error||r.status!==0)throw r.error??Error('Native POC subprocess failed');}
for(const target of options.target==='all'?Object.keys(targets):[options.target]){
 const spec=lockedNative(lock,target),fetchNative=options.nativeCache ? async()=>new Response(await regularBytes(path.join(options.nativeCache,target,'source.tgz'),32*1024*1024)) : fetch;
 const nativeBinding=await downloadNative(spec,path.join(deps,target),fetchNative);
 const stage=await freshDirectory(path.join(options.outDir,target));
 const config={root,version:options.version,entrypoint,resources:{},nativeBinding,bunTarget:spec.bun,outfile:path.join(stage,spec.binary),metafile:path.join(options.outDir,target+'-metafile.json')};
 const configFile=path.join(options.outDir,target+'-poc.json');await writeFile(configFile,JSON.stringify(config),{flag:'wx',mode:0o600});
 run(options.bun,[path.join(root,'tools/release/build-worker.mjs'),configFile],root);
 const native=(target==='windows-x64'&&process.platform==='win32')||(target==='linux-x64'&&process.platform==='linux'&&process.arch==='x64');
 if(native){await rename(nativeBinding,nativeBinding+'.hidden');try{run(config.outfile,[],stage);}finally{await rename(nativeBinding+'.hidden',nativeBinding);}}else console.log('Cross-compiled '+target+'; native execution still required.');
}
