import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const release = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const usage = 'Usage: node deploy/install-local.mjs --npm-cli /absolute/path/to/npm-cli.js --cache /absolute/path/to/offline-npm-cache';

function inside(root, target) {
  const child = path.relative(root, target);
  return child !== '' && child !== '..' && !child.startsWith('..' + path.sep) && !path.isAbsolute(child);
}

async function requireRegular(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Expected a regular file: ' + file);
}

async function requireDirectory(directory) {
  if (!(await lstat(directory)).isDirectory()) throw Error('Expected a non-symlink directory: ' + directory);
}

function checkLock(lock, core) {
  const packages = lock?.packages;
  if (lock?.lockfileVersion !== 3 || !packages || typeof packages !== 'object' || !Object.hasOwn(packages, '') ||
      (core && (!Object.hasOwn(packages, 'node_modules/@voipgw/protocol') || !Object.hasOwn(packages, '../packages/protocol')))) {
    throw Error('Expected the component npm v3 lock and its declared local link.');
  }
  for (const [slot, item] of Object.entries(packages)) {
    if (!item || typeof item !== 'object') throw Error('Invalid dependency lock entry.');
    if (slot === '' || (core && slot === '../packages/protocol')) {
      if (Object.hasOwn(item, 'resolved') || Object.hasOwn(item, 'link')) throw Error('Unexpected local lock metadata.');
    } else if (core && slot === 'node_modules/@voipgw/protocol') {
      if (item.link !== true || item.resolved !== '../packages/protocol') throw Error('Unexpected protocol lock target.');
    } else {
      // Offline npm can use a cached registry tarball; do not allow git, arbitrary file paths, or other lock sources.
      const source = typeof item.resolved === 'string' && /^https:\/\/registry\.npmjs\.org\/[A-Za-z0-9_@./-]+\.tgz$/.exec(item.resolved);
      if (!slot.startsWith('node_modules/') || item.link || slot.split('/').some(part => !part || part === '.' || part === '..') ||
          !source || source[0] !== item.resolved || typeof item.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(item.integrity)) {
        throw Error('Unexpected dependency source or integrity in the offline lock.');
      }
    }
  }
}

export async function preflight(root) {
  for (const dir of ['packages', 'packages/protocol', 'packages/protocol/dist', 'core', 'core/dist']) {
    await requireDirectory(path.join(root, dir));
  }
  for (const file of ['release-manifest.json', 'package.json', 'packages/protocol/dist/index.js', 'core/dist/main.js',
    'packages/protocol/package.json', 'packages/protocol/package-lock.json', 'core/package.json', 'core/package-lock.json']) {
    await requireRegular(path.join(root, file));
  }
  for (const entry of ['node_modules', '.npmrc', 'packages/protocol/node_modules', 'packages/protocol/.npmrc',
    'core/node_modules', 'core/.npmrc']) {
    try { await lstat(path.join(root, entry)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    throw Error('Refusing existing installation or npm configuration: ' + entry);
  }
  for (const dir of ['packages/protocol', 'core']) {
    checkLock(JSON.parse(await readFile(path.join(root, dir, 'package-lock.json'), 'utf8')), dir === 'core');
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return; }
  if (args.length !== 4 || args[0] !== '--npm-cli' || args[2] !== '--cache' ||
      !path.isAbsolute(args[1]) || !path.isAbsolute(args[3])) throw Error(usage);
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (process.platform !== 'linux' || process.arch !== 'x64' || !process.report.getReport().header.glibcVersionRuntime ||
      !((major === 20 && minor >= 19) || major === 22)) throw Error('Use native Linux x64/glibc with Node 20.19+ or Node 22.');
  const root = await realpath(release);
  const npm = await realpath(args[1]);
  if (path.basename(npm) !== 'npm-cli.js' || npm === root || inside(root, npm)) throw Error('Select a trusted external npm-cli.js.');
  await requireRegular(npm);
  const cache = await realpath(args[3]);
  await requireDirectory(cache);
  await requireDirectory(path.join(cache, '_cacache'));
  if (cache === root || inside(root, cache) || inside(cache, root)) throw Error('Use a separate pre-populated local npm cache.');
  await preflight(root);

  // Ignore operator/npm user config, proxies, inherited Node options and lifecycle scripts.
  const home = await mkdtemp(path.join(os.tmpdir(), 'voip-offline-'));
  try {
    const tmp = path.join(home, 'tmp');
    await mkdir(tmp, { mode: 0o700 });
    const userConfig = path.join(home, 'user.npmrc'), globalConfig = path.join(home, 'global.npmrc');
    for (const file of [userConfig, globalConfig]) await writeFile(file, '', { flag: 'wx', mode: 0o600 });
    const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, NODE_ENV: 'production' };
    const npmArgs = [npm, 'ci', '--offline', '--omit=dev', '--include=optional', '--workspaces=false',
      '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', '--cache', cache,
      '--userconfig', userConfig, '--globalconfig', globalConfig];
    for (const dir of ['packages/protocol', 'core']) {
      const component = path.join(root, dir);
      const result = spawnSync(process.execPath, [...npmArgs, '--prefix', component], { cwd: component, env, stdio: 'inherit' });
      if (result.error || result.status !== 0) throw Error('Offline npm ci failed for ' + dir + '; retry only from a fresh extraction.', { cause: result.error });
    }
    if (await realpath(path.join(root, 'core/node_modules/@voipgw/protocol')) !== path.join(root, 'packages/protocol')) {
      throw Error('Core did not install the expected sibling protocol link.');
    }
    const native = createRequire(path.join(root, 'core/package.json')).resolve('@node-rs/argon2-linux-x64-gnu');
    if (path.extname(native) !== '.node' || !inside(path.join(root, 'core/node_modules'), await realpath(native))) {
      throw Error('The locked Linux x64/glibc Argon2 binding is missing from Core.');
    }
    await requireRegular(native);
    console.log('Core and protocol dependencies installed. No modules loaded, services started, or database accessed.');
  } finally { await rm(home, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
