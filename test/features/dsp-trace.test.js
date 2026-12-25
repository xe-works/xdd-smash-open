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

const OK = { code: 200, headers: { 'x-dsp': 'yes' }, response: DSP_RAW };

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
      assert.equal(registry.resolve('postbid-dsp', {}).length, 0);
    }
  });

  test('when enabled: one observer on postbid-dsp', () => {
    const registry = createRegistry();
    const info = register(registry, null, { dspTrace: { enabled: true } });
    assert.equal(info.stage, 'postbid-dsp');
    assert.deepEqual(registry.resolveLabeled('postbid-dsp', {}, HOOK_TYPE.OBSERVE).map(h => h.label), ['dsp-trace/postbid-dsp']);
    assert.equal(registry.resolve('postbid-dsp', {}, HOOK_TYPE.DECIDE).length, 0);
  });
});

describe('the trace', () => {
  test('a bid carries the DSP request as sent and the DSP response as received', async () => {
    const client = makeClient(OK);
    const result = await pipeline(makeReq(), makeBidRequest(), makeRegistry(), client);

    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.deepEqual(traceOf(result), {
      request: { url: 'https://dsp.example/bid', raw: client.sent[0] },
      response: { raw: DSP_RAW },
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

  for (const [name, result, raw, status] of [
    ['an empty seatbid', { code: 200, headers: {}, response: '{"id":"r1","seatbid":[]}' }, '{"id":"r1","seatbid":[]}', 'no-bid'],
    ['a 204', { code: 204, headers: {}, response: null }, null, 'no-bid'],
    ['a non-200', { code: 500, headers: {}, response: 'boom' }, 'boom', 'dsp-error'],
    ['a timeout', { failure: 'timeout' }, null, 'timeout'],
    ['a network error', { failure: 'error', message: 'ECONNREFUSED' }, null, 'error'],
  ]) {
    test(`a no-bid after ${name} carries the request and what came back`, async () => {
      const client = makeClient(result);
      const out = await pipeline(makeReq(), makeBidRequest(), makeRegistry(), client);
      assert.deepEqual(out.seatbid, []);
      assert.equal(traceOf(out).request.raw, client.sent[0]);
      assert.deepEqual(traceOf(out).response, { raw });
      assert.equal(out.ext.smash.dsp.status, status);
    });
  }

  test('nothing when the DSP was not called', async () => {
    const registry = makeRegistry();
    registry.register('prebid-dsp', null, () => null, 'blocker');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeClient(OK));
    assert.equal(traceOf(result), undefined);
  });

  test('nothing on a stored response, and no error', async () => {
    const registry = makeRegistry();
    registry.register('prebid-dsp', null, ctx => { ctx._storedResponse = OK; return ctx; }, 'stored');
    const result = await pipeline(makeReq(), makeBidRequest(), registry, makeClient(OK));
    assert.equal(result.seatbid[0].bid[0].price, 1.5);
    assert.equal(traceOf(result), undefined);
    assert.equal(result.ext.smash.errors, undefined);
  });
});
