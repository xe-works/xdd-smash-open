import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, HOOK_TYPE, HOOK_PHASE } from '../core/registry.js';

test('throws on unknown stage', () => {
  const reg = createRegistry();
  assert.throws(() => reg.register('invalid', null, () => {}, 'x'), /Unknown stage/);
});

test('global null target matches any ctx', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', null, hook, 'global');
  assert.deepEqual(reg.resolve('prebid-dsp', { dsp: null, ssp: null }), [hook]);
});

test('knownBidder filter matches only correct bidder', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { knownBidder: 'triplelift', _side: 'dsp' }, hook, 'tl');

  const match = { dsp: { knownBidder: 'triplelift', id: '1', endpointId: null }, ssp: null };
  const noMatch = { dsp: { knownBidder: 'appnexus', id: '2', endpointId: null }, ssp: null };

  assert.equal(reg.resolve('prebid-dsp', match).length, 1);
  assert.equal(reg.resolve('prebid-dsp', noMatch).length, 0);
});

test('ordering: global hook before specific hook', () => {
  const reg = createRegistry();
  const globalHook = ctx => ctx;
  const specificHook = ctx => ctx;

  reg.register('prebid-dsp', { knownBidder: 'triplelift', _side: 'dsp' }, specificHook, 'specific');
  reg.register('prebid-dsp', null, globalHook, 'global');

  const ctx = { dsp: { knownBidder: 'triplelift', id: '1', endpointId: null }, ssp: null };
  const resolved = reg.resolve('prebid-dsp', ctx);

  assert.equal(resolved[0], globalHook);
  assert.equal(resolved[1], specificHook);
});

test('seatId filter (legacy format)', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { knownBidder: 'triplelift', seatId: '333', _side: 'dsp' }, hook, 'x');

  const match = { dsp: { knownBidder: 'triplelift', id: '333', endpointId: null }, ssp: null };
  const noMatch = { dsp: { knownBidder: 'triplelift', id: '999', endpointId: null }, ssp: null };

  assert.equal(reg.resolve('prebid-dsp', match).length, 1);
  assert.equal(reg.resolve('prebid-dsp', noMatch).length, 0);
});

test('ssp side resolves against ctx.ssp (legacy)', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-ssp', { knownBidder: 'pubmatic', _side: 'ssp' }, hook, 'x');

  const match = { ssp: { knownBidder: 'pubmatic', id: '1' }, dsp: null };
  const noMatch = { ssp: { knownBidder: 'openx', id: '1' }, dsp: null };

  assert.equal(reg.resolve('prebid-ssp', match).length, 1);
  assert.equal(reg.resolve('prebid-ssp', noMatch).length, 0);
});

test('seat-only target (no knownBidder) matches any DSP with that seat', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { seatId: '123', _side: 'dsp' }, hook, 'seat-only');

  const appnexus = { dsp: { knownBidder: 'appnexus', id: '123', endpointId: null }, ssp: null };
  const sovrn = { dsp: { knownBidder: 'sovrn', id: '123', endpointId: null }, ssp: null };
  const wrongSeat = { dsp: { knownBidder: 'appnexus', id: '999', endpointId: null }, ssp: null };

  assert.equal(reg.resolve('prebid-dsp', appnexus).length, 1);
  assert.equal(reg.resolve('prebid-dsp', sovrn).length, 1);
  assert.equal(reg.resolve('prebid-dsp', wrongSeat).length, 0);
});

test('ep-only target matches any SSP with that endpoint (legacy)', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('postbid-ssp', { endpointId: '2788', _side: 'ssp' }, hook, 'ep-only');

  const pubmatic = { ssp: { knownBidder: 'pubmatic', id: '1', endpointId: '2788' }, dsp: null };
  const openx = { ssp: { knownBidder: 'openx', id: '2', endpointId: '2788' }, dsp: null };
  const wrongEp = { ssp: { knownBidder: 'pubmatic', id: '1', endpointId: '9999' }, dsp: null };

  assert.equal(reg.resolve('postbid-ssp', pubmatic).length, 1);
  assert.equal(reg.resolve('postbid-ssp', openx).length, 1);
  assert.equal(reg.resolve('postbid-ssp', wrongEp).length, 0);
});

