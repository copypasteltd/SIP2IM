import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gunzipSync, inflateRawSync, gzipSync } from 'node:zlib';
import { checkIntegrity, checkedVersion, collectResources, crc32, downloadNative, freshDirectory, lockedNative, parseArgs, readDependencyTarball, sha256, targets, tarGzip, zipArchive } from './helpers.mjs';
import { packageGuide } from './build.mjs';
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'sip2im-release-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
async function put(root,name,text){const full=path.join(root,name);await mkdir(path.dirname(full),{recursive:true});await writeFile(full,text);}
const integrity=bytes=>'sha512-'+createHash('sha512').update(bytes).digest('base64');
function nativeFixture(){
  const spec={...targets['windows-x64'],version:'2.2.2'};
  const metadata={name:spec.package,version:spec.version,main:spec.binding};
  const archive=tarGzip([{name:'package/package.json',bytes:Buffer.from(JSON.stringify(metadata))},{name:'package/'+spec.binding,bytes:Buffer.from('synthetic native bytes')},{name:'package/README.md',bytes:Buffer.from('fixture only')}]);
  return {spec:{...spec,integrity:integrity(archive)},archive};
}
async function resources(t){const root=await fixture(t);for(const [name,text] of Object.entries({
  'web/dist/index.html':'<link rel="icon" href="/favicon.ico?v=1"><script src="/assets/index-12345678.js"></script>',
  'web/dist/favicon.ico':'synthetic icon','web/dist/assets/index-12345678.js':'console.log(1)',
  'web/dist/assets/capture.worklet-12345678.js':'capture','web/dist/assets/playback.worklet-12345678.js':'playback',
  'core/migrations/0001_init.sql':'SELECT 1;','core/migrations/0036_ledger.sql':'SELECT 36;',
}))await put(root,name,text);return root;}
test('requires explicit targets, version and fresh output arguments',()=>{
  assert.equal(checkedVersion('0.1.0-rc.1'),'0.1.0-rc.1');
  for(const v of ['../0.1.0','0.1.0\n','0.1.0+local','0.1.0-01','01.1.1'])assert.throws(()=>checkedVersion(v));
  const args=['--target','all','--version','0.1.0','--bun','bun','--out-dir','fresh'];assert.equal(parseArgs(args).target,'all');
  assert.throws(()=>parseArgs([...args,'--target','all']));assert.throws(()=>parseArgs(['--version','0.1.0']));assert.deepEqual(parseArgs(['--help']),{help:true});
});
test('rejects changed lock sources or mismatched target versions',()=>{
  const {spec}=nativeFixture();const key='node_modules/'+spec.package;
  const lock={lockfileVersion:3,packages:{'node_modules/@node-rs/argon2':{version:'2.2.2',optionalDependencies:{[spec.package]:'2.2.2'}},[key]:{version:'2.2.2',resolved:'https://registry.npmjs.org/'+spec.package+'/-/argon2-win32-x64-msvc-2.2.2.tgz',integrity:spec.integrity,license:'MIT'}}};
  assert.equal(lockedNative(lock,'windows-x64').binding,spec.binding);
  lock.packages[key].resolved='https://example.invalid/native.tgz';assert.throws(()=>lockedNative(lock,'windows-x64'),/differs/);
});
test('verifies locked tarball bytes before extracting the exact native target',()=>{
  const {archive,spec}=nativeFixture();assert.equal(readDependencyTarball(archive,spec).length,3);
  const changed=Buffer.from(archive);changed[changed.length-1]^=1;assert.throws(()=>readDependencyTarball(changed,spec),/integrity/);
  assert.throws(()=>checkIntegrity(archive,'sha256-AAAA'),/sha512/);
  assert.throws(()=>readDependencyTarball(archive,{...spec,binding:'wrong.node'}),/manifest mismatch/);
});
test('refuses symlink and traversal entries even when a dependency digest matches',()=>{
  const {archive,spec}=nativeFixture(),tar=gunzipSync(archive);tar[156]=50;tar.fill(32,148,156);const checksum=tar.subarray(0,512).reduce((s,b)=>s+b,0);tar.write(checksum.toString(8).padStart(6,'0')+'\0 ',148,8,'ascii');const bad=gzipSync(tar);assert.throws(()=>readDependencyTarball(bad,{...spec,integrity:integrity(bad)}),/regular/);
  assert.throws(()=>tarGzip([{name:'../escape',bytes:Buffer.from('x')}]),/Unsafe/);
});
test('downloads into a new directory, with no package manager or module loading',async t=>{
  const root=await fixture(t),{archive,spec}=nativeFixture();let request;
  const native=await downloadNative({...spec,url:'https://registry.npmjs.org/synthetic.tgz'},path.join(root,'native'),async(url,options)=>{request={url,options};return new Response(archive);});
  assert.equal((await readFile(native)).toString(),'synthetic native bytes');assert.equal(request.options.redirect,'error');
  await assert.rejects(downloadNative(spec,path.join(root,'native'),async()=>{throw Error('must not fetch');}),{code:'EEXIST'});
});
test('collects icons, both audio worklets and every migration deterministically',async t=>{
  const root=await resources(t),a=await collectResources(root),b=await collectResources(root);assert.deepEqual(a,b);
  assert.equal(a.records.length,7);assert.ok(a.resources['web/favicon.ico']);assert.ok(a.resources['migrations/0036_ledger.sql']);assert.equal(a.records[0].sha256,sha256(Buffer.from(a.resources[a.records[0].path],'base64')));
});
test('rejects a missing HTML icon, missing worklet and duplicate migration versions',async t=>{
  const root=await resources(t);await rm(path.join(root,'web/dist/favicon.ico'));await assert.rejects(collectResources(root),/Missing referenced/);await put(root,'web/dist/favicon.ico','icon');
  await rm(path.join(root,'web/dist/assets/playback.worklet-12345678.js'));await assert.rejects(collectResources(root),/Missing audio/);await put(root,'web/dist/assets/playback.worklet-12345678.js','play');
  await put(root,'core/migrations/0036_duplicate.sql','SELECT 36');await assert.rejects(collectResources(root),/Duplicate migration/);
});
test('rejects unexpected private resource files and symlinked output ancestors',async t=>{
  const root=await resources(t);await put(root,'web/dist/.env','synthetic secret');await assert.rejects(collectResources(root),/Unexpected resource/);
  const real=path.join(root,'actual'),link=path.join(root,'link');await mkdir(real);try{await symlink(real,link,'junction');}catch(e){if(e.code==='EPERM'){t.skip('host symlink privilege unavailable');return;}throw e;}
  await assert.rejects(freshDirectory(path.join(link,'new')),/Symlinked/);
});
test('packaged guides keep local guide links and version all other repository references',()=>{
  const text='[Install](INSTALL.md#english) ![Screenshot](media/admin/light-devices.png) [IPC](../core/src/adapters/ipc-listener.ts) [Decision](20261130冲突解决文档.md#决议) [External](https://example.org)';
  const result=packageGuide(text,'0.1.0');
  assert.ok(result.includes('[Install](INSTALL.md#english)'));
  assert.ok(result.includes('https://github.com/copypasteltd/SIP2IM/blob/v0.1.0/docs/media/admin/light-devices.png'));
  assert.ok(result.includes('/v0.1.0/core/src/adapters/ipc-listener.ts'));
  assert.ok(result.includes('%E5%86%B2%E7%AA%81'));
  assert.ok(result.includes('[External](https://example.org)'));
});
test('tar preserves executable modes; zip entries roundtrip with deterministic CRC and metadata',()=>{
  const entries=[{name:'sip2im',bytes:Buffer.from('synthetic executable'),mode:0o755},{name:'README.md',bytes:Buffer.from('synthetic guide')}];
  const tar=gunzipSync(tarGzip(entries));assert.equal(parseInt(tar.toString('ascii',100,108),8),0o755);assert.deepEqual(tarGzip(entries),tarGzip(entries));
  const zip=zipArchive(entries);assert.deepEqual(zip,zipArchive(entries));let offset=0;
  for(const entry of entries){assert.equal(zip.readUInt32LE(offset),0x04034b50);const size=zip.readUInt32LE(offset+18),length=zip.readUInt16LE(offset+26),name=zip.toString('utf8',offset+30,offset+30+length),body=inflateRawSync(zip.subarray(offset+30+length,offset+30+length+size));assert.equal(name,entry.name);assert.deepEqual(body,entry.bytes);assert.equal(zip.readUInt32LE(offset+14),crc32(body));offset+=30+length+size;}
  assert.equal(zip.readUInt32LE(offset),0x02014b50);
});
