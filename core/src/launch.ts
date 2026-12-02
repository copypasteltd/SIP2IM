import { randomBytes } from 'node:crypto';
import { readFile, lstat, open, unlink } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/load.js';
import { privateDirectory, runtimeResources } from './release/resources.js';
import { releaseVersion } from './release/embedded.js';
import { registerStaticWeb } from './http/static-web.js';
import Fastify from 'fastify';
import { registerSetupRoutes, inspectSetupState, inspectInstalledState, SETUP_FILES } from './setup/index.js';

export interface LaunchOptions { dataDir:string; configPath:string; host:string; port:number; root:string; command:'serve'|'help'|'version'|'self-test' }
export function launchOptions(argv:string[], env:NodeJS.ProcessEnv=process.env):LaunchOptions {
  let dataDir=resolve(env.SIP2IM_DATA_DIR??'data'),configPath=env.VOIPGW_CONFIG,host='127.0.0.1',port=47860;
  let command:LaunchOptions['command']='serve';
  const args=[...argv];if(args[0]==='serve')args.shift();
  for(let i=0;i<args.length;i++){
    const a=args[i];
    if(a==='--help'||a==='-h'){command='help';continue;}
    if(a==='--version'){command='version';continue;}
    if(a==='--self-test'){command='self-test';continue;}
    const value=args[++i];if(!value)throw new Error('Missing command option value');
    if(a==='--data-dir')dataDir=resolve(value);
    else if(a==='--config')configPath=resolve(value);
    else if(a==='--host'&&/^(?:127\.0\.0\.1|0\.0\.0\.0|::1)$/.test(value))host=value;
    else if(a==='--port'&&/^\d{1,5}$/.test(value)&&Number(value)>0&&Number(value)<=65535)port=Number(value);
    else throw new Error('Unknown command option');
  }
  return {dataDir,configPath:resolve(configPath??join(dataDir,'config.toml')),host,port,root:resolve(dirname(fileURLToPath(import.meta.url)),'../..'),command};
}
async function exists(path:string){try{await lstat(path);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
async function setupToken(dataDir:string):Promise<string>{
  const path=join(dataDir,'setup.token');
  try{const f=await open(path,'wx',0o600);try{await f.writeFile(randomBytes(32).toString('base64url')+'\n');await f.sync();}finally{await f.close();}}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||(process.platform!=='win32'&&(s.mode&0o077)!==0))throw new Error('Private setup token required');
  const token=(await readFile(path,'utf8')).trim();if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw new Error('Invalid setup token file');
  return token;
}
export async function launch(options:LaunchOptions):Promise<void>{
  if(options.command==='version'){process.stdout.write('SIP2IM '+releaseVersion+'\n');return;}
  if(options.command==='help'){process.stdout.write('SIP2IM '+releaseVersion+'\nUsage: sip2im [serve] [--data-dir PATH] [--config PATH] [--host 127.0.0.1|0.0.0.0|::1] [--port 47860]\n       sip2im --version | --self-test | --help\nFirst start: open the local address, read data/setup.token locally, then complete the setup wizard. PostgreSQL is required separately.\n');return;}
  if(options.command==='self-test'){
    const {hashPassword,verifyPassword}=await import('./auth/service.js');
    const encoded=await hashPassword('SIP2IM synthetic self-test only');
    if(!await verifyPassword(encoded,'SIP2IM synthetic self-test only')||await verifyPassword(encoded,'wrong'))throw new Error('Native password self-test failed');
    process.stdout.write(JSON.stringify({ok:true,version:releaseVersion,platform:process.platform,arch:process.arch,password:'argon2id',runtime:'Bun' in globalThis?'bun':'node'})+'\n');return;
  }
  await privateDirectory(options.dataDir);
  const resources=await runtimeResources(options.dataDir,options.root);
  await privateDirectory(resources.assetsDir);
  process.env.VOIPGW_CONFIG=options.configPath;
  process.env.VOIPGW_MIGRATIONS=resources.migrationsDir;
  process.env.SIP2IM_SERVE_WEB='1';
  if(await exists(options.configPath)){
    if (await exists(join(options.dataDir,SETUP_FILES.started)) || await exists(join(options.dataDir,SETUP_FILES.failed)) || await exists(join(options.dataDir,SETUP_FILES.completed)) || await exists(join(options.dataDir,SETUP_FILES.lock))) {
      const state=await inspectInstalledState({configPath:options.configPath,dataDir:options.dataDir});
      if(state.phase!=='complete')throw new Error('Incomplete installation state; local recovery required');
    }
    const config=await loadConfig(options.configPath); // Invalid config fails closed; no setup reopening on DB/config failure.
    await privateDirectory(config.paths.run);
    process.env.SIP2IM_WEB_ROOT=resources.webDir;
    await import('./main.js');return;
  }
  const state=await inspectSetupState({configPath:options.configPath,dataDir:options.dataDir});
  if(state.phase!=='ready')throw new Error('Setup recovery required; existing installation state was not reset');
  const token=await setupToken(options.dataDir);
  let complete!:()=>void;
  const installed=new Promise<void>(r=>{complete=r;});
  const app=Fastify({logger:false,disableRequestLogging:true,bodyLimit:16384});
  await registerSetupRoutes(app,{...resources,...options,listenPort:options.port,listenHost:options.host,setupToken:token,
    stateGate:async()=> 'uninstalled' as const,
    onInstalled:async()=>{complete();},
  });
  await registerStaticWeb(app,resources.webDir,false);
  await app.listen({host:options.host,port:options.port});
  process.stdout.write('SIP2IM setup: http://'+(options.host==='0.0.0.0'?'127.0.0.1':options.host==='::1'?'[::1]':options.host)+':'+options.port+'/setup\nInitialization key: read '+join(options.dataDir,'setup.token')+' locally. Never share it or expose setup over untrusted HTTP.\n');
  let stop!:()=>void;const stopped=new Promise<void>(r=>{stop=r;});
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  const result=await Promise.race([installed.then(()=>true),stopped.then(()=>false)]);
  process.off('SIGINT',stop);process.off('SIGTERM',stop);
  await app.close();
  if(!result)return;
  await unlink(join(options.dataDir,'setup.token')).catch(()=>{});
  process.env.SIP2IM_WEB_ROOT=resources.webDir;
  const config=await loadConfig(options.configPath);await privateDirectory(config.paths.run);
  await import('./main.js');
}