test('seat-only runs before seat+bidder (lower specificity first)', () => {
  const reg = createRegistry();
  const seatOnly = ctx => ctx;
  const seatAndBidder = ctx => ctx;

  reg.register('prebid-dsp', { seatId: '123', _side: 'dsp' }, seatOnly, 'seat-only');
  reg.register('prebid-dsp', { knownBidder: 'appnexus', seatId: '123', _side: 'dsp' }, seatAndBidder, 'specific');

  const ctx = { dsp: { knownBidder: 'appnexus', id: '123', endpointId: null }, ssp: null };
  const resolved = reg.resolve('prebid-dsp', ctx);

  assert.equal(resolved[0], seatOnly);
  assert.equal(resolved[1], seatAndBidder);
});

test('empty stage returns []', () => {
  const reg = createRegistry();
  assert.deepEqual(reg.resolve('prebid-dsp', {}), []);
});

// Two-sided format: { dsp: {...}, ssp: {...} }

test('two-sided: { dsp: { seatId } } matches DSP seat', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { dsp: { seatId: '333' } }, hook, 'dsp-seat');

  const match = { dsp: { id: '333', knownBidder: 'triplelift', endpointId: null }, ssp: null };
  const noMatch = { dsp: { id: '999', knownBidder: 'triplelift', endpointId: null }, ssp: null };

  assert.equal(reg.resolve('prebid-dsp', match).length, 1);
  assert.equal(reg.resolve('prebid-dsp', noMatch).length, 0);
});

test('two-sided: { ssp: { knownBidder } } matches SSP side only', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { ssp: { knownBidder: 'pubmatic' } }, hook, 'ssp-bidder');

  const match = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: null }, ssp: { id: '10', knownBidder: 'pubmatic', endpointId: null } };
  const noMatch = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: null }, ssp: { id: '10', knownBidder: 'openx', endpointId: null } };
  const noSsp = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: null }, ssp: null };

  assert.equal(reg.resolve('prebid-dsp', match).length, 1);
  assert.equal(reg.resolve('prebid-dsp', noMatch).length, 0);
  assert.equal(reg.resolve('prebid-dsp', noSsp).length, 0);
});

test('two-sided: { dsp: { seatId }, ssp: { endpointId } } — both must match (intersection)', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { dsp: { seatId: '333' }, ssp: { endpointId: '2788' } }, hook, 'intersection');

  const dsp = { id: '333', knownBidder: 'triplelift', endpointId: null };
  const sspY = { id: '10', knownBidder: 'pubmatic', endpointId: '2788' };
  const sspN = { id: '10', knownBidder: 'pubmatic', endpointId: '9999' };

  assert.equal(reg.resolve('prebid-dsp', { dsp, ssp: sspY }).length, 1);
  assert.equal(reg.resolve('prebid-dsp', { dsp, ssp: sspN }).length, 0);
  assert.equal(reg.resolve('prebid-dsp', { dsp, ssp: null }).length, 0);
});

test('two-sided: { dsp: { knownBidder }, ssp: { knownBidder } } — bidder intersection', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift' }, ssp: { knownBidder: 'pubmatic' } }, hook, 'bidder-x');

  const tlPub = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: null }, ssp: { id: '2', knownBidder: 'pubmatic', endpointId: null } };
  const tlOx = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: null }, ssp: { id: '2', knownBidder: 'openx', endpointId: null } };
  const anPub = { dsp: { id: '1', knownBidder: 'appnexus', endpointId: null }, ssp: { id: '2', knownBidder: 'pubmatic', endpointId: null } };

  assert.equal(reg.resolve('prebid-dsp', tlPub).length, 1);
  assert.equal(reg.resolve('prebid-dsp', tlOx).length, 0);
  assert.equal(reg.resolve('prebid-dsp', anPub).length, 0);
});

