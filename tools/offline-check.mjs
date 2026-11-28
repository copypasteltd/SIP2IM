import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const coreTests = [
  'test/alerts-http.test.ts',
  'test/commands.test.ts',
  'test/device-hello-deadline.test.ts',
  'test/device-revoke-audit.test.ts',
  'test/sim-rate-limiter.test.ts',
  'test/sms-rate-runtime.test.ts',
  'test/sms-rate-scheduling.test.ts',
];
const webTests = [
  'src/app/layout/alert-nav-indicator.test.tsx',
  'src/app/layout/app-shell-navigation.test.tsx',
  'src/features/devices/device-revocation.test.tsx',
  'src/audio/media-transport.test.ts',
  'src/features/devices/binding.test.tsx',
  'src/realtime/admin-socket.test.ts',
];
const qqTests = ['test/client.test.mjs', 'test/shared-fixtures.test.mjs', 'test/ipc.test.ts'];
const telegramModules = [
  'test_backend', 'test_client', 'test_config', 'test_foundations',
  'test_persistent_session', 'test_shared_fixtures',
];
const gradleArgs = [
  '--offline', '--no-daemon', '--no-build-cache', '--no-configuration-cache', '--console=plain',
  '-Pandroid.builder.sdkDownload=false', '-Porg.gradle.java.installations.auto-download=false',
  ':protocol:test', '--rerun', ':app:testDebugUnitTest', '--rerun', ':app:lintDebug', ':app:assembleDebug',
];

// Isolated Python (-I -S) ignores user/site startup and imports only stdlib and
// the two fixed local source directories below, not an installed adapter.
const telegramProgram = [
  'import sys, unittest',
  'if sys.version_info < (3, 10): sys.exit("Python 3.10 or newer is required")',
  'sys.path[:0] = ["src", "tests"]',
  'suite = unittest.defaultTestLoader.loadTestsFromNames(sys.argv[1:])',
  'if not suite.countTestCases(): sys.exit("No Telegram tests found")',
  'sys.exit(0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1)',
].join('\n');

function command(label, cwd, program, args) {
  return { label, cwd, program, args };
}

