import {describe,it,expect} from 'vitest';
import {resolve} from 'node:path';
import {launchOptions} from '../src/launch.js';
describe('first-run launch options',()=>{
 it('has loopback and stable explicit data path defaults',()=>{const o=launchOptions([],{});expect(o.host).toBe('127.0.0.1');expect(o.port).toBe(47860);expect(o.configPath).toBe(resolve('data/config.toml'));});
 it('handles path with spaces and platform commands before DB start',()=>{expect(launchOptions(['--data-dir','folder with spaces','--version'],{}).command).toBe('version');expect(launchOptions(['serve','--port','8081','--host','0.0.0.0'],{}).port).toBe(8081);expect(launchOptions(['--self-test'],{}).command).toBe('self-test');});
 it.each([['--port','0'],['--port','65536'],['--port','1.1'],['--host','attacker.example'],['--unknown','x'],['--data-dir']])('rejects unsupported option %s',(...args)=>expect(()=>launchOptions(args,{})).toThrow());
});
