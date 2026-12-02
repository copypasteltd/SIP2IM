import {afterEach,describe,expect,it} from 'vitest';
import Fastify from 'fastify';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {registerStaticWeb} from '../src/http/static-web.js';
const roots:string[]=[];
afterEach(async()=>{for(const p of roots.splice(0))await rm(p,{recursive:true,force:true});});
async function fixture(){const root=await mkdtemp(join(tmpdir(),'sip2im-static-'));roots.push(root);await mkdir(join(root,'assets'));await writeFile(join(root,'index.html'),'<main>synthetic setup</main>');await writeFile(join(root,'assets','capture.worklet-HASH1234.js'),'registerProcessor("test", class {});');await writeFile(join(root,'sip2im-mark.png'),Buffer.from([137,80,78,71]));await writeFile(join(root,'config.toml'),'secret-must-not-be-served');return root;}
describe('integrated public Web',()=>{
 it('serves SPA and actual worklets/icons with MIME and no private paths',async()=>{const root=await fixture();const app=Fastify({logger:false});await registerStaticWeb(app,root);for(const path of ['/','/setup','/login','/email','/dashboard','/devices/dev_123','/install-guide','/sms/dev_1%3Asim_1%3A%2B12025550101','/sms/dev_1%3Asim_1%3Aprovider%2Fsender']){const r=await app.inject(path);expect(r.statusCode).toBe(200);expect(r.headers['content-type']).toContain('text/html');expect(r.headers['cache-control']).toBe('no-store');}const js=await app.inject('/assets/capture.worklet-HASH1234.js');expect(js.statusCode).toBe(200);expect(js.headers['content-type']).toContain('javascript');const png=await app.inject('/sip2im-mark.png?v=soft-pillow-02');expect(png.rawPayload).toEqual(Buffer.from([137,80,78,71]));for(const path of ['/config.toml','/setup.token','/api/not-a-route','/ws/unknown','/assets/%2e%2e/config.toml','/node_modules/foo','/sms/key%00value','/sms/key%5Cvalue'])expect((await app.inject(path)).statusCode).toBe(404);expect([400,404]).toContain((await app.inject('/sms/bad%zz')).statusCode);await app.close();});
 it('normal runtime exposes no setup write API',async()=>{const app=Fastify();await registerStaticWeb(app,await fixture());expect((await app.inject('/api/setup/status')).json().data).toEqual({required:false,phase:'complete',tokenRequired:false});expect((await app.inject({method:'POST',url:'/api/setup/install',payload:{admin:{username:'attacker'}}})).statusCode).toBe(404);await app.close();});
 it('does not overwrite bootstrap setup state route',async()=>{const app=Fastify();app.get('/api/setup/status',async()=>({data:{required:true}}));await registerStaticWeb(app,await fixture(),false);expect((await app.inject('/api/setup/status')).json().data.required).toBe(true);await app.close();});
});
