import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradleLauncher, offlineEnvironment, parseSelection, runOffline } from './offline-check.mjs';

const capture = () => {
  const messages = [];
  const unexpected = () => assert.fail('unexpected child process or preflight');
  return { messages, options: { prepareSteps: unexpected, spawn: unexpected,
    log: value => messages.push(value), error: value => messages.push(value) } };
};

test('default and explicit plan do not inspect or start a local tool', () => {
  for (const args of [[], ['--plan']]) {
    const { messages, options } = capture();
    assert.equal(runOffline(args, options), 0);
    const plan = JSON.parse(messages[0]);
    assert.equal(plan.childProcessesStarted, false);
    assert.deepEqual(plan.liveJobs, []);
    assert.deepEqual(plan.components.map(({ component, state }) => [component, state]),
      ['core', 'web', 'android', 'telegram', 'qq'].map(component => [component, 'not-run']));
    const android = plan.components.find(({ component }) => component === 'android');
    assert.ok(android.commands[0].args.includes('--offline'));
    assert.ok(android.commands[0].args.includes('-Pandroid.builder.sdkDownload=false'));
    assert.equal(android.commands[0].args.some(arg => /^:(?:[^:]+:)*(?:connected|install|publish)/.test(arg)), false);
    for (const component of ['core', 'web']) {
      const selected = plan.components.find(row => row.component === component).commands.find(step => step.args.includes('run'));
      assert.ok(selected.args.includes(component === 'core' ? 'test/alerts-http.test.ts' : 'src/app/layout/alert-nav-indicator.test.tsx'));
      assert.ok(selected.args.some(arg => /\.test\.tsx?$/.test(arg)));
      assert.equal(selected.args.some(arg => /postgres|\.integration\.|--passWithNoTests/.test(arg)), false);
    }
  }
});

test('only a single exact allowlisted component can be selected', () => {
  assert.deepEqual(parseSelection(['--run', 'core']), { mode: 'run', component: 'core' });
  for (const args of [['--run'], ['--run', 'all'], ['--run', 'live'], ['--run', 'core; ignored'],
    ['--run', 'web', '--', 'extra'], ['--plan', '--run', 'qq']]) {
    const { messages, options } = capture();
    assert.equal(runOffline(args, options), 2);
    assert.match(messages[0], /^Usage:/);
  }
});

test('tool environment omits project and credential-bearing variables', () => {
  const source = { Path: 'fixture', SystemRoot: 'windows', HOME: 'home',
    Node_Options: 'forbidden', VITE_API_BASE: 'forbidden', VOIPGW_TEST_DATABASE_URL: 'forbidden',
    VOIPGW_CONFIG: 'forbidden', TELEGRAM_API_ID: 'forbidden', TELEGRAM_API_HASH: 'forbidden',
    VOIP_ANDROID_RELEASE_SIGNING: 'forbidden', GRADLE_OPTS: 'forbidden',
    HTTP_PROXY: 'forbidden', PYTHONPATH: 'forbidden' };
  assert.deepEqual(offlineEnvironment(source, 'win32'), { Path: 'fixture', SystemRoot: 'windows', HOME: 'home' });
  assert.deepEqual(offlineEnvironment(source, 'linux'), { HOME: 'home' });
});

test('selects installed Gradle 8.x launcher, not a wrapper or ambiguous distribution', () => {
  assert.equal(gradleLauncher(['gradle-launcher-8.9.jar']), 'gradle-launcher-8.9.jar');
  assert.equal(gradleLauncher(['gradle-launcher-8.11.1.jar', 'gradle-gradle-cli-main-8.11.1.jar']),
    'gradle-gradle-cli-main-8.11.1.jar');
  for (const entries of [[], ['gradle-launcher-8.8.jar'], ['gradle-launcher-9.0.0.jar'],
    ['gradle-launcher-8.9.jar', 'gradle-gradle-cli-main-8.11.1.jar'], ['gradle-wrapper-8.9.jar']]) {
    assert.throws(() => gradleLauncher(entries), /compatible Gradle/);
  }
});

test('only selected steps launch, with separated arguments and no shell', () => {
  const { messages, options } = capture();
  const steps = [
    { executable: 'trusted absolute path', args: ['one two', '&literal'], cwd: 'fixture', env: {}, label: 'first' },
    { executable: 'trusted absolute path', args: ['second'], cwd: 'fixture', env: {}, label: 'second' },
  ];
  const calls = [];
  const status = runOffline(['--run', 'qq'], { ...options, prepareSteps: component => {
    assert.equal(component, 'qq'); return steps;
  }, spawn: (...args) => { calls.push(args); return { status: 0 }; } });
  assert.equal(status, 0);
  assert.deepEqual(calls, steps.map(({ executable, args, cwd, env }) => [executable, args,
    { cwd, env, stdio: 'inherit', shell: false }]));
  assert.match(messages[0], /No live jobs/);
  assert.match(messages.at(-1), /exited 0; see tool output/);
});

test('preflight, spawn, nonzero exit, signal and missing status are not success', () => {
  const { messages, options } = capture();
  assert.equal(runOffline(['--run', 'core'], { ...options, prepareSteps: () => { throw Error('missing fixture'); } }), 1);
  assert.equal(messages.at(-1), 'missing fixture');
  assert.equal(runOffline(['--run', 'core'], { ...options, prepareSteps: () => [] }), 1);
  assert.equal(messages.at(-1), 'No commands selected');
  for (const [result, text] of [[{ error: { code: 'ENOENT' }, status: 0 }, 'ENOENT'],
    [{ signal: 'SIGTERM', status: null }, 'SIGTERM'], [{ status: 7 }, 'exit 7'], [{}, 'no exit status']]) {
    let count = 0;
    const step = { executable: 'fixture', args: [], label: 'fixture' };
    assert.equal(runOffline(['--run', 'web'], { ...options, prepareSteps: () => [step, step],
      spawn: () => { count++; return result; } }), 1);
    assert.equal(count, 1);
    assert.ok(messages.at(-1).includes(text));
  }
});
