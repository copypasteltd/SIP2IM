import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const versionPattern = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const portablePart = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_-])?$/;
const reservedPart = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const fixedFiles = [
  'package.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
  'core/package.json', 'core/package-lock.json', 'core/tsconfig.json',
  'core/dist/main.js', 'core/dist/cli.js', 'core/dist/index.js',
  'core/migrations/0001_init.sql',
  'packages/protocol/package.json', 'packages/protocol/package-lock.json', 'packages/protocol/tsconfig.json',
  'web/package.json', 'web/package-lock.json', 'web/tsconfig.json', 'web/vite.config.ts',
  'web/index.html', 'web/dist/index.html',
  'android/build.gradle.kts', 'android/settings.gradle.kts', 'android/gradle.properties',
  'android/app/build.gradle.kts', 'android/app/src/main/AndroidManifest.xml', 'android/protocol/build.gradle.kts',
  'adapters/qq/package.json', 'adapters/qq/src/main.mjs', 'adapters/qq/src/backend.ts', 'adapters/qq/src/ipc.ts',
  'adapters/telegram/pyproject.toml',
  ...['__init__', 'adapter', 'backend', 'client', 'config', 'ipc', 'main', 'persistent_session', 'private_files']
    .map(name => 'adapters/telegram/src/voipgw_tg/' + name + '.py'),
  'tools/device-simulator/package.json', 'tools/device-simulator/cli.mjs', 'tools/device-simulator/runner.mjs',
  'tools/device-simulator/device.mjs', 'tools/device-simulator/media.mjs', 'tools/device-simulator/simulator.py',
  'tools/audio-probe/package.json', 'tools/audio-probe/probe.mjs', 'tools/audio-probe/live.mjs',
  'tools/audio-probe/transport.mjs', 'tools/audio-probe/audio_probe.py',
  'tools/shizuku-autostart/package.json', 'tools/shizuku-autostart/index.mjs', 'tools/shizuku-autostart/devices.py',
  'tools/staging/release-pack.mjs',
  'deploy/README.md', 'deploy/config.example.toml', 'deploy/install-local.mjs',
  'deploy/systemd/voip-core.service', 'deploy/systemd/voip-adapter-telegram.service',
];
const treeRules = [
  { dir: 'core/src', file: /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ts$/, recursive: true },
  { dir: 'packages/protocol/src', file: /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ts$/ },
  { dir: 'web/src', file: /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:ts|tsx|css)$/, recursive: true },
  { dir: 'web/src/i18n/locales', file: /^(?:en|zh-CN|zh-HK)\/common\.json$/, recursive: true, relative: true },
  { dir: 'android/app/src/main/kotlin', file: /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.kt$/, recursive: true },
  { dir: 'android/app/src/main/res', file: /^values(?:-[A-Za-z0-9-]+)?\/[A-Za-z0-9_]+\.xml$/, recursive: true, relative: true },
  { dir: 'android/protocol/src/main/kotlin', file: /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.kt$/, recursive: true },
  { dir: 'core/migrations', file: /^[0-9]{4}_[a-z0-9_]+\.sql$/, strict: true },
  { dir: 'core/dist', file: /^(?:(?:main|index|cli)|chunk-[0-9A-Z]{8})\.js$/, strict: true },
  { dir: 'web/dist/assets', file: /^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/, strict: true },
];
const maxFileBytes = 32 * 1024 * 1024;
const maxPayloadBytes = 128 * 1024 * 1024;
const maxFiles = 4096;

function checkedVersion(version) {
  const match = typeof version === 'string' && version.length <= 64 && versionPattern.exec(version);
  if (!match || match[0] !== version || match[4]?.split('.').some(part => /^0[0-9]+$/.test(part))) {
    throw Error('Provide an explicit MAJOR.MINOR.PATCH version (optional SemVer prerelease, no build metadata).');
  }
  return version;
}

function isPortable(part) {
  return part.length <= 100 && portablePart.test(part) && !reservedPart.test(part) && !/[\r\n]/.test(part);
}

async function requireDirectory(dir, createLeaf = false) {
  const absolute = path.resolve(dir);
  const { root } = path.parse(absolute);
  if (process.platform === 'win32' && root.startsWith('\\\\')) throw Error('Use a local directory, not a UNC path.');
  let current = root;
  const parts = path.relative(root, absolute).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let stat;
    try { stat = await lstat(current); }
    catch (error) {
      if (!createLeaf || i !== parts.length - 1 || error.code !== 'ENOENT') throw error;
      await mkdir(current, { mode: 0o700 });
      stat = await lstat(current);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Expected a non-symlink directory: ' + current);
  }
  return absolute;
}

