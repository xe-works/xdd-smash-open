import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { pipeline } from '../core/pipeline.js';
import { createRegistry, HOOK_TYPE } from '../core/registry.js';

function makeReq(protocol = 'openrtb/2.5') {
  return { headers: { 'x-smash-protocol': protocol } };
}

function makeBidRequest() {
  return {
    id: 'r1',
    imp: [{ id: 'i1', banner: { w: 300, h: 250 }, ext: { smash: {
      dsp: { id: 333, knownBidder: 'triplelift', params: { inventoryCode: 'slot' }, destination: { url: 'https://tlx.3lift.com' } },
      ssp: { id: 100, knownBidder: 'pubmatic' },
    }}}],
    site: { page: 'https://example.com' },
    tmax: 500,
  };
}

function makeDspResponse() {
  return {
    id: 'r1',
    seatbid: [{
      seat: 'tl',
      bid: [{ id: 'b1', impid: 'i1', price: 1.5, adm: '<div>ad</div>', w: 300, h: 250 }],
    }],
    cur: 'USD',
  };
}

function makeClient(result) {
  return { request: async () => result };
}

function isNoBid(result) {
  return Array.isArray(result?.seatbid) && result.seatbid.length === 0;
}

test('returns bid response on success', async () => {
  const registry = createRegistry();
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(result);
  assert.equal(result.seatbid[0].bid[0].price, 1.5);
});

test('response has ext.smash meta', async () => {
  const registry = createRegistry();
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(result.ext?.smash?.requestId);
  assert.equal(result.ext.smash.dsp.status, 'ok');
});

test('ext.smash has elapsed and pipeline on success', async () => {
  const registry = createRegistry();
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(result.ext.smash.elapsed >= 0);
  assert.ok(Array.isArray(result.ext.smash.pipeline));
});

test('no-bid on DSP no-bid: seatbid empty + ext.smash', async () => {
  const registry = createRegistry();
  const client = makeClient({ status: 'no-bid' });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(isNoBid(result));
  assert.ok(result.ext?.smash?.requestId);
  assert.equal(result.ext.smash.dsp.status, 'no-bid');
});

test('no-bid on DSP timeout: dsp.status=timeout', async () => {
  const registry = createRegistry();
  const client = makeClient({ status: 'timeout' });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(isNoBid(result));
  assert.equal(result.ext.smash.dsp.status, 'timeout');
});

test('no-bid when prebid-dsp hook blocks: blockedBy=prebid-dsp', async () => {
  const registry = createRegistry();
  registry.register('prebid-dsp', null, () => null, 'blocker');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(isNoBid(result));
  assert.equal(result.ext.smash.blockedBy, 'prebid-dsp');
});

test('no-bid when prebid-ssp blocks: blockedBy=prebid-ssp, no dsp field', async () => {
  const registry = createRegistry();
  registry.register('prebid-ssp', null, () => null, 'blocker');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(isNoBid(result));
  assert.equal(result.ext.smash.blockedBy, 'prebid-ssp');
  assert.equal(result.ext.smash.dsp, undefined);
});

test('records blockedBy when hook returns null', async () => {
  let capturedCtx;
  const registry = createRegistry();
  registry.register('prebid-ssp', null, ctx => { capturedCtx = ctx; return null; }, 'spy');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.equal(capturedCtx.meta.blockedBy, 'prebid-ssp');
});

test('catches handler errors and records them in meta.errors', async () => {
  let capturedCtx;
  const registry = createRegistry();
  registry.register('prebid-ssp', null, ctx => { capturedCtx = ctx; return ctx; }, 'passthrough');
  registry.register('prebid-dsp', null, () => { throw new Error('boom'); }, 'thrower');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.equal(capturedCtx.meta.errors.length, 1);
  assert.equal(capturedCtx.meta.errors[0].error, 'boom');
});

