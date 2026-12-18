import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResponse, buildResponse, buildNoResponse } from '../core/protocol/openrtb25/normalize.js';

const DSP_RESPONSE = {
  id: 'r1',
  seatbid: [{
    seat: 'tl',
    bid: [{ id: 'b1', impid: 'i1', price: 1.5, adm: '<div>ad</div>', w: 300, h: 250 }],
  }],
  cur: 'USD',
};

const bidsOf = body => parseResponse({ code: 200, headers: {}, response: JSON.stringify(body) }).bids;

function makeCtx(responses, rawDsp = DSP_RESPONSE) {
  return {
    responses,
    io: { dspRequest: null, dspResponse: { headers: {}, raw: JSON.stringify(rawDsp) } },
    meta: { requestId: 'req-1', tmax: 300, dsp: { latency: 50, status: 'ok', code: 200 }, errors: [] },
  };
}

describe('parseResponse: what the client got from the DSP → the outcome of the call', () => {
  const RAW = JSON.stringify(DSP_RESPONSE);

  test('a 200 with a bid is ok, with the bids', () => {
    const outcome = parseResponse({ code: 200, headers: {}, response: RAW });
    assert.deepEqual(Object.keys(outcome), ['status', 'code', 'bids']);
    assert.equal(outcome.status, 'ok');
    assert.equal(outcome.code, 200);
    assert.equal(outcome.bids.length, 1);
    assert.equal(outcome.bids[0].price, 1.5);
  });

  for (const [name, raw] of [
    ['an empty seatbid', '{"id":"r1","seatbid":[]}'],
    ['no seatbid', '{"id":"r1","nbr":2}'],
    ['bids without a price', '{"seatbid":[{"bid":[{"id":"b1","impid":"i1"}]}]}'],
  ]) {
    test(`a 200 without bids is a no-bid with code 200: ${name}`, () => {
      const outcome = parseResponse({ code: 200, headers: {}, response: raw });
      assert.deepEqual(outcome, { status: 'no-bid', code: 200, bids: null });
    });
  }

  for (const [name, result, outcome] of [
    ['a 204', { code: 204, headers: {}, response: null }, { status: 'no-bid', code: 204 }],
    ['a 200 that is not JSON', { code: 200, headers: {}, response: 'not json' }, { status: 'dsp-error', code: 200 }],
    ['a 200 without a body', { code: 200, headers: {}, response: null }, { status: 'dsp-error', code: 200 }],
    ['a 200 with JSON that is not an object', { code: 200, headers: {}, response: '"bid"' }, { status: 'dsp-error', code: 200 }],
    ['a 500', { code: 500, headers: {}, response: 'boom' }, { status: 'dsp-error', code: 500 }],
    ['a timeout', { failure: 'timeout' }, { status: 'timeout', code: null }],
    ['a network error', { failure: 'error', message: 'ECONNREFUSED' }, { status: 'error', code: null }],
  ]) {
    test(`${name} has no bids: ${outcome.status}`, () => {
      assert.deepEqual(parseResponse(result), { ...outcome, bids: null });
    });
  }
});

test('parseResponse: no bids for an empty body', () => {
  assert.equal(bidsOf({}), null);
  assert.equal(bidsOf({ seatbid: [] }), null);
});

test('parseResponse skips bids without price', () => {
  const body = { seatbid: [{ bid: [{ id: 'b1', impid: 'i1' }] }] };
  assert.equal(bidsOf(body), null);
});

test('parseResponse parses bid fields', () => {
  const bids = bidsOf(DSP_RESPONSE);
  assert.equal(bids.length, 1);
  assert.equal(bids[0].price, 1.5);
  assert.equal(bids[0].id, 'b1');
  assert.equal(bids[0]._seat, 'tl');
});

test('parseResponse tracks seat and bid positions', () => {
  const bids = bidsOf(DSP_RESPONSE);
  assert.equal(bids[0]._seatIndex, 0);
  assert.equal(bids[0]._bidIndex, 0);
});

test('parseResponse tracks position across multiple seats', () => {
  const body = {
    seatbid: [
      { seat: 'a', bid: [{ id: 'b1', impid: 'i1', price: 1.0 }] },
      { seat: 'b', bid: [{ id: 'b2', impid: 'i2', price: 2.0 }] },
    ],
  };
  const bids = bidsOf(body);
  assert.equal(bids[0]._seatIndex, 0);
  assert.equal(bids[1]._seatIndex, 1);
});

test('buildResponse returns null if no responses', () => {
  assert.equal(buildResponse(makeCtx([])), null);
});