const components = {
  core: {
    scope: 'Type check and selected synthetic Vitest suites; no PostgreSQL suites or service startup.',
    needs: ['Supported Node (>=20.19 <23)', 'Core dependencies installed locally', 'Shared protocol dist and dependencies already provisioned'],
    commands: [
      command('typecheck', 'core', 'node', ['node_modules/typescript/bin/tsc', '--noEmit']),
      command('synthetic Vitest fixtures', 'core', 'node', ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1', ...coreTests]),
    ],
    fixtures: coreTests,
  },
  web: {
    scope: 'ESLint, type check, Web locale-key parity and selected jsdom/fake-transport Vitest suites; no browser or server.',
    needs: ['Supported Node (>=20.19 <23)', 'Web dependencies installed locally'],
    commands: [
      command('lint', 'web', 'node', ['node_modules/eslint/bin/eslint.js', 'src']),
      command('typecheck', 'web', 'node', ['node_modules/typescript/bin/tsc', '--noEmit']),
      command('Web locale-key parity', 'web', 'node', ['scripts/check-i18n.mjs']),
      command('synthetic Vitest fixtures', 'web', 'node', ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1', ...webTests]),
    ],
    fixtures: webTests,
  },
  android: {
    scope: 'JVM unit tests, debug lint and debug assembly; no emulator, device install, SDK download or release signing.',
    needs: ['Local JAVA_HOME (JDK 17) and ANDROID_HOME (SDK platform 35 with preaccepted license)',
      'Local GRADLE_HOME (trusted unpacked Gradle 8.x >=8.9) and GRADLE_USER_HOME (prepared cache); no wrapper'],
    commands: [command('JVM tests, debug lint and debug assembly', 'android', 'JAVA_HOME/bin/java', [
      '-Dorg.gradle.appname=gradle', '-cp', 'GRADLE_HOME/lib/<Gradle launcher JAR>', 'org.gradle.launcher.GradleMain', ...gradleArgs,
    ])],
    fixtures: ['settings.gradle.kts', 'app/build.gradle.kts', 'protocol/build.gradle.kts'],
  },
  telegram: {
    scope: 'Local stdlib unittest fixtures with memory IPC and a fake platform; platform-specific tests can skip.',
    needs: ['VOIP_OFFLINE_PYTHON: absolute path to a preinstalled native Python >=3.10; Python >=3.11 for stdlib TOML'],
    commands: [command('fake adapter unittests', 'adapters/telegram', 'VOIP_OFFLINE_PYTHON', ['-I', '-S', '-B', '-c', telegramProgram, ...telegramModules])],
    fixtures: telegramModules.map(name => 'tests/' + name + '.py'),
  },
  qq: {
    scope: 'Node test fixtures with memory IPC/fake backend; no adapter startup or QQ account.',
    needs: ['Node 22.6 or newer in the 22.x line (native TypeScript stripping for the IPC fixture)'],
    commands: [command('fake adapter Node fixtures', 'adapters/qq', 'node', ['--experimental-strip-types', '--test', ...qqTests])],
    fixtures: qqTests,
  },
};

const names = Object.keys(components);
const usage = 'Usage: node tools/offline-check.mjs [--plan | --run <' + names.join('|') + '>]';

export function parseSelection(args) {
  if (args.length === 0 || (args.length === 1 && args[0] === '--plan')) return { mode: 'plan' };
  if (args.length === 2 && args[0] === '--run' && names.includes(args[1])) return { mode: 'run', component: args[1] };
  throw new Error(usage);
}

export function offlinePlan() {
  return {
    mode: 'plan', childProcessesStarted: false, liveJobs: [],
    components: names.map(component => {
      const { scope, needs, commands } = components[component];
      return { component, state: 'not-run', scope, needs: [...needs],
        commands: commands.map(step => ({ ...step, args: [...step.args] })) };
    }),
  };
}

export function offlineEnvironment(source, platform = process.platform) {
  // Do not inherit DB, adapter, npm, proxy, NODE_OPTIONS, PYTHON*, JVM or signing settings.
  const allowed = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL']);
  if (platform === 'win32') for (const name of ['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE']) allowed.add(name);
  return Object.fromEntries(Object.entries(source).filter(([name, value]) =>
    typeof value === 'string' && allowed.has(platform === 'win32' ? name.toUpperCase() : name)));
}

function requireKind(file, label, directory = false) {
  let found;
  try { found = statSync(file); } catch (error) {
    throw new Error(label + ' unavailable (' + (error.code ?? 'stat failed') + ')');
  }
  if (!(directory ? found.isDirectory() : found.isFile())) throw new Error(label + ' is not a ' + (directory ? 'directory' : 'file'));
  return file;
}

function absoluteLocal(name, value, platform) {
  const absolute = typeof value === 'string' && !/[\x00-\x1f]/.test(value) && (platform === 'win32'
    ? /^[A-Z]:[\\/]/i.test(value)
    : value.startsWith('/') && !value.startsWith('//'));
  if (!absolute) throw new Error(name + ' must name an absolute local path');
  return value;
}

export function gradleLauncher(entries) {
  // Recent 8.x names the main entry gradle-gradle-cli-main; older 8.x uses gradle-launcher.
  const candidates = entries.flatMap(name => {
    const match = /^gradle-(gradle-cli-main|launcher)-(8\.(\d+)(?:\.\d+)?)\.jar$/.exec(name);
    return match && Number(match[3]) >= 9 ? [{ name, kind: match[1], version: match[2] }] : [];
  });
  const versions = new Set(candidates.map(item => item.version));
  if (versions.size !== 1) throw new Error('GRADLE_HOME must contain one compatible Gradle 8.x launcher (8.9 or newer)');
  return (candidates.find(item => item.kind === 'gradle-cli-main') ?? candidates[0]).name;
}

function refuseGradleInit(dir) {
  for (const name of ['init.gradle', 'init.gradle.kts']) {
    try { statSync(path.join(dir, name)); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new Error('Cannot inspect Gradle init scripts (' + (error.code ?? 'stat failed') + ')');
    }
    throw new Error('Use Gradle homes without init scripts');
  }
  let entries;
  try { entries = readdirSync(path.join(dir, 'init.d')); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw new Error('Cannot inspect Gradle init.d (' + (error.code ?? 'directory read failed') + ')');
  }
  if (entries.some(name => /\.gradle(?:\.kts)?$/i.test(name))) throw new Error('Use Gradle homes without init scripts');
}

function prepare(component) {
  const source = process.env;
  const platform = process.platform;
  const spec = components[component];
  const env = offlineEnvironment(source, platform);
  const cwd = path.resolve(root, spec.commands[0].cwd);
  const [major, minor] = process.versions.node.split('.').map(Number);
  for (const file of spec.fixtures) requireKind(path.join(cwd, file), spec.commands[0].cwd + '/' + file);
  if (component === 'core' || component === 'web') {
    if (major < 20 || major >= 23 || (major === 20 && minor < 19)) throw new Error('Use Node >=20.19 <23');
    for (const step of spec.commands) requireKind(path.join(cwd, step.args[0]), step.cwd + '/' + step.args[0]);
  }
  // Keep the synthetic Web fixtures independent of a local Vite API URL.
  if (component === 'web') env.VITE_API_BASE = '';
  if (component === 'core') {
    for (const file of ['dist/index.js', 'dist/index.d.ts']) {
      requireKind(path.join(root, 'packages/protocol', file), 'Prebuilt packages/protocol/' + file);
      requireKind(path.join(cwd, 'node_modules/@voipgw/protocol', file), 'Core preinstalled @voipgw/protocol/' + file);
    }
  }
  let executable = process.execPath;
  let launcher;
  if (component === 'qq' && (major !== 22 || minor < 6)) throw new Error('Use Node 22.6+ in the 22.x line for QQ fixtures');
  if (component === 'telegram') {
    const python = absoluteLocal('VOIP_OFFLINE_PYTHON', source.VOIP_OFFLINE_PYTHON, platform);
    if (platform === 'win32' && !/\.exe$/i.test(python)) throw new Error('VOIP_OFFLINE_PYTHON must name a native .exe');
    executable = requireKind(python, 'VOIP_OFFLINE_PYTHON');
  }
  if (component === 'android') {
    for (const name of ['JAVA_HOME', 'ANDROID_HOME', 'GRADLE_HOME', 'GRADLE_USER_HOME']) {
      env[name] = requireKind(absoluteLocal(name, source[name], platform), name, true);
    }
    requireKind(path.join(env.ANDROID_HOME, 'platforms/android-35/android.jar'), 'Android SDK Platform 35');
    const release = requireKind(path.join(env.JAVA_HOME, 'release'), 'JAVA_HOME release metadata');
    if (!/^JAVA_VERSION="17(?:[.\-+][^"\r\n]*)?"[ \t\r]*$/m.test(readFileSync(release, 'utf8'))) throw new Error('JAVA_HOME must be JDK 17');
    const ext = platform === 'win32' ? '.exe' : '';
    requireKind(path.join(env.JAVA_HOME, 'bin', 'javac' + ext), 'JDK 17 javac launcher');
    executable = requireKind(path.join(env.JAVA_HOME, 'bin', 'java' + ext), 'JDK 17 java launcher');
    refuseGradleInit(env.GRADLE_HOME);
    refuseGradleInit(env.GRADLE_USER_HOME);
    const lib = requireKind(path.join(env.GRADLE_HOME, 'lib'), 'GRADLE_HOME/lib', true);
    launcher = requireKind(path.join(lib, gradleLauncher(readdirSync(lib))), 'Installed Gradle launcher JAR');
    env.ANDROID_SDK_ROOT = env.ANDROID_HOME;
    env.VOIP_ANDROID_RELEASE_SIGNING = '0';
  }
  return spec.commands.map(step => ({
    cwd, executable, label: step.label, env,
    args: step.args.map(arg => arg === 'GRADLE_HOME/lib/<Gradle launcher JAR>' ? launcher : arg),
  }));
}

export function invokeSteps(component, steps, spawn = spawnSync, log = console.log) {
  if (!steps.length) throw new Error('No commands selected');
  for (const step of steps) {
    log('[' + component + '] ' + step.label);
    const result = spawn(step.executable, step.args, { cwd: step.cwd, env: step.env, stdio: 'inherit', shell: false });
    const prefix = '[' + component + '] ' + step.label + ': ';
    if (result.error) throw new Error(prefix + 'could not execute (' + (result.error.code ?? 'spawn error') + ')');
    if (result.signal) throw new Error(prefix + 'terminated by ' + result.signal);
    if (result.status !== 0) throw new Error(prefix + (result.status == null ? 'no exit status' : 'exit ' + result.status));
  }
  log('[' + component + '] selected commands exited 0; see tool output for coverage and skips.');
}

export function runOffline(args, { prepareSteps = prepare, spawn = spawnSync, log = console.log, error = console.error } = {}) {
  let selection;
  try { selection = parseSelection(args); } catch (failure) { error(failure.message); return 2; }
  if (selection.mode === 'plan') {
    log(JSON.stringify(offlinePlan(), null, 2));
    return 0;
  }
  log('Native offline checks only. No live jobs. Selected: ' + selection.component);
  try {
    invokeSteps(selection.component, prepareSteps(selection.component), spawn, log);
    return 0;
  } catch (failure) {
    error(failure.message);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runOffline(process.argv.slice(2));
}