test('a decide hook that throws null is a no-bid, not a crash', async () => {
  let capturedCtx;
  const registry = createRegistry();
  registry.register('prebid-ssp', null, ctx => { capturedCtx = ctx; return ctx; }, 'passthrough');
  registry.register('prebid-dsp', null, () => { throw null; }, 'thrower');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.equal(capturedCtx.meta.blockedBy, 'prebid-dsp');
  assert.equal(capturedCtx.meta.errors[0].error, 'null');
});

test('throws ProtocolError on missing protocol header', async () => {
  const registry = createRegistry();
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  await assert.rejects(
    () => pipeline({ headers: {} }, makeBidRequest(), registry, client),
    { name: 'ProtocolError' },
  );
});

test('prebid hook can modify request (set patches)', async () => {
  const registry = createRegistry();
  registry.register('prebid-dsp', null, ctx => {
    ctx.set('imp.secure', 1);
    return ctx;
  }, 'hook');

  let capturedDspBody;
  const client = {
    request: async ({ body }) => {
      capturedDspBody = body;
      return { status: 'no-bid' };
    },
  };

  await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.equal(capturedDspBody.imp[0].secure, 1);
});

test('pipeline trace records stages and handler labels', async () => {
  const registry = createRegistry();
  registry.register('prebid-dsp', null, ctx => ctx, 'my-hook');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);

  const stages = result.ext.smash.pipeline.map(e => e.stage);
  assert.ok(stages.includes('prebid-dsp'));

  const dspStage = result.ext.smash.pipeline.find(e => e.stage === 'prebid-dsp');
  assert.ok(dspStage.handlers.includes('my-hook'));
});

test('pipeline trace records blocking handler label', async () => {
  const registry = createRegistry();
  registry.register('postbid-ssp', null, () => null, 'my-filter');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);

  assert.ok(isNoBid(result));
  const stage = result.ext.smash.pipeline.find(e => e.stage === 'postbid-ssp');
  assert.ok(stage.handlers.includes('my-filter'));
  assert.equal(result.ext.smash.blockedBy, 'postbid-ssp');
});

test('no-bid response always has ext.smash.elapsed', async () => {
  const registry = createRegistry();
  registry.register('prebid-ssp', null, () => null, 'early-block');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(result.ext.smash.elapsed >= 0);
});

// stored response

test('storedResponse: DSP client is not called when hook sets ctx._storedResponse', async () => {
  const registry = createRegistry();
  let clientCalled = false;
  const client = { request: async () => { clientCalled = true; return { status: 'ok', body: makeDspResponse() }; } };
  registry.register('prebid-dsp', null, ctx => {
    ctx._storedResponse = makeDspResponse();
    ctx.responses = [];
    return ctx;
  }, 'stored-response-hook');
  await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.equal(clientCalled, false);
});

test('storedResponse: bid from _storedResponse is returned', async () => {
  const registry = createRegistry();
  const stored = { id: 'r1', seatbid: [{ seat: 'mock', bid: [{ id: 'b1', impid: 'i1', price: 5.0, adm: '<div>stored</div>', w: 300, h: 250 }] }], cur: 'USD' };
  registry.register('prebid-dsp', null, ctx => {
    ctx._storedResponse = stored;
    return ctx;
  }, 'stored-response-hook');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(result.seatbid?.length > 0);
  assert.equal(result.seatbid[0].bid[0].price, 5.0);
});

test('storedResponse: ctx._rawDspResponse is set to _storedResponse body', async () => {
  const registry = createRegistry();
  const stored = makeDspResponse();
  let capturedCtx;
  registry.register('prebid-dsp', null, ctx => {
    ctx._storedResponse = stored;
    return ctx;
  }, 'stored-response-hook');
  registry.register('postbid-dsp', null, ctx => {
    capturedCtx = ctx;
    return ctx;
  }, 'spy');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.equal(capturedCtx._rawDspResponse, stored);
});

