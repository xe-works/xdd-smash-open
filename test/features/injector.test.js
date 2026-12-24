import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRegistry, HOOK_ORDER, STAGES } from '../../core/registry.js';
import { loadAdapters, parseBidderFilename } from '../../features/injector/loader.js';

describe('injector file names', () => {
  test('every pipeline stage can be an adapter file', () => {
    for (const stage of STAGES) {
      assert.deepEqual(parseBidderFilename(`${stage}.js`, 'appnexus', 'dsp'), {
        stage,
        target: { _side: 'dsp', knownBidder: 'appnexus' },
      });
    }
  });

  test('on-dsp-response takes seat and endpoint scopes like any stage', () => {
    assert.deepEqual(parseBidderFilename('seat-333.ep-456.on-dsp-response.js', '_', 'dsp'), {
      stage: 'on-dsp-response',
      target: { _side: 'dsp', seatId: '333', endpointId: '456' },
    });
  });

  test('a file that names no stage is skipped', () => {
    for (const filename of ['helpers.js', 'config.js', 'on-dsp-request.js', 'seat-1.js']) {
      assert.equal(parseBidderFilename(filename, 'appnexus', 'dsp'), null);
    }
  });
});

describe('injector adapter exports', () => {
  const HOOK = 'export default ctx => ctx;';

  function adaptersDir(t, files) {
    const dir = mkdtempSync(join(tmpdir(), 'injector-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const [path, source] of Object.entries({ 'package.json': '{ "type": "module" }', ...files })) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), source);
    }
    return dir;
  }

  test('order and cost exported next to the hook are registered with it', async t => {
    const registry = createRegistry();
    await loadAdapters(registry, adaptersDir(t, {
      'dsp/a/prebid-dsp.js': `export const order = 'late'; export const cost = 3; ${HOOK}`,
      'dsp/b/prebid-dsp.js': HOOK,
    }));

    assert.deepEqual(registry.describe()['prebid-dsp'].map(({ label, order, cost }) => ({ label, order, cost })), [
      { label: 'dsp/b/prebid-dsp.js', order: HOOK_ORDER.DEFAULT, cost: 0 },
      { label: 'dsp/a/prebid-dsp.js', order: HOOK_ORDER.LATE, cost: 3 },
    ]);
  });

  test('an adapter with an invalid order or cost is not registered and reports the error', async t => {
    const registry = createRegistry();
    const entries = await loadAdapters(registry, adaptersDir(t, {
      'dsp/a/prebid-dsp.js': `export const order = 'first'; ${HOOK}`,
      'dsp/b/prebid-dsp.js': `export const cost = 10; ${HOOK}`,
    }));

    const errorOf = bidder => entries.find(e => e.bidder === bidder).error;
    assert.match(errorOf('a'), /Unknown hook order "first"/);
    assert.match(errorOf('b'), /Invalid hook cost "10"/);
    assert.deepEqual(registry.describe(), {});
  });
});
