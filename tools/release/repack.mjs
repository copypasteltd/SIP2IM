import { lstat, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedVersion, collectResources, freshDirectory, privateParents, regularBytes, sha256, targets, tarGzip, zipArchive } from './helpers.mjs';
const repository=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const usage='Usage: node tools/release/repack.mjs --version VERSION --stage-dir BUILT_ROOT --outdest FRESH_DIR [--verified REPORT.json ...] [--bundle native|web|backend|all] [--docs]';
export function repackArgs(args){
 if(args.length===1&&args[0]==='--help')return {help:true};
 const options={bundle:'native',verified:[],docs:false};const seen=new Set();
 for(let i=0;i<args.length;i++){
  const flag=args[i];if(flag==='--docs'){if(options.docs)throw Error('Repeated --docs.');options.docs=true;continue;}
  const key={'--version':'version','--stage-dir':'stageDir','--outdest':'outdest','--bundle':'bundle','--verified':'verified'}[flag];
  const value=args[++i];if(!key||!value||/[\x00-\x1f\x7f]/.test(value)||value.startsWith('--'))throw Error(usage);
  if(key==='verified')options.verified.push(path.resolve(value));else{if(seen.has(key))throw Error('Repeated option.');seen.add(key);options[key]=value;}
 }
 checkedVersion(options.version);if(!['native','web','backend','all'].includes(options.bundle))throw Error('Unknown bundle.');
 if(['native','all'].includes(options.bundle)&&!options.stageDir)throw Error('Native repacking needs --stage-dir.');
 if(!options.docs&&!options.outdest)throw Error('Packaging needs --outdest.');
 return {...options,...(options.stageDir?{stageDir:path.resolve(options.stageDir)}:{}),...(options.outdest?{outdest:path.resolve(options.outdest)}:{})};
}
export function documentForPackage(text,source,version){
 const resolve=target=>{
  if(/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target))return target;
  const [pathname,...hash]=target.split('#');const repoPath=path.posix.normalize(path.posix.join(path.posix.dirname(source),pathname));
  if(repoPath.startsWith('../')||path.posix.isAbsolute(repoPath))throw Error('Unsafe document reference.');
  const local={'docs/INSTALL.md':'INSTALL.md','docs/QUICKSTART.md':'QUICKSTART.md','README.md':'README.md'}[repoPath];
  return (local??'https://github.com/copypasteltd/SIP2IM/blob/v'+version+'/'+repoPath.split('/').map(encodeURIComponent).join('/'))+(hash.length?'#'+hash.join('#'):'');
 };
 return text.replace(/(!?\[[^\]\n]*\]\()([^()\n]+)(\))/g,(_m,a,b,c)=>a+resolve(b)+c)
  .replace(/(<(?:img|a)\b[^>]*\b(?:src|href)=["'])([^"']+)(["'])/gi,(_m,a,b,c)=>a+resolve(b)+c);
}
export function verifiedState(manifest,binary,reports){
 if(manifest.binary?.sha256!==sha256(binary)||manifest.binary.bytes!==binary.length)throw Error('Stage binary differs from its build manifest.');
 const platform=manifest.target==='windows-x64'?'win32':manifest.target==='linux-x64'?'linux':null;if(!platform)throw Error('Unknown native target.');
 const matching=reports.filter(x=>x.report.platform===platform);if(matching.length>1)throw Error('Multiple reports for one native target.');
 const state={...manifest.verification,platformAccounts:false};
 if(matching.length){const {report,digest}=matching[0];
  if(report.ok!==true||report.binarySha256!==manifest.binary.sha256||!Array.isArray(report.checks)||report.checks.some(x=>typeof x!=='string'))throw Error('Native acceptance is unsuccessful or belongs to another binary.');
  const required=['--version exits 0 without DB','--help exits 0 without DB','--self-test exits 0 without DB','Argon2id native self-test','database connection test succeeds','empty database initialization returns confirmed completion','chosen administrator signs in','native runtime graceful stop'];
  for(const check of required)if(!report.checks.includes(check))throw Error('Native acceptance is missing: '+check);
  state.nativeSmoke=true;state.postgres=true;state.acceptance={platform,reportSha256:digest,binarySha256:report.binarySha256,checks:report.checks.length};
 }
 return state;
}
async function json(file){return JSON.parse(await regularBytes(file,4*1024*1024));}
const entry=(name,bytes,mode=0o644)=>({name,bytes:Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes),mode});
async function currentDocuments(root,version){
 const files=[];
 for(const [source,name] of [['README.md','README.md'],['docs/INSTALL.md','INSTALL.md'],['docs/QUICKSTART.md','QUICKSTART.md']]){
  const bytes=await regularBytes(path.join(root,source),4*1024*1024);files.push(entry(name,documentForPackage(bytes.toString('utf8'),source,version)));
 }
 for(const [source,name] of [['LICENSE','LICENSE'],['THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.md'],['tools/release/BUN-LICENSE.md','BUN-LICENSE.md'],['deploy/config.example.toml','config.example.toml'],['tools/release/install-native.sh','install-native.sh'],['tools/release/install-native.ps1','install-native.ps1']])files.push(entry(name,await regularBytes(path.join(root,source),4*1024*1024),name.endsWith('.sh')?0o755:0o644));
 return files;
}
async function sourceTree(root,relative,pattern,entries){
 const directory=path.join(root,...relative.split('/'));await privateParents(directory);
 for(const name of (await readdir(directory)).sort()){
  const rel=relative+'/'+name,full=path.join(directory,name),stat=await lstat(full);
  if(stat.isSymbolicLink())throw Error('Source bundle refuses links: '+rel);
  if(/^(?:config[.]toml|platforms[.]toml|telegram[.]env|[.]env(?:[.].*)?)$/i.test(name)||/[.](?:session|key|pem|p12|pfx|jks|keystore)$/i.test(name))throw Error('Private state is not a source input: '+rel);
  if(stat.isDirectory()){
   if(/^(?:node_modules|__pycache__|tests?|__tests__|fixtures|secrets?|sessions?|credentials?)$/i.test(name))continue;
   if(!/^[A-Za-z0-9_.-]+$/.test(name))throw Error('Nonportable source directory.');await sourceTree(root,rel,pattern,entries);
  }else if(stat.isFile()&&pattern.test(name))entries.push(entry(rel,await regularBytes(full,32*1024*1024,true),name.endsWith('.sh')?0o755:0o644));
 }
}
function addManifest(entries,fields){
 const names=new Set();let total=0;
 for(const item of entries){if(names.has(item.name.toLowerCase()))throw Error('Bundle path collision.');names.add(item.name.toLowerCase());total+=item.bytes.length;}
 if(entries.length>8192||total>512*1024*1024)throw Error('Bundle budget exceeded.');
 const manifest={format:1,...fields,files:entries.map(x=>({path:x.name,bytes:x.bytes.length,sha256:sha256(x.bytes)}))};
 return [...entries,entry('bundle-manifest.json',JSON.stringify(manifest,null,2)+'\n')];
}
export async function prepareRepack(options,root=repository){
 const version=checkedVersion(options.version);if((await json(path.join(root,'package.json'))).version!==version)throw Error('Version must match root manifest.');
 const reports=[];for(const file of options.verified??[]){const bytes=await regularBytes(file,4*1024*1024);reports.push({report:JSON.parse(bytes),digest:sha256(bytes)});}
 if(reports.some(x=>!['win32','linux'].includes(x.report.platform)))throw Error('Unsupported acceptance report platform.');
 const docs=await currentDocuments(root,version),plans=[];
 if(['native','all'].includes(options.bundle)){
  await privateParents(options.stageDir);
  for(const target of Object.keys(targets)){
   const spec=targets[target],stage=path.join(options.stageDir,target),manifest=await json(path.join(stage,'release-manifest.json'));
   if(manifest.version!==version||manifest.target!==target||manifest.binary?.path!==spec.binary)throw Error('Stage manifest identity differs from release.');
   const binary=await regularBytes(path.join(stage,spec.binary)),verification=verifiedState(manifest,binary,reports);
   const finalManifest={...manifest,verification,repacked:true,packageFiles:docs.map(x=>({path:x.name,sha256:sha256(x.bytes)}))};
   const entries=[entry(spec.binary,binary,target==='linux-x64'?0o755:0o644),...docs,entry('DEPENDENCY-LICENSES.txt',await regularBytes(path.join(stage,'DEPENDENCY-LICENSES.txt'),16*1024*1024)),entry('release-manifest.json',JSON.stringify(finalManifest,null,2)+'\n')];
   plans.push({name:'sip2im-'+version+'-'+target+'.'+spec.archive,target,entries,verification});
  }
 }
 if(['web','all'].includes(options.bundle)){
  const {resources}=await collectResources(root),entries=[];
  for(const [name,value] of Object.entries(resources))if(name.startsWith('web/'))entries.push(entry('dist/'+name.slice(4),Buffer.from(value,'base64')));
  entries.push(...docs.filter(x=>!['README.md','config.example.toml','install-native.sh','install-native.ps1'].includes(x.name)));
  entries.push(entry('README.md','# SIP2IM '+version+' static Web\n\nThis ZIP contains only the built React management interface. It needs a running SIP2IM Core API/WebSocket service and same-origin hosting with SPA fallback. It is not a standalone server. Native Core/Web packages already contain this interface. Serve dist/ as the public root; never expose server configuration or source directories. See INSTALL.md and the versioned upstream documentation for setup.\n'));
  const stage=options.stageDir?path.join(options.stageDir,'windows-x64/DEPENDENCY-LICENSES.txt'):null;
  if(!stage)throw Error('Web notices need --stage-dir from the corresponding build.');
  entries.push(entry('DEPENDENCY-LICENSES.txt',await regularBytes(stage,16*1024*1024)));
  plans.push({name:'sip2im-'+version+'-web.zip',target:'web',entries:addManifest(entries,{name:'SIP2IM Web',version,runtime:'static browser assets; Core required separately'})});
 }
 if(['backend','all'].includes(options.bundle)){
  const entries=[];const fixed=['package.json','core/package.json','core/package-lock.json','core/tsconfig.json','packages/protocol/package.json','packages/protocol/package-lock.json','packages/protocol/tsconfig.json','adapters/README.md','adapters/qq/package.json','adapters/qq/package-lock.json','adapters/qq/README.md','adapters/telegram/pyproject.toml','adapters/telegram/README.md'];
  for(const relative of fixed)entries.push(entry(relative,await regularBytes(path.join(root,...relative.split('/')),8*1024*1024,true)));
  for(const [relative,pattern] of [['core/src',/\.ts$/],['core/dist',/\.(?:js|mjs|cjs|map|ts)$/],['core/migrations',/\.sql$/],['packages/protocol/src',/\.ts$/],['packages/protocol/dist',/\.(?:js|ts)$/],['adapters/qq/src',/\.(?:ts|mjs|js)$/],['adapters/telegram/src',/\.py$/],['deploy',/\.(?:sh|mjs|toml|conf|service|md)$/]])await sourceTree(root,relative,pattern,entries);
  if(!entries.some(x=>x.name==='core/dist/serve.js'))throw Error('Refresh Core dist before packaging: core/dist/serve.js is missing.');
  for(const required of ['adapters/qq/src/napcat-backend.mjs','adapters/qq/src/napcat-login.mjs','adapters/qq/src/qr-challenge.mjs','adapters/qq/src/koishi-voice.mjs','adapters/telegram/src/voipgw_tg/voice.py'])if(!entries.some(x=>x.name===required))throw Error('Missing current adapter source: '+required);
  entries.push(...docs.filter(x=>!['README.md','config.example.toml','install-native.sh','install-native.ps1'].includes(x.name)));
  entries.push(entry('README.md','# SIP2IM '+version+' backend source and Node dist\n\nThis is a source/review bundle, not a self-contained executable. Native Node 22/npm, target-compatible production dependencies, external PostgreSQL and a separately served Web build are required. No node_modules, Python environment, platform login/session, native voice dependency, QQ client, NapCat, Koishi, Asterisk or APK is included. The supplied deploy scripts are opt-in operational templates and are not run by unpacking this archive.\n\nFrom the extracted root install from each lock: npm ci --prefix packages/protocol --workspaces=false; npm run --prefix packages/protocol build --workspaces=false; npm ci --prefix core --workspaces=false; npm run --prefix core build --workspaces=false. Then follow INSTALL.md with explicit resource/config paths or use the native integrated package for the simplest supported first-run flow. Optional adapters need their own dependencies and Linux IPC; Telegram voice ntgcalls is optional and is not locked in pyproject.toml.\n'));
  plans.push({name:'sip2im-'+version+'-backend-source.tar.gz',target:'backend-source',entries:addManifest(entries,{name:'SIP2IM backend source',version,runtime:'Node/npm and external services required',excluded:['node_modules','Python wheels/environments','platform binaries and sessions','real configuration and secrets']})});
 }
 return plans;
}
export async function repack(options,root=repository){
 const plans=await prepareRepack(options,root);
 if(options.docs)return plans.map(p=>({archive:p.name,files:p.entries.length,bytes:p.entries.reduce((s,x)=>s+x.bytes.length,0),verification:p.verification,validatedOnly:true}));
 await freshDirectory(options.outdest);const summary=[];
 for(const plan of plans){const archive=plan.name.endsWith('.zip')?zipArchive(plan.entries):tarGzip(plan.entries);await writeFile(path.join(options.outdest,plan.name),archive,{flag:'wx',mode:0o600});const digest=sha256(archive);await writeFile(path.join(options.outdest,plan.name+'.sha256'),digest+'  '+plan.name+'\n',{flag:'wx',mode:0o600});summary.push({archive:plan.name,sha256:digest,bytes:archive.length,target:plan.target,verification:plan.verification});}
 await writeFile(path.join(options.outdest,'SHA256SUMS'),summary.map(x=>x.sha256+'  '+x.archive).join('\n')+'\n',{flag:'wx',mode:0o600});
 await writeFile(path.join(options.outdest,'repack-summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx',mode:0o600});return summary;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const options=repackArgs(process.argv.slice(2));console.log(options.help?usage:JSON.stringify(await repack(options),null,2));}catch(error){console.error(error.message);process.exitCode=1;}
}