test('two-sided: { dsp: { knownBidder, endpointId } } — DSP bidder + endpoint', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift', endpointId: 'ep-5' } }, hook, 'dsp-ep');

  const match = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: 'ep-5' }, ssp: null };
  const wrongEp = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: 'ep-99' }, ssp: null };
  const wrongBid = { dsp: { id: '1', knownBidder: 'appnexus', endpointId: 'ep-5' }, ssp: null };

  assert.equal(reg.resolve('prebid-dsp', match).length, 1);
  assert.equal(reg.resolve('prebid-dsp', wrongEp).length, 0);
  assert.equal(reg.resolve('prebid-dsp', wrongBid).length, 0);
});

test('two-sided: { dsp: {} } empty criteria matches any DSP', () => {
  const reg = createRegistry();
  const hook = ctx => ctx;
  reg.register('prebid-dsp', { dsp: {} }, hook, 'any-dsp');

  const withDsp = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: null }, ssp: null };
  assert.equal(reg.resolve('prebid-dsp', withDsp).length, 1);
});

test('two-sided specificity: { dsp: { seatId } } scores 1, { dsp: { seatId, knownBidder } } scores 2', () => {
  const reg = createRegistry();
  const low = ctx => ctx;
  const high = ctx => ctx;

  reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift', seatId: '333' } }, high, 'high');
  reg.register('prebid-dsp', { dsp: { seatId: '333' } }, low, 'low');

  const ctx = { dsp: { id: '333', knownBidder: 'triplelift', endpointId: null }, ssp: null };
  const resolved = reg.resolve('prebid-dsp', ctx);

  assert.equal(resolved[0], low);
  assert.equal(resolved[1], high);
});

test('two-sided: SSP+DSP intersection scores higher than DSP-only', () => {
  const reg = createRegistry();
  const dspOnly = ctx => ctx;
  const dspAndSsp = ctx => ctx;

  reg.register('prebid-dsp', { dsp: { seatId: '333' }, ssp: { endpointId: '2788' } }, dspAndSsp, 'both');
  reg.register('prebid-dsp', { dsp: { seatId: '333' } }, dspOnly, 'dsp-only');

  const ctx = {
    dsp: { id: '333', knownBidder: 'triplelift', endpointId: null },
    ssp: { id: '10', knownBidder: 'pubmatic', endpointId: '2788' },
  };
  const resolved = reg.resolve('prebid-dsp', ctx);

  assert.equal(resolved[0], dspOnly);
  assert.equal(resolved[1], dspAndSsp);
});

