import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
if (!globalThis.Bun) throw Error('The build worker requires Bun.');
const native = config.nativeBinding.replaceAll('\\', '/');
const embedded = path.resolve(config.root,'core/src/release/embedded.ts');
const plugin = {
  name: 'sip2im-reviewed-release-inputs',
  setup(build) {
    build.onResolve({filter: /^@node-rs\/argon2$/}, () => ({path:'argon2',namespace:'sip2im-native'}));
    build.onResolve({filter:/[.]node$/,namespace:'sip2im-native'}, args => ({path:args.path,namespace:'file'}));
    build.onLoad({filter:/.*/,namespace:'sip2im-native'}, () => ({loader:'js',contents:
      'const binding = require(' + JSON.stringify(native) + ');\nexport const hash=binding.hash; export const verify=binding.verify; export const Algorithm=binding.Algorithm;\n'}));
    build.onResolve({filter:/^(?:bufferutil|utf-8-validate|pg-native)$/}, args => ({path:args.path,namespace:'sip2im-excluded'}));
    build.onLoad({filter:/.*/,namespace:'sip2im-excluded'}, args => ({loader:'js',contents:'throw new Error('+JSON.stringify(args.path+' is excluded from this release')+');'}));
    build.onLoad({filter:/[\\/]release[\\/]embedded\.(?:ts|js)$/}, args => {
      if(path.resolve(args.path)!==embedded) return;
      return {loader:'js',contents:'export const releaseVersion='+JSON.stringify(config.version)+';\nexport const embeddedResources='+JSON.stringify(config.resources)+';\n'};
    });
  },
};
const result = await Bun.build({
  entrypoints:[config.entrypoint ?? path.join(config.root,'core/src/serve.ts')],
  target:'bun',
  compile:{target:config.bunTarget,outfile:config.outfile,autoloadDotenv:false,autoloadBunfig:false,autoloadTsconfig:false,autoloadPackageJson:false},
  splitting:false, sourcemap:'none', minify:false, plugins:[plugin],
  define:{'process.env.WS_NO_BUFFER_UTIL':'"1"','process.env.WS_NO_UTF_8_VALIDATE':'"1"','process.env.NODE_PG_FORCE_NATIVE':'""'},
  metafile:true,
});
if (!result.success) { for (const log of result.logs) console.error(log); process.exitCode=1; }
else {
  await writeFile(config.metafile,typeof result.metafile==='string'?result.metafile:JSON.stringify(result.metafile??{}),{flag:'wx',mode:0o600});
  console.log('Compiled '+config.bunTarget+' with an explicit locked Argon2 binding.');
}