async function listTree(source, rule) {
  const found = [];
  let seen = 0;
  async function visit(relative) {
    const folder = await requireDirectory(path.join(source, rule.dir, relative));
    for (const name of (await readdir(folder)).sort()) {
      const child = relative ? relative + '/' + name : name;
      if (++seen > maxFiles * 2 || rule.dir.length + 1 + child.length > 256) throw Error('Release input tree budget exceeded: ' + rule.dir);
      const skip = !isPortable(name) || /^(?:node_modules|__pycache__|tests?|__tests__|__fixtures__|fixtures|secrets?|sessions?|credentials?|dist|build)$/i.test(name)
        || /(?:\.(?:test|spec|fixture)\.|^test-setup\.)/i.test(name);
      if (skip) {
        if (rule.strict) throw Error('Unexpected entry in release input: ' + rule.dir + '/' + JSON.stringify(child));
        continue;
      }
      const stat = await lstat(path.join(folder, name));
      if (stat.isSymbolicLink()) throw Error('Symlink is not a release input: ' + rule.dir + '/' + child);
      if (stat.isDirectory() && rule.recursive) await visit(child);
      else if (stat.isFile() && rule.file.test(rule.relative ? child : name)) found.push(rule.dir + '/' + child);
      else if (rule.strict) throw Error('Unexpected entry in release input: ' + rule.dir + '/' + child);
    }
  }
  await visit('');
  if (!found.length) throw Error('No allowed release files in: ' + rule.dir);
  return found;
}