describe('hook types', () => {
  const ANY = { dsp: { id: '333', knownBidder: 'triplelift', endpointId: null }, ssp: null };
  const labels = list => list.map(h => h.label);

  test('on-dsp-response is a stage', () => {
    const reg = createRegistry();
    const hook = ctx => ctx;
    reg.register('on-dsp-response', null, hook, 'x');
    assert.deepEqual(reg.resolve('on-dsp-response', ANY), [hook]);
  });

  test('a hook decides unless registered as an observer', () => {
    const reg = createRegistry();
    const hook = ctx => ctx;
    reg.register('prebid-dsp', null, hook, 'x');
    assert.deepEqual(reg.resolve('prebid-dsp', ANY, HOOK_TYPE.DECIDE), [hook]);
    assert.deepEqual(reg.resolve('prebid-dsp', ANY, HOOK_TYPE.OBSERVE), []);
  });

  test('throws on unknown hook type', () => {
    const reg = createRegistry();
    assert.throws(() => reg.register('prebid-dsp', null, () => {}, 'x', { type: 5 }), /Unknown hook type "5"/);
    assert.throws(() => reg.register('prebid-dsp', null, () => {}, 'x', { type: 'OBSERVE' }), /Unknown hook type "OBSERVE"/);
  });

  test('with a type: only hooks of that type, least-specific first', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift' } }, ctx => ctx, 'obs-specific', { type: HOOK_TYPE.OBSERVE });
    reg.register('prebid-dsp', null, ctx => ctx, 'decide');
    reg.register('prebid-dsp', null, ctx => ctx, 'obs-global', { type: HOOK_TYPE.OBSERVE });

    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY, HOOK_TYPE.OBSERVE)), ['obs-global', 'obs-specific']);
    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY, HOOK_TYPE.DECIDE)), ['decide']);
  });

  test('without a type: decide hooks before observers, whatever the registration order', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', null, ctx => ctx, 'obs-global', { type: HOOK_TYPE.OBSERVE });
    reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift' } }, ctx => ctx, 'dec-specific');
    reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift' } }, ctx => ctx, 'obs-specific', { type: HOOK_TYPE.OBSERVE });
    reg.register('prebid-dsp', null, ctx => ctx, 'dec-global');

    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY)), ['dec-global', 'dec-specific', 'obs-global', 'obs-specific']);
    assert.equal(reg.resolve('prebid-dsp', ANY).length, 4);
  });

  test('hooks of one type and specificity run by label, not registration order', () => {
    const reg = createRegistry();
    for (const label of ['c', 'a', 'b']) reg.register('prebid-dsp', null, ctx => ctx, label, { type: HOOK_TYPE.OBSERVE });
    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY, HOOK_TYPE.OBSERVE)), ['a', 'b', 'c']);
  });

  test('observers are filtered by target like decide hooks', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', { dsp: { knownBidder: 'appnexus' } }, ctx => ctx, 'other', { type: HOOK_TYPE.OBSERVE });
    assert.deepEqual(reg.resolve('prebid-dsp', ANY, HOOK_TYPE.OBSERVE), []);
  });

  test('resolveLabeled returns handler and label only', () => {
    const reg = createRegistry();
    const hook = ctx => ctx;
    reg.register('prebid-dsp', null, hook, 'x', { type: HOOK_TYPE.OBSERVE });
    assert.deepEqual(reg.resolveLabeled('prebid-dsp', ANY), [{ handler: hook, label: 'x' }]);
  });
});

