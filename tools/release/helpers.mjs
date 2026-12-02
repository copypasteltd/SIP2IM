import { createHash, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync, deflateRawSync } from 'node:zlib';

export const targets = Object.freeze({
  'linux-x64': { bun: 'bun-linux-x64-baseline', package: '@node-rs/argon2-linux-x64-gnu', binding: 'argon2.linux-x64-gnu.node', binary: 'sip2im', archive: 'tar.gz' },
  'windows-x64': { bun: 'bun-windows-x64-baseline', package: '@node-rs/argon2-win32-x64-msvc', binding: 'argon2.win32-x64-msvc.node', binary: 'sip2im.exe', archive: 'zip' },
});
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function checkedVersion(value) {
  if (typeof value !== 'string' || value.length > 64 || !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(value) ||
      value.split('-').slice(1).join('-').split('.').some(p => /^0[0-9]+$/.test(p))) throw Error('Use explicit SemVer without build metadata.');
  return value;
}
export function parseArgs(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = { '--target':'target', '--version':'version', '--bun':'bun', '--out-dir':'outDir', '--native-cache':'nativeCache' }[args[i]];
    if (!key || Object.hasOwn(options, key) || !args[i + 1] || /[\x00-\x1f\x7f]/.test(args[i + 1])) throw Error('Invalid release arguments.');
    options[key] = args[i + 1];
  }
  if (!options.bun || !options.outDir || !['all', ...Object.keys(targets)].includes(options.target)) throw Error('Select --target, --version, --bun and --out-dir.');
  checkedVersion(options.version);
  return { ...options, bun:path.resolve(options.bun), outDir:path.resolve(options.outDir), ...(options.nativeCache?{nativeCache:path.resolve(options.nativeCache)}:{}) };
}
export async function regularBytes(file, maxBytes = 512 * 1024 * 1024, allowHardlinks = false) {
  const before = await lstat(file, { bigint:true });
  if (!before.isFile() || before.isSymbolicLink() || (!allowHardlinks && before.nlink !== 1n) || before.size > BigInt(maxBytes)) throw Error('Expected a bounded regular release input: ' + file);
  const same = s => ['dev','ino','size','mtimeNs','ctimeNs','nlink'].every(k => before[k] === s[k]);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!same(await handle.stat({ bigint:true }))) throw Error('Release input changed: ' + file);
    const bytes = await handle.readFile();
    if (!same(await handle.stat({ bigint:true })) || !same(await lstat(file,{bigint:true}))) throw Error('Release input changed: ' + file);
    return bytes;
  } finally { await handle.close(); }
}
export async function privateParents(directory) {
  const absolute = path.resolve(directory), root = path.parse(absolute).root;
  if (process.platform === 'win32' && root.startsWith('\\\\')) throw Error('Use a local filesystem.');
  let current = root;
  for (const part of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Symlinked release directories are not supported.');
  }
  return absolute;
}
export async function freshDirectory(directory) {
  await privateParents(path.dirname(directory));
  await mkdir(directory, { mode:0o700 });
  return directory;
}
export function checkIntegrity(bytes, integrity) {
  const match = /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(integrity ?? '');
  if (!match) throw Error('Expected one locked sha512 integrity.');
  const expected = Buffer.from(match[1], 'base64'), actual = createHash('sha512').update(bytes).digest();
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw Error('Dependency integrity mismatch.');
}
export function lockedNative(lock, target) {
  const spec = targets[target];
  if (!spec || lock.lockfileVersion !== 3) throw Error('Expected a supported target and npm v3 lock.');
  const item = lock.packages?.['node_modules/' + spec.package];
  const parent = lock.packages?.['node_modules/@node-rs/argon2'];
  const expectedUrl = 'https://registry.npmjs.org/' + spec.package + '/-/' + spec.package.split('/')[1] + '-' + item?.version + '.tgz';
  if (!item || item.version !== parent?.version || parent.optionalDependencies?.[spec.package] !== item.version || item.resolved !== expectedUrl || item.license !== 'MIT') throw Error('Native dependency is missing or differs from the Core lock.');
  if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(item.integrity)) throw Error('Native lock integrity is missing.');
  return { ...spec, version:item.version, url:item.resolved, integrity:item.integrity };
}
function field(bytes, from, length) { return bytes.toString('utf8',from,from+length).split('\0',1)[0]; }
function tarNumber(bytes, from, length) {
  const value=field(bytes,from,length).trim();
  if (!/^[0-7]+$/.test(value)) throw Error('Unsupported tar number.');
  const number=Number.parseInt(value,8); if(!Number.isSafeInteger(number)) throw Error('Tar integer overflow.'); return number;
}
export function readDependencyTarball(archive, spec) {
  checkIntegrity(archive, spec.integrity);
  const tar = gunzipSync(archive,{maxOutputLength:64*1024*1024});
  const files = new Map(); let offset = 0, count = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset,offset+512);
    if(header.every(b=>b===0)) { if(tar.subarray(offset).some(b=>b!==0))throw Error('Trailing tar data.'); break; }
    if(++count>64) throw Error('Native tar entry limit exceeded.');
    const checksum=header.reduce((s,b,i)=>s+(i>=148&&i<156?32:b),0);
    if(tarNumber(header,148,8)!==checksum)throw Error('Tar checksum mismatch.');
    const prefix=field(header,345,155), name=(prefix?prefix+'/':'')+field(header,0,100);
    if(!/^package\/[A-Za-z0-9_.-]+$/.test(name) || name.includes('..') || files.has(name.toLowerCase()))throw Error('Unsafe or duplicate native tar path.');
    const type=header[156], size=tarNumber(header,124,12);
    if(type!==0&&type!==48)throw Error('Only regular native tar entries are accepted.');
    if(size>32*1024*1024||offset+512+size>tar.length)throw Error('Truncated or oversized native tar entry.');
    files.set(name.toLowerCase(),{ name, bytes:Buffer.from(tar.subarray(offset+512,offset+512+size)) });
    offset+=512+Math.ceil(size/512)*512;
  }
  if(offset+512>tar.length)throw Error('Missing tar terminator.');
  const metadata=files.get('package/package.json');
  if(!metadata)throw Error('Missing native package manifest.');
  const manifest=JSON.parse(metadata.bytes);
  if(manifest.name!==spec.package||manifest.version!==spec.version||manifest.main!==spec.binding)throw Error('Native package manifest mismatch.');
  if(!files.has('package/'+spec.binding))throw Error('Missing target native binding.');
  return [...files.values()];
}
export async function downloadNative(spec, destination, fetchImpl = fetch) {
  await freshDirectory(destination);
  const response=await fetchImpl(spec.url,{redirect:'error',signal:AbortSignal.timeout(60_000)});
  if(!response.ok)throw Error('Native package download failed: HTTP '+response.status);
  const body=response.body?.getReader(); if(!body)throw Error('Missing native response body.');
  const chunks=[];let total=0;
  try { for(;;){const {done,value}=await body.read();if(done)break;total+=value.length;if(total>32*1024*1024)throw Error('Native download size exceeded.');chunks.push(Buffer.from(value));} }
  finally {body.releaseLock();}
  const archive=Buffer.concat(chunks), files=readDependencyTarball(archive,spec);
  await writeFile(path.join(destination,'source.tgz'),archive,{flag:'wx',mode:0o600});
  for(const {name,bytes} of files)await writeFile(path.join(destination,name.slice('package/'.length)),bytes,{flag:'wx',mode:0o600});
  return path.join(destination,spec.binding);
}
function safeResource(relative, web) {
  if(web)return relative==='index.html'||/^assets\/[A-Za-z0-9_.-]+\.(?:js|css|woff2?|ttf|svg|png|ico|webp)$/.test(relative)||/^[A-Za-z0-9_.-]+\.(?:png|ico)$/.test(relative);
  return /^[0-9]{4}_[a-z0-9_]+\.sql$/.test(relative);
}
export async function collectResources(root) {
  const resources={}, records=[], versions=new Set(), folded=new Set();let total=0;
  async function visit(directory, relative, web) {
    await privateParents(directory);
    for(const name of (await readdir(directory)).sort()){
      const rel=relative?relative+'/'+name:name, full=path.join(directory,name), stat=await lstat(full);
      if(stat.isSymbolicLink())throw Error('Symlink resource is forbidden.');
      if(stat.isDirectory()){if(!web||rel!=='assets')throw Error('Unexpected resource directory: '+rel);await visit(full,rel,web);continue;}
      if(!safeResource(rel,web))throw Error('Unexpected resource: '+rel);
      const key=(web?'web/':'migrations/')+rel;
      if(folded.has(key.toLowerCase()))throw Error('Case-insensitive resource collision.');folded.add(key.toLowerCase());
      if(!web){const version=Number(name.slice(0,4));if(versions.has(version))throw Error('Duplicate migration version.');versions.add(version);}
      const bytes=await regularBytes(full,32*1024*1024);total+=bytes.length;
      if(total>128*1024*1024||records.length>=4096)throw Error('Resource budget exceeded.');
      resources[key]=bytes.toString('base64'); records.push({path:key,bytes:bytes.length,sha256:sha256(bytes)});
    }
  }
  await visit(path.join(root,'web/dist'),'',true); await visit(path.join(root,'core/migrations'),'',false);
  if(!resources['web/index.html']||!versions.has(1))throw Error('Web build or initial migration is missing.');
  const html=Buffer.from(resources['web/index.html'],'base64').toString('utf8');
  for(const match of html.matchAll(/(?:src|href)=["']\/([^"'?#]+)(?:[?#][^"']*)?["']/g))if(!resources['web/'+match[1]])throw Error('Missing referenced Web resource: '+match[1]);
  for(const kind of ['capture','playback'])if(!records.some(x=>x.path.startsWith('web/assets/'+kind+'.worklet-')&&x.path.endsWith('.js')))throw Error('Missing audio worklet: '+kind);
  return {resources,records};
}
function archivePath(name) {
  if(!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name)||name.split('/').some(p=>p==='.'||p==='..')||Buffer.byteLength(name)>100)throw Error('Unsafe archive path.');
}
export function tarGzip(entries) {
  const chunks=[];const names=new Set();
  for(const {name,bytes,mode=0o644} of entries){archivePath(name);if(names.has(name.toLowerCase()))throw Error('Duplicate archive path.');names.add(name.toLowerCase());
    const h=Buffer.alloc(512);h.write(name,0,100,'ascii');const oct=(n,o,w)=>{const v=n.toString(8);if(v.length>w-1)throw Error('Tar overflow.');h.write(v.padStart(w-1,'0')+'\0',o,w,'ascii');};
    oct(mode,100,8);oct(0,108,8);oct(0,116,8);oct(bytes.length,124,12);oct(0,136,12);h.fill(32,148,156);h[156]=48;h.write('ustar\0',257,'ascii');h.write('00',263,'ascii');const sum=h.reduce((s,b)=>s+b,0);h.write(sum.toString(8).padStart(6,'0')+'\0 ',148,8,'ascii');chunks.push(h,bytes,Buffer.alloc((512-bytes.length%512)%512));
  }
  return gzipSync(Buffer.concat([...chunks,Buffer.alloc(1024)]),{level:9,mtime:0});
}
const crcTable=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
export function crc32(bytes){let n=0xffffffff;for(const b of bytes)n=crcTable[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
export function zipArchive(entries){
  const local=[],central=[],names=new Set();let offset=0;
  for(const {name,bytes,mode=0o644} of entries){archivePath(name);if(names.has(name.toLowerCase()))throw Error('Duplicate archive path.');names.add(name.toLowerCase());
    const filename=Buffer.from(name),data=deflateRawSync(bytes,{level:9}),crc=crc32(bytes),header=Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt16LE(8,8);header.writeUInt16LE(33,12);header.writeUInt32LE(crc,14);header.writeUInt32LE(data.length,18);header.writeUInt32LE(bytes.length,22);header.writeUInt16LE(filename.length,26);
    const directory=Buffer.alloc(46);directory.writeUInt32LE(0x02014b50);directory.writeUInt16LE(0x314,4);directory.writeUInt16LE(20,6);directory.writeUInt16LE(0x800,8);directory.writeUInt16LE(8,10);directory.writeUInt16LE(33,14);directory.writeUInt32LE(crc,16);directory.writeUInt32LE(data.length,20);directory.writeUInt32LE(bytes.length,24);directory.writeUInt16LE(filename.length,28);directory.writeUInt32LE(((0x8000|mode)<<16)>>>0,38);directory.writeUInt32LE(offset,42);
    local.push(header,filename,data);central.push(directory,filename);offset+=header.length+filename.length+data.length;
  }
  const dirs=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(dirs.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,dirs,end]);
}
