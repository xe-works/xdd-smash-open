import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { pipeline } from '../../core/pipeline.js';
import { createRegistry, HOOK_TYPE } from '../../core/registry.js';
import { register } from '../../features/dsp-trace/index.js';

const DSP_URL = 'https://user:pass@dsp.example/bid?key=secret';
const DSP_BODY = { id: 'r1', seatbid: [{ seat: 's', bid: [{ id: 'b1', impid: 'i1', price: 1.5, adm: '<div>ad</div>' }] }] };
const DSP_RAW = JSON.stringify(DSP_BODY);

function makeReq() {
  return { headers: { 'x-smash-protocol': 'openrtb/2.5' } };
}

function makeBidRequest({ trace = true } = {}) {
  return {
    id: 'r1',
    tmax: 500,
    imp: [{ id: 'i1', banner: { w: 300, h: 250 }, ext: { smash: {
      dsp: { id: 333, knownBidder: 'triplelift', destination: { url: DSP_URL } },
      ssp: { id: 100 },
      ext: trace ? { dspTrace: true } : {},
    } } }],
  };
}

function makeClient(result) {
  const sent = [];
  return {
    sent,
    request: async (req) => {
      sent.push(req.serialize());
      return result;
    },
  };
}

const OK = { status: 'ok', body: DSP_BODY, headers: { 'x-dsp': 'yes' }, raw: DSP_RAW };

function makeRegistry() {
  const registry = createRegistry();
  register(registry, null, { dspTrace: { enabled: true } });
  // an adapter that puts a credential into the DSP request headers
  registry.register('prebid-dsp', null, ctx => { ctx.header('Authorization', 'Bearer secret-token'); return ctx; }, 'adapter');
  return registry;
}

const traceOf = result => result.ext.smash.ext?.dspTrace;

describe('register', () => {
  test('off unless the root config enables it', () => {
    for (const cfg of [{}, { dspTrace: {} }, { dspTrace: { enabled: false } }, { dspTrace: { enabled: 'true' } }]) {
      const registry = createRegistry();
      assert.equal(register(registry, null, cfg), null);
      assert.equal(registry.resolve('on-dsp-response', {}).length, 0);
    }
  });

  test('when enabled: one observer on on-dsp-response', () => {
    const registry = createRegistry();
    const info = register(registry, null, { dspTrace: { enabled: true } });
    assert.equal(info.stage, 'on-dsp-response');
    assert.deepEqual(registry.resolveLabeled('on-dsp-response', {}, HOOK_TYPE.OBSERVE).map(h => h.label), ['dsp-trace/on-dsp-response']);
    assert.equal(registry.resolve('on-dsp-response', {}, HOOK_TYPE.DECIDE).length, 0);
  });
});

describe('the trace', () => {
  test('a bid carries the DSP request as sent and the DSP response as received', async () => {
    const client = makeClient(OK);
    const result = await pipeline(makeReq(), makeBidRequest(), makeRegistry(), client);

    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.deepEqual(traceOf(result), {
      request: { url: 'https://dsp.example/bid', raw: client.sent[0] },
      response: { status: 'ok', code: null, raw: DSP_RAW },
    });
  });

  test('no credentials reach the caller: no headers, the URL without user, password or query', async () => {
    const result = await pipeline(makeReq(), makeBidRequest(), makeRegistry(), makeClient(OK));
    const text = JSON.stringify(result);
    assert.ok(!text.includes('secret-token'));
    assert.ok(!text.includes('pass'));
    assert.ok(!text.includes('key=secret'));
  });

  test('nothing when the caller did not ask', async () => {
    const result = await pipeline(makeReq(), makeBidRequest({ trace: false }), makeRegistry(), makeClient(OK));
    assert.equal(traceOf(result), undefined);
  });

  test('a bid filtered by smash still carries the raw DSP response', async () => {
    const registry = makeRegistry();
    registry.register('postbid-dsp', null, () => null, 'filter');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeClient(OK));

    assert.deepEqual(result.seatbid, []);
    assert.equal(result.ext.smash.blockedBy, 'postbid-dsp');
    assert.equal(traceOf(result).response.raw, DSP_RAW);
  });

  for (const [name, result, response] of [
    ['an empty seatbid', { status: 'ok', body: { id: 'r1', seatbid: [] }, headers: {}, raw: '{"id":"r1","seatbid":[]}' }, { status: 'ok', code: null, raw: '{"id":"r1","seatbid":[]}' }],
    ['a 204', { status: 'no-bid', headers: {} }, { status: 'no-bid', code: null, raw: null }],
    ['a non-200', { status: 'dsp-error', code: 500, headers: {} }, { status: 'dsp-error', code: 500, raw: null }],
    ['a timeout', { status: 'timeout' }, { status: 'timeout', code: null, raw: null }],
    ['a network error', { status: 'error', message: 'ECONNREFUSED' }, { status: 'error', code: null, raw: null }],
  ]) {
    test(`a no-bid after ${name} carries the request and what came back`, async () => {
      const client = makeClient(result);
      const out = await pipeline(makeReq(), makeBidRequest(), makeRegistry(), client);
      assert.deepEqual(out.seatbid, []);
      assert.equal(traceOf(out).request.raw, client.sent[0]);
      assert.deepEqual(traceOf(out).response, response);
    });
  }

  test('nothing when the DSP was not called', async () => {
    const registry = makeRegistry();
    registry.register('prebid-dsp', null, () => null, 'blocker');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeClient(OK));
    assert.equal(traceOf(result), undefined);
  });

  test('runs after a decide hook that rejects the DSP response', async () => {
    const registry = makeRegistry();
    registry.register('on-dsp-response', null, () => null, 'reject');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeClient(OK));
    assert.equal(result.ext.smash.blockedBy, 'on-dsp-response');
    assert.equal(traceOf(result).response.raw, DSP_RAW);
  });
});
