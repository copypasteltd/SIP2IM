import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const state=vi.hoisted(()=>({resources:{} as Record<string,string>}));
vi.mock('../src/release/embedded.js',()=>({embeddedResources:state.resources,releaseVersion:'0.1.0'}));
import {privateDirectory,runtimeResources} from '../src/release/resources.js';
const roots:string[]=[];
afterEach(async()=>{for(const k of Object.keys(state.resources))delete state.resources[k];for(const r of roots.splice(0))await rm(r,{force:true,recursive:true});});
async function root(){const p=await mkdtemp(join(tmpdir(),'sip2im-resources-'));roots.push(p);return p;}
describe('release resource extraction',()=>{
 it('source mode resolves workspace assets without embedding',async()=>{const p=await root();const r=await runtimeResources(p,p);expect(r.webDir).toBe(resolve(p,'web/dist'));expect(r.migrationsDir).toBe(resolve(p,'core/migrations'));});
 it('extracts bytes once and verifies them on restart',async()=>{const p=await root();state.resources['web/index.html']=Buffer.from('<main>test</main>').toString('base64');state.resources['migrations/0001_init.sql']=Buffer.from('select 1;').toString('base64');const r=await runtimeResources(p,p);expect(await readFile(join(r.webDir,'index.html'),'utf8')).toBe('<main>test</main>');expect(await runtimeResources(p,p)).toEqual(r);await writeFile(join(r.webDir,'index.html'),'tampered');await expect(runtimeResources(p,p)).rejects.toThrow('integrity');});
 it('refuses traversal and unreviewed embedded paths',async()=>{const p=await root();state.resources['web/../config.toml']='eA==';await expect(runtimeResources(p,p)).rejects.toThrow('resource path');});
 it('creates a canonical private directory',async()=>{const p=await root();expect(await privateDirectory(join(p,'private data'))).toBe(join(p,'private data'));});
});