for (const [name, dspResponse] of [
  ['no DSP response', null],
  ['a DSP body that is not JSON', { headers: {}, raw: 'not json' }],
]) {
  test(`buildResponse returns null on ${name}`, () => {
    const ctx = { responses: [{}], io: { dspRequest: null, dspResponse } };
    assert.equal(buildResponse(ctx), null);
  });
}

test('buildResponse builds from ctx.io.dspResponse.raw and leaves it as received', () => {
  const ctx = makeCtx(bidsOf(DSP_RESPONSE));
  ctx.responses[0].set('price', 9.99);
  const raw = ctx.io.dspResponse.raw;
  const result = buildResponse(ctx);
  assert.equal(result.seatbid[0].bid[0].price, 9.99);
  assert.equal(result.id, 'r1');
  assert.equal(result.cur, 'USD');
  assert.equal(ctx.io.dspResponse.raw, raw);
  assert.deepEqual(JSON.parse(ctx.io.dspResponse.raw), DSP_RESPONSE);
});

test('buildResponse removes filtered bids', () => {
  const rawWithTwo = {
    id: 'r1',
    seatbid: [{ seat: 'tl', bid: [
      { id: 'b1', impid: 'i1', price: 1.0 },
      { id: 'b2', impid: 'i2', price: 2.0 },
    ]}],
  };
  const bids = bidsOf(rawWithTwo);
  const ctx = makeCtx([bids[0]], rawWithTwo); // keep only first
  const result = buildResponse(ctx);
  assert.equal(result.seatbid[0].bid.length, 1);
  assert.equal(result.seatbid[0].bid[0].id, 'b1');
});

test('buildResponse applies per-bid patches', () => {
  const bids = bidsOf(DSP_RESPONSE);
  bids[0].set('price', 9.99);
  const result = buildResponse(makeCtx(bids));
  assert.equal(result.seatbid[0].bid[0].price, 9.99);
});

test('buildResponse replaces adm when creative is dirty', () => {
  const bids = bidsOf(DSP_RESPONSE);
  bids[0].creative.inject(adm => adm + '<!-- tracked -->');
  const result = buildResponse(makeCtx(bids));
  assert.ok(result.seatbid[0].bid[0].adm.includes('<!-- tracked -->'));
});

test('buildResponse does not call serialize when creative is clean', () => {
  const bids = bidsOf(DSP_RESPONSE);
  const result = buildResponse(makeCtx(bids));
  // adm should be exactly the original (no transformation applied)
  assert.equal(result.seatbid[0].bid[0].adm, '<div>ad</div>');
});

test('buildResponse includes meta in ext.smash', () => {
  const bids = bidsOf(DSP_RESPONSE);
  const result = buildResponse(makeCtx(bids));
  assert.equal(result.ext.smash.requestId, 'req-1');
  assert.equal(result.ext.smash.dsp.latency, 50);
});

test('buildResponse carries reported feature data in ext.smash.ext', () => {
  const ctx = makeCtx(bidsOf(DSP_RESPONSE));
  ctx._reportExt = { creativeGuard: { rejected: [{ crid: 'cr1', reason: 'no adm' }] } };

  const result = buildResponse(ctx);
  assert.deepEqual(result.ext.smash.ext.creativeGuard.rejected, [{ crid: 'cr1', reason: 'no adm' }]);
});

test('a no-bid carries reported feature data too', () => {
  const ctx = makeCtx([]);
  ctx._reportExt = { creativeGuard: { rejected: 3 } };

  const result = buildNoResponse(ctx);
  assert.deepEqual(result.seatbid, [], 'still a no-bid');
  assert.equal(result.ext.smash.ext.creativeGuard.rejected, 3);
});

test('ext.smash has no ext key when nothing was reported', () => {
  const result = buildResponse(makeCtx(bidsOf(DSP_RESPONSE)));
  assert.equal(result.ext.smash.ext, undefined);
});

describe('ctx.io', () => {
  test('only the DSP body is used from ctx.io: the request and the headers never reach the caller', () => {
    const ctx = makeCtx(bidsOf(DSP_RESPONSE));
    ctx.io = {
      dspRequest: { url: 'https://dsp.example/bid', headers: { Authorization: 'Bearer secret' }, body: {} },
      dspResponse: { headers: { 'set-cookie': 'secret' }, raw: JSON.stringify(DSP_RESPONSE) },
    };

    const result = buildResponse(ctx);
    assert.deepEqual(result.ext.smash.dsp, { latency: 50, status: 'ok', code: 200 });
    assert.ok(!JSON.stringify(result).includes('secret'));
  });
});
