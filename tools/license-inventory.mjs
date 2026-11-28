import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const components = [
  '.', 'core', 'web', 'packages/protocol', 'adapters/qq',
  'tools/audio-probe', 'tools/device-simulator', 'tools/shizuku-autostart',
];
const scopes = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const requiredLocks = new Set(['core', 'web', 'packages/protocol']);
const pinnedVersion = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i;
const excluded = [
  'Transitive/installed/native npm artifacts and build output',
  'Android Gradle plugins/dependencies, JDK and SDK',
  'Telegram Python build and optional dependencies',
  'Bundled assets, copyright and full LICENSE/NOTICE texts',
];

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function dependencyMap(pkg, scope, source) {
  if (!Object.hasOwn(pkg, scope)) return {};
  const value = pkg[scope];
  if (!object(value) || Object.values(value).some(spec => typeof spec !== 'string' || spec.length === 0)) {
    throw new Error(source + ': invalid ' + scope);
  }
  return value;
}

function lockPackages(manifest, lock, lockPath) {
  if (!object(lock) || lock.lockfileVersion !== 3 || !object(lock.packages) || !object(lock.packages[''])) {
    throw new Error(lockPath + ': expected npm lockfile v3 with a root snapshot');
  }
  const snapshot = lock.packages[''];
  if (snapshot.name !== manifest.name || snapshot.version !== manifest.version) {
    throw new Error(lockPath + ': root package name or version differs from the manifest');
  }
  for (const scope of scopes) {
    const current = dependencyMap(manifest, scope, 'manifest');
    const pinned = dependencyMap(snapshot, scope, lockPath);
    if (Object.keys(current).length !== Object.keys(pinned).length ||
        Object.entries(current).some(([name, spec]) => !Object.hasOwn(pinned, name) || pinned[name] !== spec)) {
      throw new Error(lockPath + ': ' + scope + ' differs from the manifest');
    }
  }
  return lock.packages;
}

export function requiresCopyleftReview(declaration) {
  return (declaration.match(/[a-z0-9.-]+/gi) ?? []).some(token => /^(?:GPL|AGPL)(?:-|$)/i.test(token));
}

export function componentInventory(component, manifest, lock) {
  const dir = component === '.' ? '' : component + '/';
  const manifestPath = dir + 'package.json';
  const lockPath = dir + 'package-lock.json';
  if (!object(manifest) || typeof manifest.name !== 'string' || typeof manifest.version !== 'string') {
    throw new Error(manifestPath + ': expected package name and version');
  }
  const packages = lock === undefined ? null : lockPackages(manifest, lock, lockPath);
  const dependencies = [];
  for (const scope of scopes) {
    const specs = dependencyMap(manifest, scope, manifestPath);
    for (const name of Object.keys(specs).sort()) {
      const spec = specs[name];
      const row = { name, scope, spec, version: null, license: null };
      const key = 'node_modules/' + name;
      const entry = packages && Object.hasOwn(packages, key) ? packages[key] : null;
      if (component === 'core' && name === '@voipgw/protocol' && spec === 'file:../packages/protocol'
          && entry?.link === true && entry.resolved === '../packages/protocol') {
        dependencies.push({ ...row, state: 'internal', evidence: lockPath + '#packages/' + key });
        continue;
      }
      const version = typeof entry?.version === 'string' && pinnedVersion.test(entry.version) && entry.link !== true
        ? entry.version : null;
      const license = typeof entry?.license === 'string' && entry.license.trim() &&
        !/^(?:UNLICENSED|SEE LICENSE IN\b)/i.test(entry.license.trim()) ? entry.license.trim() : null;
      const evidence = !entry ? manifestPath : lockPath + '#packages/' + key;
      const reason = !packages ? 'component lockfile absent' : !entry ? 'direct lock entry absent' :
        !version ? 'no locked package version (or unsupported link)' : !license ? 'no inline license declaration' : null;
      dependencies.push({ ...row, version, license: version ? license : null, evidence,
        state: reason ? 'unknown' : requiresCopyleftReview(license) ? 'requires-copyleft-review' : 'declared', reason });
    }
  }
  return { component, manifest: manifestPath, lockfile: packages ? lockPath : null, dependencies };
}

function readJson(read, relative, optional = false) {
  let text;
  try { text = read(relative); } catch (error) {
    if (optional && error.code === 'ENOENT') return undefined;
    throw new Error(relative + ': cannot read (' + (error.code ?? 'read failed') + ')');
  }
  try { return JSON.parse(text); } catch {
    throw new Error(relative + ': invalid JSON');
  }
}

export function noticeInventory(read = relative => readFileSync(path.join(root, relative), 'utf8')) {
  const inventories = components.map(component => {
    const dir = component === '.' ? '' : component + '/';
    const manifest = readJson(read, dir + 'package.json');
    const lock = readJson(read, dir + 'package-lock.json', !requiredLocks.has(component));
    return componentInventory(component, manifest, lock);
  });
  const rows = inventories.flatMap(item => item.dependencies);
  return {
    scope: 'Direct npm declarations only; no installation or release audit. GPL/AGPL metadata is flagged even in an OR expression; unknowns are not cleared.',
    noticeReference: 'THIRD_PARTY_NOTICES.md (historical; not an input to this report)',
    excluded,
    counts: Object.fromEntries(['declared', 'requires-copyleft-review', 'unknown', 'internal']
      .map(state => [state, rows.filter(item => item.state === state).length])),
    components: inventories,
  };
}

export function runInventory(args, { inventory = noticeInventory, log = console.log, error = console.error } = {}) {
  if (args.length) {
    error('Usage: node tools/license-inventory.mjs');
    return 2;
  }
  try {
    const report = inventory();
    log(JSON.stringify(report, null, 2));
    return report.counts['requires-copyleft-review'] > 0 ? 1 : 0;
  } catch (failure) {
    error(failure.message);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runInventory(process.argv.slice(2));
}