function checkBuildReferences(name, bytes, allowed) {
  if (name === 'web/dist/index.html') {
    // Vite uses local, absolute /assets/ references in the built HTML for this project.
    const html = bytes.toString('utf8');
    const entry = /<script\b[^>]*\bsrc=(["'])\/assets\/([^"'/?#]+\.js)\1/i.exec(html);
    if (!entry) throw Error('The Web production script reference is missing.');
    for (const match of html.matchAll(/\b(?:src|href)=(["'])\/assets\/([^"'/?#]+)\1/gi)) {
      if (!allowed.has('web/dist/assets/' + match[2])) throw Error('A Web entry asset is missing or not allowed: ' + JSON.stringify(match[2]));
    }
  } else if (name.startsWith('core/dist/')) {
    for (const match of bytes.toString('utf8').matchAll(/["']\.\/(chunk-[0-9A-Z]{8}\.js)["']/g)) {
      if (!allowed.has('core/dist/' + match[1])) throw Error('A Core output chunk is missing: ' + match[1]);
    }
  }
}

function sameFileState(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.nlink === right.nlink
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

async function readInput(source, relative, remaining) {
  const parts = relative.split('/');
  if (!parts.every(isPortable)) throw Error('Non-portable release path: ' + relative);
  const dir = await requireDirectory(path.join(source, ...parts.slice(0, -1)));
  const absolute = path.join(dir, parts.at(-1));
  const before = await lstat(absolute, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw Error('Expected a regular unlinked release input: ' + relative);
  if (before.size > BigInt(Math.min(maxFileBytes, remaining))) throw Error('Release input exceeds the size budget: ' + relative);
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!sameFileState(before, await handle.stat({ bigint: true }))) throw Error('Release input changed: ' + relative);
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw Error('Release input shortened: ' + relative);
      offset += bytesRead;
    }
    if (!sameFileState(before, await handle.stat({ bigint: true })) ||
        !sameFileState(before, await lstat(absolute, { bigint: true }))) throw Error('Release input changed: ' + relative);
    return bytes;
  } finally { await handle.close(); }
}

function splitTarPath(name) {
  if (Buffer.byteLength(name) <= 100) return ['', name];
  for (let i = name.lastIndexOf('/'); i > 0; i = name.lastIndexOf('/', i - 1)) {
    if (Buffer.byteLength(name.slice(0, i)) <= 155 && Buffer.byteLength(name.slice(i + 1)) <= 100) {
      return [name.slice(0, i), name.slice(i + 1)];
    }
  }
  throw Error('Path is too long for ustar: ' + name);
}

function tarEntry(name, bytes) {
  const [prefix, base] = splitTarPath(name);
  const header = Buffer.alloc(512);
  const number = (value, offset, width) => header.write(value.toString(8).padStart(width - 1, '0') + '\0', offset, width, 'ascii');
  header.write(base, 0, 100, 'ascii');
  number(0o644, 100, 8); // All scripts are invoked with their interpreter; no owner or executable bits leak.
  number(0, 108, 8);
  number(0, 116, 8);
  number(bytes.length, 124, 12);
  number(0, 136, 12);
  header.fill(0x20, 148, 156);
  header.write('0', 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  header.write(prefix, 345, 155, 'ascii');
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return [header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)];
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function createReleaseArchive(source, version) {
  checkedVersion(version);
  source = await requireDirectory(source);
  const rootManifest = await readInput(source, 'package.json', maxPayloadBytes);
  if (JSON.parse(rootManifest.toString('utf8')).version !== version) throw Error('Requested release version must match the root package.json.');

  const names = new Set(fixedFiles);
  for (const rule of treeRules) {
    const selected = await listTree(source, rule);
    for (const name of selected) names.add(name);
    if (rule.dir === 'packages/protocol/src') {
      for (const name of selected) {
        const base = path.posix.basename(name, '.ts');
        names.add('packages/protocol/dist/' + base + '.js');
        names.add('packages/protocol/dist/' + base + '.d.ts');
      }
    }
    if (rule.dir === 'core/migrations' && new Set(selected.map(name => path.posix.basename(name).slice(0, 4))).size !== selected.length) {
      throw Error('Duplicate migration version in release inputs.');
    }
  }
  for (const kind of ['capture', 'playback']) {
    if (![...names].some(name => name.startsWith('web/dist/assets/' + kind + '.worklet-') && name.endsWith('.js'))) {
      throw Error('Web audio worklet output is missing: ' + kind);
    }
  }
  const ordered = [...names].sort();
  if (ordered.length > maxFiles || new Set(ordered.map(name => name.toLowerCase())).size !== ordered.length) {
    throw Error('Too many release inputs or a case-insensitive archive path collision.');
  }
  const chunks = [], files = [];
  let remaining = maxPayloadBytes;
  for (const name of ordered) {
    const bytes = name === 'package.json' ? rootManifest : await readInput(source, name, remaining);
    checkBuildReferences(name, bytes, names);
    remaining -= bytes.length;
    if (remaining < 0) throw Error('Release aggregate size limit exceeded.');
    files.push({ path: name, bytes: bytes.length, sha256: sha256(bytes) });
    chunks.push(...tarEntry(name, bytes));
  }
  const manifest = {
    format: 1,
    name: 'voip-gateway',
    version,
    purpose: 'native deployment review; no production or telephony acceptance implied',
    components: {
      core: 'built API/WS and migrations; requires a dedicated database and native dependencies',
      web: 'built static assets; separate same-origin static server/reverse proxy required',
      protocol: 'built Node library and source',
      android: 'source only; no APK, signing material or device acceptance',
      telegram: 'optional account-login backend; disabled by default; no platform-message or voice capability via Core',
      qq: 'IPC stub and contracts only; no platform backend or service unit',
      tools: 'support source only; no tool service is installed or enabled',
    },
    excluded: ['real configuration/secrets', 'node_modules', 'Python environment/wheels', 'signed APK', 'Core media assets (not present in this payload)'],
    files,
  };
  chunks.push(...tarEntry('release-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')));
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]), { level: 9 });
}

async function assertAbsent(destination) {
  try { await lstat(destination); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw Error('Refusing to overwrite release output: ' + destination);
}

export async function writeReleaseOutput(outputDirectory, version, archive) {
  checkedVersion(version);
  const dir = await requireDirectory(outputDirectory, true);
  if (process.platform !== 'win32') {
    const stat = await lstat(dir);
    if (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) throw Error('Use an output directory owned and writable only by the release operator.');
  }
  const basename = 'voip-gateway-' + version + '.tar.gz';
  const archivePath = path.join(dir, basename);
  const checksumPath = archivePath + '.sha256';
  await assertAbsent(archivePath);
  await assertAbsent(checksumPath);
  const temporary = await mkdtemp(path.join(dir, '.release-'));
  try {
    const stagedArchive = path.join(temporary, 'archive');
    const stagedChecksum = path.join(temporary, 'checksum');
    await writeFile(stagedArchive, archive, { flag: 'wx', mode: 0o600 });
    await writeFile(stagedChecksum, sha256(archive) + '  ' + basename + '\n', { flag: 'wx', mode: 0o600 });
    const staged = await lstat(stagedArchive, { bigint: true });
    // Hard-link publication is atomic per file and does not replace an existing path.
    // Publish the checksum last; on failure remove only this invocation's archive.
    await link(stagedArchive, archivePath);
    try { await link(stagedChecksum, checksumPath); }
    catch (error) {
      try {
        const published = await lstat(archivePath, { bigint: true });
        if (published.dev !== staged.dev || published.ino !== staged.ino) throw Error('Archive destination changed; left untouched.');
        await unlink(archivePath);
      } catch (rollback) {
        throw new AggregateError([error, rollback], 'Checksum publication failed and archive cleanup could not be confirmed.');
      }
      throw error;
    }
    return { archivePath, checksumPath };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

const usage = 'Usage: npm run release:pack -- --version MAJOR.MINOR.PATCH [--output-dir DIR]';
async function main(args) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return; }
  if (args[0] !== '--version' || !(args.length === 2 || (args.length === 4 && args[2] === '--output-dir')) ||
      (args.length === 4 && (!args[3] || /^-/.test(args[3]) || /[\x00-\x1f\x7f]/.test(args[3])))) throw Error(usage);
  const archive = await createReleaseArchive(repository, args[1]);
  const result = await writeReleaseOutput(args[3] ?? path.join(repository, 'release'), args[1], archive);
  console.log(result.archivePath + '\n' + result.checksumPath);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
