import assert from 'node:assert/strict';
import { test } from 'node:test';
import { componentInventory, noticeInventory, requiresCopyleftReview, runInventory } from './license-inventory.mjs';

const manifest = { name: 'fixture', version: '0.1.0', dependencies: { scoped: '^1.0.0', missing: '^2.0.0' },
  devDependencies: { '@fixture/example': '2.0.0' } };
const lock = { lockfileVersion: 3, packages: {
  '': manifest, 'node_modules/scoped': { version: '1.2.0', license: 'MIT' },
  'node_modules/@fixture/example': { version: '2.0.0' },
  'node_modules/scoped/node_modules/missing': { version: '2.2.0', license: 'GPL-3.0-only' },
} };

test('only uses the matching component lock and direct top-level entry', () => {
  const { dependencies } = componentInventory('core', manifest, lock);
  assert.deepEqual(dependencies.map(({ name, version, license, state }) => [name, version, license, state]), [
    ['missing', null, null, 'unknown'], ['scoped', '1.2.0', 'MIT', 'declared'],
    ['@fixture/example', '2.0.0', null, 'unknown'],
  ]);
  assert.match(dependencies[0].reason, /direct lock entry absent/);
  assert.match(dependencies[2].reason, /no inline license/);
  assert.equal(componentInventory('tools/device-simulator', manifest).dependencies[0].reason, 'component lockfile absent');
});

test('only the declared and corroborated local protocol link is internal', () => {
  const project = { name: 'app', version: '1.0.0', dependencies: { '@voipgw/protocol': 'file:../packages/protocol' } };
  const packages = { '': project, 'node_modules/@voipgw/protocol': { link: true, resolved: '../packages/protocol' } };
  const fixture = { lockfileVersion: 3, packages };
  assert.equal(componentInventory('core', project, fixture).dependencies[0].state, 'internal');
  assert.equal(componentInventory('web', project, fixture).dependencies[0].state, 'unknown');
  assert.equal(componentInventory('core', project).dependencies[0].state, 'unknown');
});

test('snapshot drift and an unsupported lock format fail rather than reusing older metadata', () => {
  assert.throws(() => componentInventory('core', { ...manifest, dependencies: { scoped: '^9.0.0' } }, lock), /differs/);
  assert.throws(() => componentInventory('core', manifest, { lockfileVersion: 1 }), /expected npm lockfile v3/);
});

test('flags GNU GPL and AGPL metadata, even in compound declarations', () => {
  for (const value of ['GPL', 'GPL-2.0+', '(MIT OR AGPL-3.0-only)', 'GPL-3.0-or-later WITH Classpath-exception-2.0']) {
    assert.equal(requiresCopyleftReview(value), true);
  }
  for (const value of ['MIT', 'Apache-2.0', 'LGPL-2.1-only', 'BSD-3-Clause']) {
    assert.equal(requiresCopyleftReview(value), false);
  }
});

test('reads fixed manifests and component locks, never installed packages or historical notice text', () => {
  const seen = [];
  const project = { name: 'app', version: '1.0.0' };
  const report = noticeInventory(relative => {
    seen.push(relative);
    if (relative.endsWith('package.json')) return JSON.stringify(project);
    if (['core/package-lock.json', 'web/package-lock.json', 'packages/protocol/package-lock.json'].includes(relative)) {
      return JSON.stringify({ lockfileVersion: 3, packages: { '': project } });
    }
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  });
  assert.equal(report.components.length, 8);
  assert.equal(seen.length, 16);
  assert.ok(seen.every(name => /(?:^|\/)package(?:-lock)?\.json$/.test(name)));
  assert.throws(() => noticeInventory(() => '{'), /invalid JSON/);
});

test('review-needed, invalid arguments and input errors get distinct truthful results', () => {
  const options = { log: () => {}, error: () => {} };
  assert.equal(runInventory([], { ...options, inventory: () => ({ counts: { 'requires-copyleft-review': 1 } }) }), 1);
  assert.equal(runInventory([], { ...options, inventory: () => ({ counts: { 'requires-copyleft-review': 0, unknown: 1 } }) }), 0);
  assert.equal(runInventory([], { ...options, inventory: () => { throw new Error('invalid input'); } }), 1);
  assert.equal(runInventory(['--force'], { ...options, inventory: () => assert.fail('invalid args must not read') }), 2);
});