test('storedResponse: postbid-dsp and postbid-ssp hooks run after stored response', async () => {
  const registry = createRegistry();
  const stages = [];
  registry.register('prebid-dsp', null, ctx => { ctx._storedResponse = makeDspResponse(); return ctx; }, 'stored');
  registry.register('postbid-dsp', null, ctx => { stages.push('postbid-dsp'); return ctx; }, 'spy-postbid-dsp');
  registry.register('postbid-ssp', null, ctx => { stages.push('postbid-ssp'); return ctx; }, 'spy-postbid-ssp');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(stages.includes('postbid-dsp'));
  assert.ok(stages.includes('postbid-ssp'));
});

test('storedResponse: postbid hook can block stored response', async () => {
  const registry = createRegistry();
  registry.register('prebid-dsp', null, ctx => { ctx._storedResponse = makeDspResponse(); return ctx; }, 'stored');
  registry.register('postbid-dsp', null, () => null, 'blocker');
  const client = makeClient({ status: 'ok', body: makeDspResponse() });
  const result = await pipeline(makeReq(), makeBidRequest(), registry, client);
  assert.ok(isNoBid(result));
  assert.equal(result.ext.smash.blockedBy, 'postbid-dsp');
});

test('core metrics carry the client the caller named', async () => {
  // One install serves several seats, so every core metric has to say whose
  // request it was. The caller states it in ext.smash.ext, which is the only
  // place that is about the caller rather than about a seat.
  const { registry: metrics } = await import('../core/metrics.js');

  const body = makeBidRequest();
  body.imp[0].ext.smash.ext = { client: 'acme' };
  await pipeline(makeReq(), body, createRegistry(), makeClient({ status: 'ok', body: makeDspResponse() }));

  const requests = await metrics.getSingleMetricAsString('smash_requests_total');
  assert.match(requests, /client="acme"/);

  const duration = await metrics.getSingleMetricAsString('smash_request_duration_milliseconds');
  assert.match(duration, /client="acme"/);
});

test('a caller that names no client is counted, not dropped', async () => {
  const { registry: metrics } = await import('../core/metrics.js');

  await pipeline(makeReq(), makeBidRequest(), createRegistry(), makeClient({ status: 'ok', body: makeDspResponse() }));

  const requests = await metrics.getSingleMetricAsString('smash_requests_total');
  assert.match(requests, /client="unknown"/, 'an older caller still shows up, under a name that says so');
});

const OBSERVE = { type: HOOK_TYPE.OBSERVE };

function makeWireClient(result) {
  const sent = [];
  return {
    sent,
    request: async (req) => {
      sent.push(req.serialize ? req.serialize() : JSON.stringify(req.body));
      return result;
    },
  };
}

const DSP_OK = { status: 'ok', body: makeDspResponse(), headers: { 'x-dsp': 'yes' }, raw: JSON.stringify(makeDspResponse()) };

function spyOn(registry, stage, opts) {
  const seen = [];
  registry.register(stage, null, ctx => { seen.push(ctx); return ctx; }, `spy-${stage}`, opts);
  return seen;
}

describe('ctx.io: the DSP request and response as on the wire', () => {
  test('io holds the built request, serialized once, and the response', async () => {
    const registry = createRegistry();
    const seen = spyOn(registry, 'on-dsp-response', OBSERVE);
    const client = makeWireClient(DSP_OK);
    await pipeline(makeReq(), makeBidRequest(), registry, client);

    const { dspRequest, dspResponse } = seen[0].io;
    assert.equal(dspRequest.url, 'https://tlx.3lift.com');
    assert.equal(dspRequest.serialize(), client.sent[0], 'the same string the client wrote');
    assert.deepEqual(dspResponse, { headers: { 'x-dsp': 'yes' }, raw: DSP_OK.raw });
  });

  test('io.dspResponse is null when no response came', async () => {
    const registry = createRegistry();
    const seen = spyOn(registry, 'on-dsp-response', OBSERVE);
    await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient({ status: 'timeout' }));
    assert.equal(seen[0].io.dspResponse, null);
    assert.ok(seen[0].io.dspRequest);
  });

  test('io.dspResponse.raw is null when the body was not read', async () => {
    const registry = createRegistry();
    const seen = spyOn(registry, 'on-dsp-response', OBSERVE);
    await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient({ status: 'no-bid', headers: {} }));
    assert.deepEqual(seen[0].io.dspResponse, { headers: {}, raw: null });
  });

  test('io stays empty when the DSP is not called', async () => {
    const registry = createRegistry();
    let ctx;
    registry.register('prebid-dsp', null, c => { ctx = c; return null; }, 'blocker');
    await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.deepEqual(ctx.io, { dspRequest: null, dspResponse: null });
  });

  test('nothing from io reaches the caller', async () => {
    const registry = createRegistry();
    registry.register('prebid-dsp', null, ctx => { ctx.header('Authorization', 'Bearer secret-token'); return ctx; }, 'adapter');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.deepEqual(Object.keys(result.ext.smash.dsp), ['latency', 'status', 'code']);
    assert.ok(!JSON.stringify(result).includes('secret-token'));
  });
});

