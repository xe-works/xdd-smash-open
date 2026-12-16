import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { STAGES } from '../../core/registry.js';
import { parseBidderFilename } from '../../features/injector/loader.js';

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
