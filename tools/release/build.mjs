import { chmod, lstat, readdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertProductionInputs } from './check-inputs.mjs';
import { collectResources, downloadNative, freshDirectory, lockedNative, parseArgs, privateParents, regularBytes, sha256, targets, tarGzip, zipArchive } from './helpers.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const usage='Usage: node tools/release/build.mjs --target windows-x64|linux-x64|all --version VERSION --bun /absolute/bun --out-dir /absolute/fresh-output';
function child(exe,args,cwd=root,capture=false){
  const env={...process.env};for(const key of ['NODE_OPTIONS','NODE_PATH','BUN_OPTIONS','BUN_INSPECT','NAPI_RS_NATIVE_LIBRARY_PATH','NAPI_RS_FORCE_WASI','NODE_PG_FORCE_NATIVE'])delete env[key];
  env.BUN_CONFIG_NO_CLEAR_TERMINAL='1';
  const result=spawnSync(exe,args,{cwd,env,stdio:capture?'pipe':'inherit',encoding:'utf8',maxBuffer:16*1024*1024,timeout:1_800_000});
  if(result.error||result.status!==0)throw Error('Release subprocess failed: '+path.basename(exe)+' '+args[0],{cause:result.error??Error(result.stderr??'')});
  return result.stdout;
}
async function json(file){return JSON.parse(await regularBytes(file,8*1024*1024));}
async function put(file,bytes,mode=0o600){await writeFile(file,bytes,{flag:'wx',mode});}
async function notices(spec,nativeDir,inventory){
  const items=[],seen=new Set();
  for(const record of inventory){
    const key=record.name+'@'+record.locked;if(seen.has(key))continue;seen.add(key);
    const texts=[];
    for(const filename of (await readdir(record.directory)).sort())if(/^(?:licen[cs]e|copying|copyright|notice)(?:[._-].*)?$/i.test(filename)){
      const full=path.join(record.directory,filename),s=await lstat(full);if(s.isFile()&&!s.isSymbolicLink())texts.push(filename+'\n'+(await regularBytes(full,2*1024*1024,true)).toString('utf8'));
    }
    const metadata=JSON.parse(await regularBytes(path.join(record.directory,'package.json'),4*1024*1024,true));
    if(metadata.version!==record.locked)throw Error('Production input changed during build: '+key);
    items.push({name:record.name,version:record.locked,license:metadata.license??'UNKNOWN',texts});
  }
  const nativeTexts=[];
  for(const filename of await readdir(nativeDir))if(/^(?:licen[cs]e|notice|copyright)/i.test(filename))nativeTexts.push(filename+'\n'+(await regularBytes(path.join(nativeDir,filename),2*1024*1024)).toString('utf8'));
  items.push({name:spec.package,version:spec.version,license:'MIT',texts:nativeTexts});
  const bunLicense=(await regularBytes(path.join(root,'tools/release/BUN-LICENSE.md'),2*1024*1024)).toString('utf8');
  const heading='# Distributed runtime and npm notice collection\n\nGenerated from locked resolved production trees, including build-time Web dependencies. Presence does not assert each module survives bundling. The historical root inventory is also included; review obligations for the final artifact. Bun includes LGPL-licensed JavaScriptCore and other separately licensed runtime libraries; project MIT licensing does not replace these notices.\n\n';
  const text=heading+items.map(x=>'## '+x.name+' '+x.version+'\nDeclared license: '+x.license+'\n\n'+(x.texts.join('\n\n')||'No separate top-level license text was shipped by this package; see its upstream metadata and the parent package notice.')+'\n').join('\n')+'\n## Bun runtime\n\n'+bunLicense;
  return {text,items:items.map(({texts,...x})=>({...x,licenseFiles:texts.length}))};
}
export function packageGuide(text,version){
  return text.replace(/(!?\[[^\]\n]*\]\()([^()\n]+)(\))/g,(match,open,target,close)=>{
    if(/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target))return match;
    const [pathname,...hash]=target.split('#');
    if(['INSTALL.md','QUICKSTART.md'].includes(pathname))return match;
    const resolved=path.posix.normalize(path.posix.join('docs',pathname));
    if(resolved.startsWith('../')||path.posix.isAbsolute(resolved))throw Error('Unexpected guide link.');
    const remote='https://github.com/copypasteltd/SIP2IM/blob/v'+version+'/'+resolved.split('/').map(encodeURIComponent).join('/')+(hash.length?'#'+hash.join('#'):'');
    return open+remote+close;
  });
}
function readme(version,target){
  return '# SIP2IM '+version+' ('+target+')\n\n'+
    'Core, setup wizard, static Web and SQL migrations are embedded in the executable. No Node/npm install is needed at runtime. PostgreSQL is required separately. QQ, Telegram, Asterisk, platform clients, FFmpeg, Python and the Android APK are not bundled.\n\n'+
    'Verify the adjacent archive .sha256 from a trusted publisher, extract into a new directory, and keep the executable and data under your own account. On Linux use a native x86_64/glibc system (initial support target glibc 2.28+, subject to native distribution verification). This is a Bun baseline build; musl/Alpine and other CPU architectures are not covered. Windows x64 supports Core/Web with adapters and SIP disabled; platform IPC currently requires Linux.\n\n'+
    'Start manually: '+(target==='windows-x64'?'.\\sip2im.exe':'./sip2im')+' serve --data-dir '+(target==='windows-x64'?'C:\\SIP2IM-data':'/absolute/private/data')+' --host 127.0.0.1 --port 47860\n\n'+
    'Open http://127.0.0.1:47860/setup. Read setup.token locally in the chosen data directory and complete setup using a dedicated PostgreSQL database. Setup/migrations change that database. Keep the token, configuration, platform sessions and backups private. Do not expose first setup to an untrusted network. Restart uses the existing private configuration; data is retained across upgrades.\n\n'+
    'Offline smoke commands: --help, --version, --self-test. The password self-test does not read the database. Successful compilation or this test does not validate PostgreSQL, SIP, real accounts, devices or two-way voice.\n\n'+
    'Optional process management: install-native.sh registers a systemd --user unit; install-native.ps1 registers a current-user logon task (not a Windows Service). Registration never starts the app. Start/Stop/Status/Remove are explicit actions. Removal retains data. Read the included INSTALL.md and QUICKSTART.md. Bun runtime licensing is described in BUN-LICENSE.md; the MIT application does not replace runtime license obligations. Back up PostgreSQL and the private data directory before upgrades.\n';
}
export async function buildRelease(options){
  const manifest=await json(path.join(root,'package.json'));
  if(options.version!==manifest.version)throw Error('Release version must match package.json.');
  await privateParents(root);await regularBytes(options.bun,512*1024*1024);
  const bunVersion=child(options.bun,['--version'],root,true).trim();
  if(bunVersion!=='1.4.5')throw Error('Use reviewed Bun 1.4.5; got '+bunVersion);
  const resourceData=await collectResources(root),lock=await json(path.join(root,'core/package-lock.json'));
  // These are the real reviewed guides, not generated placeholders. Keep both local cross-links.
  const guides={};
  for(const name of ['INSTALL.md','QUICKSTART.md'])guides[name]=packageGuide((await regularBytes(path.join(root,'docs',name))).toString('utf8'),options.version);
  await regularBytes(path.join(root,'core/src/serve.ts'));
  const inventory=await assertProductionInputs(root); // Fail before downloading or invoking the compiler.
  await freshDirectory(options.outDir);
  const deps=await freshDirectory(path.join(options.outDir,'release-deps'));
  const selected=options.target==='all'?Object.keys(targets):[options.target],outputs=[];
  for(const target of selected){
    const spec=lockedNative(lock,target),nativeDir=path.join(deps,target);
    const fetchNative=options.nativeCache ? async()=>new Response(await regularBytes(path.join(options.nativeCache,target,'source.tgz'),32*1024*1024)) : fetch;
    const nativeBinding=await downloadNative(spec,nativeDir,fetchNative);
    const stage=await freshDirectory(path.join(options.outDir,target));
    const outfile=path.join(stage,spec.binary),metafile=path.join(options.outDir,target+'-metafile.json');
    const config={root,version:options.version,resources:resourceData.resources,nativeBinding,bunTarget:spec.bun,outfile,metafile};
    const configFile=path.join(options.outDir,target+'-build.json');await put(configFile,JSON.stringify(config));
    child(options.bun,[path.join(root,'tools/release/build-worker.mjs'),configFile]);
    if(target==='linux-x64')await chmod(outfile,0o755);
    const binary=await regularBytes(outfile),nativeBytes=await regularBytes(nativeBinding);
    const collected=await notices(spec,nativeDir,inventory);
    const record={format:1,name:'SIP2IM',version:options.version,target,bunVersion,compileTarget:spec.bun,
      native:{package:spec.package,version:spec.version,source:spec.url,integrity:spec.integrity,sha256:sha256(nativeBytes),embedded:true},
      binary:{path:spec.binary,bytes:binary.length,sha256:sha256(binary)},resources:resourceData.records,dependencies:collected.items,
      external:['PostgreSQL','optional QQ/Telegram/Asterisk and platform runtimes'],verification:{compiled:true,nativeSmoke:false,postgres:false,platformAccounts:false}};
    if((target==='windows-x64'&&process.platform==='win32')||(target==='linux-x64'&&process.platform==='linux'&&process.arch==='x64')){
      for(const option of ['--version','--help','--self-test'])child(outfile,[option],stage);
      record.verification.nativeSmoke=true;
    }
    const files=[{name:spec.binary,bytes:binary,mode:target==='linux-x64'?0o755:0o644}];
    const add=async(name,bytes,mode=0o644)=>{await put(path.join(stage,name),bytes,mode);files.push({name,bytes:Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes),mode});};
    await add('README.md',readme(options.version,target));
    for(const name of ['LICENSE','THIRD_PARTY_NOTICES.md'])await add(name,await regularBytes(path.join(root,name)));
    await add('DEPENDENCY-LICENSES.txt',collected.text);
    await add('BUN-LICENSE.md',await regularBytes(path.join(root,'tools/release/BUN-LICENSE.md')));
    await add('config.example.toml',await regularBytes(path.join(root,'deploy/config.example.toml')));
    for(const name of ['install-native.sh','install-native.ps1'])await add(name,await regularBytes(path.join(root,'tools/release',name)),name.endsWith('.sh')?0o755:0o644);
    for(const [name,text] of Object.entries(guides))await add(name,text);
    await add('release-manifest.json',JSON.stringify(record,null,2)+'\n');
    const basename='sip2im-'+options.version+'-'+target+'.'+spec.archive;
    const archive=target==='windows-x64'?zipArchive(files):tarGzip(files);
    await put(path.join(options.outDir,basename),archive);
    await put(path.join(options.outDir,basename+'.sha256'),sha256(archive)+'  '+basename+'\n');
    outputs.push({archive:basename,sha256:sha256(archive),target,nativeSmoke:record.verification.nativeSmoke});
  }
  await put(path.join(options.outDir,'release-summary.json'),JSON.stringify(outputs,null,2)+'\n');
  return outputs;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{const options=parseArgs(process.argv.slice(2));if(options.help)console.log(usage);else console.log(JSON.stringify(await buildRelease(options),null,2));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