describe('on-dsp-response', () => {
  for (const result of [
    DSP_OK,
    { status: 'ok', body: { id: 'r1', seatbid: [] }, headers: {}, raw: '{"id":"r1","seatbid":[]}' },
    { status: 'no-bid', headers: {} },
    { status: 'dsp-error', code: 500, headers: {} },
    { status: 'timeout' },
    { status: 'error', message: 'ECONNREFUSED' },
  ]) {
    test(`on-dsp-response runs on a DSP ${result.status}${result.body?.seatbid?.length === 0 ? ' with empty seatbid' : ''}`, async () => {
      const registry = createRegistry();
      const seen = spyOn(registry, 'on-dsp-response', OBSERVE);
      await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(result));
      assert.equal(seen.length, 1);
      assert.equal(seen[0].meta.dsp.status, result.status);
    });
  }

  test('on-dsp-response runs before postbid-dsp', async () => {
    const registry = createRegistry();
    const order = [];
    registry.register('postbid-dsp', null, ctx => { order.push('postbid-dsp'); return ctx; }, 'p');
    registry.register('on-dsp-response', null, ctx => { order.push('on-dsp-response'); return ctx; }, 'o', OBSERVE);
    await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.deepEqual(order, ['on-dsp-response', 'postbid-dsp']);
  });

  test('on-dsp-response does not run when the DSP is not called', async () => {
    const registry = createRegistry();
    registry.register('prebid-dsp', null, () => null, 'blocker');
    const seen = spyOn(registry, 'on-dsp-response', OBSERVE);
    await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.equal(seen.length, 0);
  });

  test('on-dsp-response does not run on a stored response', async () => {
    const registry = createRegistry();
    registry.register('prebid-dsp', null, ctx => { ctx._storedResponse = makeDspResponse(); return ctx; }, 'stored');
    const seen = spyOn(registry, 'on-dsp-response', OBSERVE);
    await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.equal(seen.length, 0);
  });

  test('the trace lists on-dsp-response after a DSP call, empty when nothing is registered', async () => {
    const result = await pipeline(makeReq(), makeBidRequest(), createRegistry(), makeWireClient(DSP_OK));
    assert.deepEqual(result.ext.smash.pipeline.find(e => e.stage === 'on-dsp-response'), { stage: 'on-dsp-response', handlers: [] });
  });
});

