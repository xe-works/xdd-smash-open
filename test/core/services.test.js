import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServices } from '../../core/services.js';
import { loadModules } from '../../core/modules.js';
import { InterfaceError } from '../../core/interfaces.js';

test('register / get / has / all', () => {
  const s = createServices();
  const inst = { name: 'tracking' };
  assert.equal(s.register('tracking', inst), inst);
  assert.equal(s.get('tracking'), inst);
  assert.equal(s.has('tracking'), true);
  assert.deepEqual(s.all(), [inst]);
});

test('get returns null for an unknown service', () => {
  assert.equal(createServices().get('nope'), null);
});

test('registering the same name twice throws', () => {
  const s = createServices();
  s.register('tracking', {});
  assert.throws(() => s.register('tracking', {}), /already registered/);
});

const withContract = () => {
  const s = createServices();
  const inst = { send() {}, on() {}, flag: true };
  s.register('mail', inst, { version: 2, methods: ['send', 'on'] });
  return { s, inst };
};

test('a contract is kept and listed', () => {
  const { s } = withContract();
  s.register('plain', {});
  assert.deepEqual(s.contracts(), [{ name: 'mail', version: 2, methods: ['send', 'on'] }]);
});

test('a contract that names a missing method is refused', () => {
  const s = createServices();
  assert.throws(() => s.register('mail', { flag: true }, { version: 1, methods: ['flag'] }), InterfaceError);
  assert.throws(() => s.register('mail', {}, { version: 1, methods: ['send'] }), /declares "send"/);
  assert.equal(s.has('mail'), false);
});

test('a contract needs a positive integer version and a list of methods', () => {
  const s = createServices();
  assert.throws(() => s.register('a', {}, { version: 0, methods: [] }), /version/);
  assert.throws(() => s.register('a', {}, { version: '2', methods: [] }), /version/);
  assert.throws(() => s.register('a', {}, { version: 1 }), /methods/);
});

test('require returns the service when the contract fits', () => {
  const { s, inst } = withContract();
  assert.equal(s.require('mail', { version: 2, methods: ['on'] }, 'news'), inst);
  assert.equal(s.require('mail', { version: 1 }), inst);
  assert.equal(s.require('mail'), inst);
});

test('require says who is left out and why', () => {
  const { s } = withContract();
  s.register('plain', {});
  assert.throws(() => s.require('nope', {}, 'news'), /news: needs service "nope" version 1, it is not registered/);
  assert.throws(() => s.require('plain', {}, 'news'), /declares no contract/);
  assert.throws(() => s.require('mail', { version: 3, methods: ['on'] }, 'news'), /news: needs service "mail" version 3 with on, found version 2/);
  assert.throws(() => s.require('mail', { version: 2, methods: ['on', 'drop'] }, 'news'), /does not declare drop/);
  assert.throws(() => s.require('mail', { version: 3 }), InterfaceError);
});

function tree(features) {
  const root = mkdtempSync(join(tmpdir(), 'smash-modules-'));
  for (const [name, body] of Object.entries(features)) {
    mkdirSync(join(root, 'features', name), { recursive: true });
    writeFileSync(join(root, 'features', name, 'index.js'), body);
  }
  return root;
}

test('a feature whose dependency does not fit is left out, the rest load', async () => {
  const root = tree({
    a: `export function register(registry, services) { services.require('mail', { version: 9 }, 'a'); }`,
    b: `export function register() { return { side: 'feature', bidder: 'b', label: 'tool/b' }; }`,
  });
  const { s } = withContract();
  const { features } = await loadModules({ registry: {}, services: s, cfg: {}, root });
  assert.deepEqual(features.map(f => [f.bidder, !!f.error]), [['a', true], ['b', false]]);
  assert.match(features[0].error, /a: needs service "mail" version 9, found version 2/);
  assert.equal(features[0].label, 'features/a');
});

test('any other error in register still stops the start', async () => {
  const root = tree({ a: `export function register() { throw new Error('boom'); }` });
  await assert.rejects(loadModules({ registry: {}, services: createServices(), cfg: {}, root }), /boom/);
});
