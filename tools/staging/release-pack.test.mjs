import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { preflight } from '../../deploy/install-local.mjs';
import { createReleaseArchive, writeReleaseOutput } from './release-pack.mjs';

const version = '0.1.0';
const basename = 'voip-gateway-' + version + '.tar.gz';
const longSource = 'android/app/src/main/kotlin/io/voipgw/gateway/' + 'generated/'.repeat(8) + 'Status.kt';
const asset = 'web/dist/assets/index-A1bcD2eF.js';
const captureWorklet = 'web/dist/assets/capture.worklet-A1bcD2eF.js';
const playbackWorklet = 'web/dist/assets/playback.worklet-A1bcD2eF.js';
const entry = '<script type="module" src="/assets/index-A1bcD2eF.js"></script>';
const fixtures = [
  'package.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
  'core/package.json', 'core/package-lock.json', 'core/tsconfig.json', 'core/src/main.ts',
  'core/dist/main.js', 'core/dist/cli.js', 'core/dist/index.js', 'core/migrations/0001_init.sql',
  'packages/protocol/package.json', 'packages/protocol/package-lock.json', 'packages/protocol/tsconfig.json',
  'packages/protocol/src/index.ts', 'packages/protocol/dist/index.js', 'packages/protocol/dist/index.d.ts',
  'web/package.json', 'web/package-lock.json', 'web/tsconfig.json', 'web/vite.config.ts', 'web/index.html',
  'web/dist/index.html', asset, captureWorklet, playbackWorklet,
  'web/src/main.tsx', 'web/src/i18n/locales/en/common.json',
  'android/build.gradle.kts', 'android/settings.gradle.kts', 'android/gradle.properties',
  'android/app/build.gradle.kts', 'android/app/src/main/AndroidManifest.xml', 'android/protocol/build.gradle.kts',
  longSource, 'android/app/src/main/res/values-en/strings.xml', 'android/protocol/src/main/kotlin/Codec.kt',
  'adapters/qq/package.json', 'adapters/qq/src/main.mjs', 'adapters/qq/src/backend.ts', 'adapters/qq/src/ipc.ts',
  'adapters/telegram/pyproject.toml',
  ...['__init__', 'adapter', 'backend', 'client', 'config', 'ipc', 'main', 'persistent_session', 'private_files']
    .map(name => 'adapters/telegram/src/voipgw_tg/' + name + '.py'),
  'tools/device-simulator/package.json', 'tools/device-simulator/cli.mjs', 'tools/device-simulator/runner.mjs',
  'tools/device-simulator/device.mjs', 'tools/device-simulator/media.mjs', 'tools/device-simulator/simulator.py',
  'tools/audio-probe/package.json', 'tools/audio-probe/probe.mjs', 'tools/audio-probe/live.mjs',
  'tools/audio-probe/transport.mjs', 'tools/audio-probe/audio_probe.py',
  'tools/shizuku-autostart/package.json', 'tools/shizuku-autostart/index.mjs', 'tools/shizuku-autostart/devices.py',
  'tools/staging/release-pack.mjs', 'deploy/README.md', 'deploy/install-local.mjs', 'deploy/config.example.toml',
  'deploy/systemd/voip-core.service', 'deploy/systemd/voip-adapter-telegram.service',
];

async function put(root, file, text) {
  const absolute = path.join(root, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, text);
}