describe('hook types in runChain', () => {
  test('a decide hook on on-dsp-response can reject the response', async () => {
    const registry = createRegistry();
    registry.register('on-dsp-response', null, () => null, 'reject');
    const postbid = spyOn(registry, 'postbid-dsp');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.ok(isNoBid(result));
    assert.equal(result.ext.smash.blockedBy, 'on-dsp-response');
    assert.equal(postbid.length, 0);
  });

  test('an observer returning null does not block', async () => {
    const registry = createRegistry();
    registry.register('on-dsp-response', null, () => null, 'watch', OBSERVE);
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.equal(result.ext.smash.blockedBy, undefined);
  });

  test('an observer that throws is recorded and does not block', async () => {
    const registry = createRegistry();
    registry.register('on-dsp-response', null, () => { throw new Error('observer boom'); }, 'watch', OBSERVE);
    const after = spyOn(registry, 'on-dsp-response', OBSERVE);
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.equal(result.ext.smash.blockedBy, undefined);
    assert.deepEqual(result.ext.smash.errors, [{ stage: 'on-dsp-response', handler: 'watch', error: 'observer boom' }]);
    assert.equal(after.length, 1, 'the observers after it still run');
  });

  test('observers run after the decide hooks of the stage, also when one of them blocked', async () => {
    const registry = createRegistry();
    const order = [];
    registry.register('prebid-dsp', null, ctx => { order.push('observe'); return ctx; }, 'watch', OBSERVE);
    registry.register('prebid-dsp', { dsp: { knownBidder: 'triplelift' } }, () => { order.push('decide'); return null; }, 'block');
    registry.register('prebid-dsp', { dsp: { knownBidder: 'triplelift' } }, ctx => { order.push('skipped'); return ctx; }, 'after-block');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));

    assert.deepEqual(order, ['decide', 'observe']);
    assert.ok(isNoBid(result));
    assert.equal(result.ext.smash.blockedBy, 'prebid-dsp');
    assert.deepEqual(result.ext.smash.pipeline.find(e => e.stage === 'prebid-dsp').handlers, ['block', 'watch']);
  });

  test('the pipeline does not wait for an observer', async () => {
    const registry = createRegistry();
    let release;
    registry.register('on-dsp-response', null, () => new Promise(resolve => { release = resolve; }), 'slow', OBSERVE);
    const postbid = spyOn(registry, 'postbid-dsp');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.equal(postbid.length, 1, 'the next stage ran while the observer was still pending');
    release();
  });

  test('the synchronous part of an async observer runs before the next hook', async () => {
    const registry = createRegistry();
    const order = [];
    registry.register('on-dsp-response', null, async ctx => {
      order.push('observer');
      ctx.report('watch', { seen: true });
      await new Promise(() => {});
    }, 'watch', OBSERVE);
    registry.register('postbid-dsp', null, ctx => { order.push('postbid-dsp'); return ctx; }, 'next');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.deepEqual(order, ['observer', 'postbid-dsp']);
    assert.deepEqual(result.ext.smash.ext, { watch: { seen: true } });
  });

  test('an observer that rejects is counted, not reported, and does not block', async () => {
    const registry = createRegistry();
    registry.register('on-dsp-response', null, async () => { throw new Error('async boom'); }, 'rejecting-watch', OBSERVE);
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    await setImmediate();
    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.equal(result.ext.smash.blockedBy, undefined);
    assert.equal(result.ext.smash.errors, undefined);
    const { registry: metrics } = await import('../core/metrics.js');
    const errors = await metrics.getSingleMetricAsString('smash_observer_errors_total');
    assert.match(errors, /stage="on-dsp-response",handler="rejecting-watch"} 1/);
  });

  test('an observer that throws undefined is recorded and does not block', async () => {
    const registry = createRegistry();
    registry.register('on-dsp-response', null, () => { throw undefined; }, 'watch', OBSERVE);
    const after = spyOn(registry, 'on-dsp-response', OBSERVE);
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.deepEqual(result.ext.smash.errors, [{ stage: 'on-dsp-response', handler: 'watch', error: 'undefined' }]);
    assert.equal(after.length, 1, 'the observers after it still run');
  });

  test('a decide hook that throws blocks, and the observers still run', async () => {
    const registry = createRegistry();
    const watched = spyOn(registry, 'postbid-ssp', OBSERVE);
    registry.register('postbid-ssp', null, () => { throw new Error('decide boom'); }, 'boom');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeWireClient(DSP_OK));
    assert.ok(isNoBid(result));
    assert.equal(result.ext.smash.blockedBy, 'postbid-ssp');
    assert.equal(watched.length, 1);
  });
});
