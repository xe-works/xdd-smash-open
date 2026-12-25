import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, HOOK_ORDER, HOOK_TYPE } from '../../core/registry.js';
import { printStartup } from '../../core/startup.js';

function captureStartup(t, hooks) {
  const log = t.mock.method(console, 'log', () => {});
  printStartup([], ['ortb'], 3000, hooks);
  return log.mock.calls.map(c => c.arguments.join(' '));
}

test('the startup summary lists the hook order per stage', t => {
  const reg = createRegistry();
  reg.register('prebid-dsp', { dsp: { knownBidder: 'appnexus' } }, ctx => ctx, 'adapter');
  reg.register('prebid-dsp', null, ctx => ctx, 'first', { order: HOOK_ORDER.EARLY, cost: 2 });
  reg.register('prebid-dsp', null, ctx => ctx, 'watch', { type: HOOK_TYPE.OBSERVE });

  const lines = captureStartup(t, reg.describe());
  const start = lines.findIndex(l => l.trim() === 'hook order:');

  assert.notEqual(start, -1);
  assert.equal(lines[start + 1].trim(), 'prebid-dsp');
  assert.match(lines[start + 2], /1\.\s+decide\s+early\s+cost 2\s+score 0\s+first$/);
  assert.match(lines[start + 3], /2\.\s+decide\s+default\s+cost 0\s+score 1\s+adapter$/);
  assert.match(lines[start + 4], /3\.\s+observe\s+default\s+cost 0\s+score 0\s+watch$/);
});

test('the startup summary has no hook order section without hooks', t => {
  assert.ok(!captureStartup(t, {}).some(l => l.includes('hook order')));
  assert.ok(!captureStartup(t, undefined).some(l => l.includes('hook order')));
});

test('a feature left out at load is listed as failed, not as loaded', t => {
  const log = t.mock.method(console, 'log', () => {});
  printStartup([
    { side: 'feature', bidder: 'good', label: 'tool/good/postbid-ssp' },
    { side: 'feature', bidder: 'bad', label: 'features/bad', error: 'bad: needs service "mail" version 2, found version 1' },
  ], ['ortb'], 3000, {});
  const lines = log.mock.calls.map(c => c.arguments.join(' '));

  assert.ok(lines.some(l => l.includes('features (1):')));
  assert.ok(lines.some(l => /FAILED\s*features\/bad - bad: needs service "mail"/.test(l)));
  assert.ok(!lines.some(l => /ok\s+bad/.test(l)));
});