describe('hook phases', () => {
  const ANY = { dsp: { id: '333', knownBidder: 'triplelift', endpointId: null }, ssp: null };
  const TL = { dsp: { knownBidder: 'triplelift' } };
  const labels = list => list.map(h => h.label);

  test('a hook without a phase is in the default phase', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', null, ctx => ctx, 'x');
    assert.equal(reg.describe()['prebid-dsp'][0].phase, HOOK_PHASE.DEFAULT);
  });

  test('throws on unknown phase', () => {
    const reg = createRegistry();
    assert.throws(() => reg.register('prebid-dsp', null, () => {}, 'x', { phase: 'GATE' }), /Unknown hook phase "GATE". Valid: gate, enrich, default, finalize/);
    assert.throws(() => reg.register('prebid-dsp', null, () => {}, 'x', { phase: 0 }), /Unknown hook phase "0"/);
  });

  test('phases run gate → enrich → default → finalize, whatever the registration order', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', null, ctx => ctx, 'finalize', { phase: HOOK_PHASE.FINALIZE });
    reg.register('prebid-dsp', null, ctx => ctx, 'default');
    reg.register('prebid-dsp', null, ctx => ctx, 'enrich', { phase: HOOK_PHASE.ENRICH });
    reg.register('prebid-dsp', null, ctx => ctx, 'gate', { phase: HOOK_PHASE.GATE });

    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY)), ['gate', 'enrich', 'default', 'finalize']);
  });

  test('a finalize hook runs after targeted default hooks', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', null, ctx => ctx, 'final', { phase: HOOK_PHASE.FINALIZE });
    reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift', seatId: '333' } }, ctx => ctx, 'adapter');

    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY)), ['adapter', 'final']);
  });

  test('inside a phase: least specific first, then by label', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', TL, ctx => ctx, 'b-specific');
    reg.register('prebid-dsp', null, ctx => ctx, 'z-global');
    reg.register('prebid-dsp', TL, ctx => ctx, 'a-specific');
    reg.register('prebid-dsp', null, ctx => ctx, 'y-global');

    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY)), ['y-global', 'z-global', 'a-specific', 'b-specific']);
  });

  test('hooks with the same label, phase and score keep registration order', () => {
    const reg = createRegistry();
    const first = ctx => ctx;
    const second = ctx => ctx;
    reg.register('prebid-dsp', null, first, 'same');
    reg.register('prebid-dsp', null, second, 'same');

    assert.deepEqual(reg.resolve('prebid-dsp', ANY), [first, second]);
  });

  test('decide hooks run before observers, whatever their phase', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', null, ctx => ctx, 'obs-gate', { type: HOOK_TYPE.OBSERVE, phase: HOOK_PHASE.GATE });
    reg.register('prebid-dsp', null, ctx => ctx, 'dec-finalize', { phase: HOOK_PHASE.FINALIZE });

    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY)), ['dec-finalize', 'obs-gate']);
  });

  test('observers are ordered by phase inside their type', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', null, ctx => ctx, 'obs-late', { type: HOOK_TYPE.OBSERVE, phase: HOOK_PHASE.FINALIZE });
    reg.register('prebid-dsp', null, ctx => ctx, 'obs-early', { type: HOOK_TYPE.OBSERVE, phase: HOOK_PHASE.GATE });

    assert.deepEqual(labels(reg.resolveLabeled('prebid-dsp', ANY, HOOK_TYPE.OBSERVE)), ['obs-early', 'obs-late']);
  });
});

describe('describe()', () => {
  test('an empty registry describes no stages', () => {
    assert.deepEqual(createRegistry().describe(), {});
  });

  test('lists every hook per stage in run order, before targets are matched', () => {
    const reg = createRegistry();
    const target = { dsp: { knownBidder: 'appnexus' } };
    reg.register('prebid-dsp', null, ctx => ctx, 'watch', { type: HOOK_TYPE.OBSERVE });
    reg.register('prebid-dsp', target, ctx => ctx, 'adapter');
    reg.register('prebid-dsp', null, ctx => ctx, 'gate', { phase: HOOK_PHASE.GATE });
    reg.register('postbid-ssp', null, ctx => ctx, 'post');

    assert.deepEqual(reg.describe(), {
      'prebid-dsp': [
        { label: 'gate', type: 'decide', phase: 'gate', score: 0, target: null },
        { label: 'adapter', type: 'decide', phase: 'default', score: 1, target },
        { label: 'watch', type: 'observe', phase: 'default', score: 0, target: null },
      ],
      'postbid-ssp': [
        { label: 'post', type: 'decide', phase: 'default', score: 0, target: null },
      ],
    });
  });

  test('matches the order resolve() runs for a request every hook matches', () => {
    const reg = createRegistry();
    reg.register('prebid-dsp', { dsp: { knownBidder: 'triplelift' } }, ctx => ctx, 'b');
    reg.register('prebid-dsp', null, ctx => ctx, 'a', { phase: HOOK_PHASE.FINALIZE });
    reg.register('prebid-dsp', null, ctx => ctx, 'c', { phase: HOOK_PHASE.ENRICH });
    const ctx = { dsp: { id: '1', knownBidder: 'triplelift', endpointId: null }, ssp: null };

    assert.deepEqual(
      reg.describe()['prebid-dsp'].map(h => h.label),
      reg.resolveLabeled('prebid-dsp', ctx).map(h => h.label),
    );
  });
});
