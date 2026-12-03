import{it,expect,vi}from'vitest';
import{readFile}from'node:fs/promises';
import{admittedLoginTransport}from'../src/channels/login-admission.js';
import type{AdapterLoginDispatch}from'../src/channels/adapter-manager.js';
it('forwards the exact durable operation ID and late-evidence callback through production admission',async()=>{
 const ack={refId:'ipc_fixture',ok:true,error:null};const send=vi.fn<AdapterLoginDispatch>().mockResolvedValue(ack),prepare=vi.fn(()=>send),admit=vi.fn();
 const wrapped=admittedLoginTransport({prepareLogin:prepare},admit);const dispatch=wrapped.prepareLogin('qq','account.login',{}),late=vi.fn(async()=>{}),id='11111111-1111-4111-8111-111111111111';
 await expect(dispatch(late,id)).resolves.toBe(ack);expect(prepare).toHaveBeenCalledWith('qq','account.login',{});expect(send).toHaveBeenCalledExactlyOnceWith(late,id);expect(admit).toHaveBeenCalledTimes(2);
});
it('does not dispatch if admission retires between preparation and actual write',async()=>{
 let allowed=true;const send=vi.fn<AdapterLoginDispatch>(),admit=()=>{if(!allowed)throw Error('stopped');};const dispatch=admittedLoginTransport({prepareLogin:()=>send},admit).prepareLogin('qq','account.login',{});allowed=false;expect(()=>dispatch(undefined,'11111111-1111-4111-8111-111111111111')).toThrow('stopped');expect(send).not.toHaveBeenCalled();
});
it('main uses the tested argument-preserving transport adapter',async()=>{const source=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');expect(source).toContain('new PersistentLoginOperations(admittedLoginTransport(adapterManager,assertAdapterAdmission), new LoginOperationRepository(pool))');expect(source).not.toContain('return send(observeLate);');});
