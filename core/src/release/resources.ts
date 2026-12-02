import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { embeddedResources } from './embedded.js';

export async function privateDirectory(directory: string): Promise<string> {
  const path=resolve(directory);
  await mkdir(path,{recursive:true,mode:0o700});
  const s=await lstat(path);
  if (!s.isDirectory() || s.isSymbolicLink() || (process.platform!=='win32' && ((s.mode&0o077)!==0 || s.uid!==process.getuid?.()))) throw new Error('Private data directory required');
  if (await realpath(path)!==path) throw new Error('Symlinked data directories are not supported');
  return path;
}
const sha=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex');

export async function runtimeResources(dataDir:string, root:string):Promise<{webDir:string;migrationsDir:string;assetsDir:string}> {
  const names=Object.keys(embeddedResources).sort();
  if (!names.length) return {webDir:resolve(root,'web/dist'),migrationsDir:resolve(root,'core/migrations'),assetsDir:resolve(dataDir,'assets')};
  const digest=sha(names.map(n=>n+':'+sha(Buffer.from(embeddedResources[n]!, 'base64'))).join('\n'));
  const base=await privateDirectory(join(dataDir,'resources'));
  const target=await privateDirectory(join(base,digest));
  for(const name of names){
    if(!/^(web\/(?:index\.html|assets\/[A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+\.(?:png|ico))|migrations\/\d{4}_[a-z0-9_]+\.sql)$/.test(name))throw new Error('Unexpected embedded resource path');
    const bytes=Buffer.from(embeddedResources[name]!, 'base64');
    const path=join(target,name);await privateDirectory(dirname(path));
    try {const f=await open(path,'wx',0o600);try{await f.writeFile(bytes);await f.sync();}finally{await f.close();}}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    const meta=await lstat(path);
    if(!meta.isFile()||meta.isSymbolicLink()||sha(await readFile(path))!==sha(bytes))throw new Error('Embedded resource integrity check failed');
  }
  return {webDir:join(target,'web'),migrationsDir:join(target,'migrations'),assetsDir:resolve(dataDir,'assets')};
}