async function fixture(t) {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'voip-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of fixtures) {
    const data = name === 'package.json' ? JSON.stringify({ version }) : name === 'web/dist/index.html' ? entry : name;
    await put(root, name, data);
  }
  return root;
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function tarFiles(archive) {
  const bytes = gunzipSync(archive);
  const files = new Map();
  for (let offset = 0; offset < bytes.length;) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every(value => value === 0)) break;
    const field = (start, end) => header.toString('ascii', start, end).split('\0', 1)[0];
    const base = field(0, 100), prefix = field(345, 500);
    const file = prefix ? prefix + '/' + base : base;
    const size = Number.parseInt(field(124, 136), 8);
    const headerSum = header.reduce((sum, value, i) => sum + (i >= 148 && i < 156 ? 32 : value), 0);
    assert.equal(Number.parseInt(field(148, 156), 8), headerSum);
    assert.equal(field(156, 157), '0');
    assert.equal(files.has(file), false);
    files.set(file, bytes.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

test('release inventory is deterministic, complete for the fixture and does not include local state', async t => {
  const root = await fixture(t);
  const exclusions = ['.env', 'core/node_modules/confidential', 'core/src/secrets/private.ts',
    'web/src/debug.test.ts', 'web/src/i18n/locales/en/private.json', 'android/app/build/outputs/app-debug.apk',
    'adapters/telegram/src/voipgw_tg/private.session', 'deploy/config.toml', 'deploy/telegram.env',
    'deploy/enable-telegram', 'deploy/systemd/voip-adapter-qq.service'];
  for (const file of exclusions) await put(root, file, 'excluded synthetic value');
  const archive = await createReleaseArchive(root, version);
  assert.deepEqual(await createReleaseArchive(root, version), archive);
  const files = tarFiles(archive), manifest = JSON.parse(files.get('release-manifest.json').toString());
  assert.equal(manifest.version, version);
  assert.match(manifest.components.qq, /stub/);
  assert.equal(files.size, fixtures.length + 1);
  assert.equal(manifest.files.length, fixtures.length);
  for (const file of fixtures) {
    assert.ok(files.has(file), file);
    assert.deepEqual(manifest.files.find(entry => entry.path === file), {
      path: file, bytes: files.get(file).length, sha256: digest(files.get(file)),
    });
  }
  for (const file of exclusions) assert.equal(files.has(file), false, file);
});

test('rejects missing/unsafe versions and missing referenced Web/Core files', async t => {
  const root = await fixture(t);
  for (const input of [undefined, '../0.1.0', version + '\n', version + '-01', version + '+local']) {
    await assert.rejects(createReleaseArchive(root, input), /explicit/);
  }
  await assert.rejects(createReleaseArchive(root, '0.2.0'), /must match/);
  await rm(path.join(root, asset));
  await put(root, 'web/dist/assets/other-A1bcD2eF.js', 'unrelated');
  await assert.rejects(createReleaseArchive(root, version), /Web entry asset/);
  await put(root, asset, 'bundled bytes');
  await put(root, 'core/dist/main.js', 'import "./chunk-1234ABCD.js";');
  await assert.rejects(createReleaseArchive(root, version), /Core output chunk is missing/);
  await put(root, 'core/dist/chunk-1234ABCD.js', 'bundled bytes');
  await rm(path.join(root, playbackWorklet));
  await assert.rejects(createReleaseArchive(root, version), /worklet output is missing: playback/);
  await put(root, playbackWorklet, 'bundled bytes');
  await put(root, 'web/dist/assets/.env', 'unexpected private file');
  await assert.rejects(createReleaseArchive(root, version), /Unexpected entry in release input/);
});

test('refuses a required input directory that is a symlink or junction', async t => {
  const root = await fixture(t);
  const original = path.join(root, 'web/dist/assets');
  const other = path.join(root, 'other');
  await mkdir(other);
  await rm(original, { recursive: true });
  try { await symlink(other, original, 'junction'); }
  catch (error) { if (error.code === 'EPERM') { t.skip('creating test symlinks is unavailable'); return; } throw error; }
  await assert.rejects(createReleaseArchive(root, version), /non-symlink directory/);
});

test('writes an archive and checksum once; existing sidecar alone prevents publication', async t => {
  const root = await fixture(t);
  const archive = await createReleaseArchive(root, version);
  const out = path.join(root, 'release');
  const sidecar = basename + '.sha256';
  await put(out, sidecar, 'existing');
  await assert.rejects(writeReleaseOutput(out, version, archive), /Refusing to overwrite/);
  await assert.rejects(lstat(path.join(out, basename)), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(out, sidecar), 'utf8'), 'existing');
  await rm(path.join(out, sidecar));
  const paths = await writeReleaseOutput(out, version, archive);
  assert.deepEqual(await readFile(paths.archivePath), archive);
  assert.equal(await readFile(paths.checksumPath, 'utf8'), digest(archive) + '  ' + basename + '\n');
  await assert.rejects(writeReleaseOutput(out, version, Buffer.from('replacement')), /Refusing to overwrite/);
  assert.deepEqual(await readFile(paths.archivePath), archive);
});

test('offline installation preflights all paths without invoking package managers', async t => {
  const root = await fixture(t);
  await assert.rejects(preflight(root), { code: 'ENOENT' });
  await put(root, 'release-manifest.json', '{}');
  const mockRegistry = { resolved: 'https://registry.npmjs.org/zod/-/zod-4.6.7.tgz', integrity: 'sha512-AAAA' };
  const lock = (packages = {}) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });
  await put(root, 'core/package-lock.json', lock({
    '../packages/protocol': {}, 'node_modules/@voipgw/protocol': { resolved: '../packages/protocol', link: true },
  }));
  await put(root, 'packages/protocol/package-lock.json', lock({ 'node_modules/zod': mockRegistry }));
  await preflight(root);
  await put(root, 'packages/protocol/package-lock.json', lock({ 'node_modules/zod': { ...mockRegistry, resolved: 'file:../other' } }));
  await assert.rejects(preflight(root), /Unexpected dependency source/);
  await put(root, 'packages/protocol/package-lock.json', lock({ 'node_modules/zod': mockRegistry }));
  await put(root, 'core/.npmrc', 'offline=false');
  await assert.rejects(preflight(root), /core\/[.]npmrc/);
  await rm(path.join(root, 'core/.npmrc'));
  await mkdir(path.join(root, 'packages/protocol/node_modules'));
  await assert.rejects(preflight(root), /protocol\/node_modules/);
});
