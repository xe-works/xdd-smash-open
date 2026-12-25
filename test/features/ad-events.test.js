import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import { pipeline } from '../../core/pipeline.js';
import { createRegistry } from '../../core/registry.js';
import { createServices } from '../../core/services.js';
import { registry as metrics } from '../../core/metrics.js';
import { InterfaceError } from '../../core/interfaces.js';
import { createTrackingService, register as registerTracking } from '../../services/tracking/index.js';
import { createAdEventsHook, register } from '../../features/ad-events/index.js';
import { EVENTS, touched } from '../../features/ad-events/events.js';
import { record } from '../../features/ad-events/metrics.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const TRACKING = { enabled: true, endpointUrl: 'https://smash.example/t', cdnScriptUrl: 'https://cdn.example/track.js', activeKeyid: 1, keyring: { 1: KEY } };
const SCRIPT = 'https://cdn.example/events.js';

const makeReq = () => ({ headers: { 'x-smash-protocol': 'openrtb/2.5' } });
const makeBidRequest = (extra = {}) => ({
  id: 'r1',
  imp: [{ id: 'i1', banner: { w: 320, h: 50 }, ext: { smash: { dsp: { id: 333, endpointId: 77, knownBidder: null, params: {}, destination: { url: 'https://dsp.example.com' } }, ssp: { id: 100 }, ext: { client: 'acme' } } } }],
  app: { bundle: 'com.app' },
  tmax: 500,
  ...extra,
});
const makeClient = (adm = '<div>ad</div>', mtype = 1) => ({
  request: async () => ({ code: 200, headers: {}, response: JSON.stringify({ id: 'r1', seatbid: [{ seat: 's1', bid: [{ id: 'b1', impid: 'i1', price: 1.5, adm, mtype, crid: 'crid-1', w: 320, h: 50 }] }], cur: 'USD' }) }),
});
const getAdm = result => result?.seatbid?.[0]?.bid?.[0]?.adm;

async function serve(cfg, { adm, mtype, request, random } = {}) {
  const trk = createTrackingService(TRACKING);
  const registry = createRegistry();
  registry.register('postbid-ssp', null, createAdEventsHook({ scriptUrl: SCRIPT, ...cfg }, trk, { random }), 'ad-events');
  const out = getAdm(await pipeline(makeReq(), makeBidRequest(request), registry, makeClient(adm, mtype)));
  return { out, trk };
}

const count = async (name, labels) => {
  const metric = (await metrics.getMetricsAsJSON()).find(m => m.name === name);
  return (metric?.values ?? []).filter(v => Object.entries(labels).every(([k, x]) => v.labels[k] === x) && !v.metricName?.endsWith('_bucket') && !v.metricName?.endsWith('_sum')).reduce((s, v) => s + v.value, 0);
};

describe('hook', () => {
  test('a banner gets the deferred script and a token with who it was for', async () => {
    const { out, trk } = await serve({});
    assert.ok(out.startsWith(`<div>ad</div><script data-src="${SCRIPT}" data-ep="https://smash.example/t" data-ctx="`));
    assert.ok(!/<script[^>]* src=/.test(out));
    const context = trk.unpack(out.match(/data-ctx="([^"]+)"/)[1]);
    assert.equal(context.client, 'acme');
    assert.equal(context.dspEndpoint, 77);
    assert.equal(context.crid, 'crid-1');
  });

  test('video and native are left alone', async () => {
    const vast = '<VAST><Ad><InLine></InLine></Ad></VAST>';
    assert.equal((await serve({}, { adm: vast, mtype: 2 })).out, vast);
    const native = JSON.stringify({ native: { ver: '1.2', assets: [], link: { url: 'https://adv.example' } } });
    assert.equal((await serve({}, { adm: native, mtype: 4 })).out, native);
  });

  test('share, targets and coppa narrow it down', async () => {
    const plain = '<div>ad</div>';
    assert.equal((await serve({ share: 0.1 }, { random: () => 0.5 })).out, plain);
    assert.notEqual((await serve({ share: 0.1 }, { random: () => 0.05 })).out, plain);
    assert.equal((await serve({ share: 0 })).out, plain);
    assert.equal((await serve({ targets: [{ dsp: { seatId: '999' } }] })).out, plain);
    assert.notEqual((await serve({ targets: [{ dsp: { seatId: '333' } }] })).out, plain);
    assert.equal((await serve({}, { request: { regs: { coppa: 1 } } })).out, plain);
    assert.notEqual((await serve({}, { request: { regs: { coppa: 0 } } })).out, plain);
  });

  test('a failure inside leaves the bid as it was', () => {
    const hook = createAdEventsHook({ scriptUrl: SCRIPT }, { inject() { throw new Error('boom'); } });
    const creative = { isHtml: true };
    const ctx = { responses: [{ creative }], dsp: { id: '1' }, meta: { errors: [] }, serialize: () => ({}) };
    assert.equal(hook(ctx), ctx);
    assert.deepEqual(ctx.meta.errors, [{ stage: 'tool', handler: 'tool/ad-events/postbid-ssp', error: 'boom' }]);
    assert.equal(ctx.responses[0]._adEventsDone, undefined);
  });
});

describe('register', () => {
  const services = (tracking = TRACKING) => {
    const s = createServices();
    registerTracking(s, { tracking });
    return s;
  };

  test('off by default, and without a script or a working tracking service', () => {
    assert.equal(register(createRegistry(), services(), {}), null);
    assert.equal(register(createRegistry(), services(), { adEvents: { enabled: true } }), null);
    assert.equal(register(createRegistry(), services({ enabled: false }), { adEvents: { enabled: true, scriptUrl: SCRIPT } }), null);
  });

  test('on: the hook is registered and every event is declared to tracking', () => {
    const s = services();
    const registry = createRegistry();
    const out = register(registry, s, { adEvents: { enabled: true, scriptUrl: SCRIPT } });
    assert.deepEqual(out, { side: 'feature', bidder: 'ad-events', stage: 'postbid-ssp', label: 'tool/ad-events/postbid-ssp' });
    assert.deepEqual(s.get('tracking').events().map(e => e.name), Object.keys(EVENTS));
    assert.equal(registry.describe()['postbid-ssp'].length, 1);
  });

  test('a tracking service that is missing or too old leaves the feature out with a reason', () => {
    const on = { adEvents: { enabled: true, scriptUrl: SCRIPT } };
    assert.throws(() => register(createRegistry(), createServices(), on), InterfaceError);
    const old = createServices();
    old.register('tracking', { inject() {} }, { version: 1, methods: ['inject'] });
    assert.throws(() => register(createRegistry(), old, on), /ad-events: needs service "tracking" version 2 with inject, defineEvent, on, found version 1/);
  });

  test('an event sent to the endpoint ends up in the metrics', async () => {
    const s = services();
    register(createRegistry(), s, { adEvents: { enabled: true, scriptUrl: SCRIPT } });
    const trk = s.get('tracking');
    const labels = { client: 'reg-co', endpoint_id: 5 };
    const send = async body => {
      const req = Readable.from([Buffer.from(JSON.stringify({ v: 1, t: trk.pack({ client: 'reg-co', dspEndpoint: 5 }), ...body }))]);
      req.method = 'POST';
      req.url = '/t';
      req.headers = {};
      await trk.handleCallback(req, { writeHead() {}, end() {} });
    };
    await send({ e: 'show', s: 1, d: { via: 'io', ms: 10 } });
    await send({ e: 'click', s: 1, d: { how: 'link', trusted: true, sinceShown: 900, touch: { ago: 40, trusted: true } } });
    assert.equal(await count('smash_ad_events_total', { ...labels, event: 'show' }), 1);
    assert.equal(await count('smash_ad_clicks_total', { ...labels, how: 'link', touch: 'yes' }), 1);
  });
});

describe('metrics', () => {
  const context = { client: 'm-co', dspEndpoint: 9 };
  const labels = { client: 'm-co', endpoint_id: 9 };

  test('a focus is counted as an event and never as a click', async () => {
    record({ event: 'focus', data: { ms: 1 }, context });
    record({ event: 'load', data: {}, context });
    assert.equal(await count('smash_ad_events_total', { ...labels, event: 'focus' }), 1);
    assert.equal(await count('smash_ad_events_total', { ...labels, event: 'load' }), 1);
    assert.equal(await count('smash_ad_clicks_total', labels), 0);
  });

  test('a click is split by how it was noticed and by its touch', async () => {
    record({ event: 'click', data: { how: 'link', sinceShown: 700, touch: { ago: 60, trusted: true } }, context });
    record({ event: 'click', data: { how: 'mraid' }, context });
    record({ event: 'click', data: { how: 'window', touch: { ago: 9000, trusted: true } }, context });
    record({ event: 'click', data: { how: 'link', touch: { ago: 60, trusted: false } }, context });
    record({ event: 'click', data: { how: '<x>' }, context });
    assert.equal(await count('smash_ad_clicks_total', { ...labels, how: 'link', touch: 'yes' }), 1);
    assert.equal(await count('smash_ad_clicks_total', { ...labels, how: 'link', touch: 'no' }), 1);
    assert.equal(await count('smash_ad_clicks_total', { ...labels, how: 'mraid', touch: 'no' }), 1);
    assert.equal(await count('smash_ad_clicks_total', { ...labels, how: 'window', touch: 'no' }), 1);
    assert.equal(await count('smash_ad_clicks_total', { ...labels, how: 'other', touch: 'no' }), 1);
    assert.equal(await count('smash_ad_click_delay_milliseconds', { ...labels, le: undefined }), 1);
  });

  test('labels fall back when the context has none', async () => {
    record({ event: 'end', data: {}, context: { dsp: 'seat-1' } });
    record({ event: 'end', data: {}, context: null });
    assert.equal(await count('smash_ad_events_total', { client: 'unknown', endpoint_id: 'seat-1', event: 'end' }), 1);
    assert.equal(await count('smash_ad_events_total', { client: 'unknown', endpoint_id: 'unknown', event: 'end' }), 1);
  });

  test('touched: a trusted touch close enough to the click', () => {
    assert.equal(touched({ touch: { ago: 2000, trusted: true } }), true);
    assert.equal(touched({ touch: { ago: 2001, trusted: true } }), false);
    assert.equal(touched({ touch: { ago: 5 } }), false);
    assert.equal(touched({}), false);
  });
});

describe('client script', () => {
  const code = readFileSync(new URL('../../features/ad-events/client/events.js', import.meta.url), 'utf8');
  const trk = createTrackingService(TRACKING);
  for (const [name, fields] of Object.entries(EVENTS)) trk.defineEvent(name, fields);

  function page({ mraid, early = [], box = 50, io = true } = {}) {
    const sent = [];
    const on = {};
    const timers = [];
    const clock = { t: 5000 };
    let observer;
    let hidden;
    const nav = { sendBeacon: (e, b) => { sent.push(JSON.parse(b)); return true; } };
    const w = { innerWidth: box && 320, innerHeight: box, addEventListener: (n, f) => { (on[n] ??= []).push(f); }, open: () => 'opened', mraid };
    if (io) w.IntersectionObserver = class { constructor(f) { observer = f; } observe() {} };
    w.parent = w;
    const d = { currentScript: { smashQ: early, smashT: 4000, getAttribute: k => ({ 'data-smash-ep': 'e', 'data-smash-ctx': 'T' }[k]) }, activeElement: null, visibilityState: 'visible', body: {}, addEventListener: (n, f) => { hidden = f; } };
    class FakeDate extends Date { static now() { return clock.t; } }
    vm.runInNewContext(code, { window: w, document: d, navigator: nav, Date: FakeDate, setTimeout: (f, ms) => { timers.push([clock.t + (ms || 0), f]); return timers.length; }, clearTimeout: id => { if (timers[id - 1]) timers[id - 1][1] = () => {}; } });
    const at = ms => { clock.t += ms; for (const x of [...timers]) if (x[0] <= clock.t && !x.done) { x.done = true; x[1](); } };
    const fire = (n, e) => (on[n] ?? []).forEach(f => f({ type: n, ...e }));
    const of = e => sent.filter(m => m.e === e).map(m => m.d);
    return { sent, w, d, at, fire, of, names: () => sent.map(m => m.e), hide: () => { d.visibilityState = 'hidden'; hidden(); }, see: r => observer([{ intersectionRatio: r }]) };
  }

  const A = { tagName: 'A', href: 'https://x', getAttribute: () => 'https://x' };
  const FRAME = { tagName: 'IFRAME' };
  const tap = (p, hold = 80) => {
    p.fire('pointerdown', { isTrusted: true, pointerType: 'touch', clientX: 160, clientY: 25 });
    p.at(hold);
    p.fire('pointerup', { clientX: 161, clientY: 25 });
  };

  test('a tap on a link: one click with its touch', () => {
    const p = page();
    p.see(1); p.at(1000);
    tap(p);
    p.fire('click', { isTrusted: true, target: { tagName: 'IMG', parentNode: A }, defaultPrevented: false });
    p.at(0);
    assert.deepEqual(p.names(), ['load', 'show', 'view', 'click']);
    assert.deepEqual(p.of('click'), [{ how: 'link', trusted: true, ms: 2080, sinceShown: 1080, sinceSeen: 80, ratio: 100, vis: 'visible', touch: { ago: 80, trusted: true, kind: 'touch', x: 50, y: 50, hold: 80, moved: 1 } }]);
    assert.equal(p.sent[0].v, 1);
    assert.equal(p.sent[0].t, 'T');
  });

  test('a frame taking the focus is a focus, never a click, with or without a touch before it', () => {
    const p = page();
    p.see(1); p.at(500);
    p.d.activeElement = FRAME;
    p.fire('blur', {});
    p.at(0);
    p.hide();
    assert.deepEqual(p.of('click'), []);
    assert.deepEqual(p.of('focus'), [{ ms: 1500, sinceShown: 500, vis: 'visible' }]);
    assert.equal(p.of('end')[0].focus, true);
    assert.equal(p.of('end')[0].clicks, 0);

    const q = page();
    q.see(1);
    for (let i = 0; i < 5; i++) {
      q.d.activeElement = { tagName: 'IFRAME' };
      q.fire('blur', {});
      q.at(400);
    }
    q.d.activeElement = { tagName: 'DIV' };
    q.fire('blur', {});
    q.at(0);
    assert.equal(q.of('focus').length, 3);
    assert.equal(q.of('click').length, 0);
  });

  test('a click a script made carries no touch', () => {
    const opened = [];
    const mraid = { isViewable: () => true, open: u => opened.push(u), addEventListener() {} };
    const p = page({ mraid });
    mraid.open('https://land');
    assert.deepEqual(opened, ['https://land']);
    assert.deepEqual(p.of('click').map(c => [c.how, c.touch]), [['mraid', undefined]]);
    const q = page();
    q.fire('click', { isTrusted: false, target: A, defaultPrevented: false });
    q.at(0);
    assert.deepEqual(q.of('click').map(c => [c.how, c.trusted, c.touch]), [['link', false, undefined]]);
  });

  test('window.open still works and two ways of seeing one tap give one click', () => {
    const p = page();
    tap(p);
    assert.equal(p.w.open('x'), 'opened');
    p.fire('click', { isTrusted: true, target: A, defaultPrevented: false });
    p.at(0);
    assert.deepEqual(p.of('click').map(c => c.how), ['window']);
  });

  test('no more than five clicks from one ad', () => {
    const p = page();
    for (let i = 0; i < 8; i++) { p.w.open('x'); p.at(400); }
    assert.equal(p.of('click').length, 5);
  });

  test('a tap before the script arrived is not lost; prevented and in-page links are not clicks', () => {
    const p = page({ early: [[4300, { type: 'pointerdown', isTrusted: true, clientX: 0, clientY: 0 }], [4350, { type: 'pointerup', clientX: 0, clientY: 0 }], [4400, { type: 'click', isTrusted: true, target: A }]] });
    p.at(0);
    assert.equal(p.of('click').length, 1);
    assert.equal(p.of('click')[0].touch.hold, 50);
    const q = page();
    q.fire('click', { isTrusted: true, target: A, defaultPrevented: true });
    q.fire('click', { isTrusted: true, target: { tagName: 'A', href: 'h', getAttribute: () => '#top' } });
    q.fire('click', { isTrusted: true, target: { tagName: 'DIV', parentNode: null } });
    q.at(10);
    assert.equal(q.of('click').length, 0);
  });

  test('leaving right after a touch is a click named leave; later, cancelled or already seen is not', () => {
    const go = (wait, { open, cancel } = {}) => {
      const p = page();
      p.see(1); p.at(1000);
      p.fire('pointerdown', { isTrusted: true, clientX: 1, clientY: 1 });
      if (cancel) p.fire('pointercancel', {});
      if (open) p.w.open();
      p.at(wait);
      p.hide();
      return [p.of('click').map(c => c.how), p.of('end')[0].touchAgo];
    };
    assert.deepEqual(go(400), [['leave'], 400]);
    assert.deepEqual(go(5000), [[], 5000]);
    assert.deepEqual(go(400, { open: true }), [['window'], 400]);
    assert.deepEqual(go(400, { cancel: true }), [[], 400]);
  });

  test('beforeunload and pagehide after a touch give one click and one end', () => {
    const p = page();
    p.see(1); p.at(100);
    tap(p, 20);
    p.fire('beforeunload', {});
    p.at(0);
    p.fire('pagehide', {});
    p.fire('pagehide', {});
    assert.deepEqual(p.of('click').map(c => c.how), ['leave']);
    assert.deepEqual(p.of('end').map(e => [e.why, e.clicks, e.touches, e.focus]), [['pagehide', 1, 1, false]]);
  });

  test('a box of no size is loaded and not shown, until it gets a size', () => {
    const p = page({ box: 0 });
    p.see(1); p.at(2000);
    assert.deepEqual(p.names(), ['load']);
    p.w.innerWidth = 320; p.w.innerHeight = 50;
    p.fire('resize', {});
    p.at(1000);
    assert.deepEqual(p.names(), ['load', 'show', 'view']);
    assert.equal(p.of('show')[0].via, 'io');
  });

  test('an ad never on screen ends without a show; one that left view is not viewed', () => {
    const p = page({ box: 0 });
    p.hide();
    assert.deepEqual(p.names(), ['load']);
    const q = page();
    q.see(1); q.at(400); q.see(0.2); q.at(2000);
    q.see(1); q.at(300);
    q.hide();
    assert.deepEqual(q.names(), ['load', 'show', 'end']);
    assert.deepEqual([q.of('end')[0].onMs, q.of('end')[0].best, q.of('end')[0].why], [700, 100, 'hidden']);
  });

  test('MRAID: shown when the SDK says viewable, closed when it hides', () => {
    const on = {};
    let viewable = false;
    const mraid = { isViewable: () => viewable, open() {}, addEventListener: (n, f) => { on[n] = f; } };
    const p = page({ mraid });
    on.exposureChange(100);
    p.see(1);
    assert.deepEqual(p.names(), ['load']);
    viewable = true;
    on.viewableChange(true);
    on.exposureChange(100);
    p.at(1000);
    assert.deepEqual(p.names(), ['load', 'show', 'view']);
    assert.equal(p.of('show')[0].via, 'mraid');
    assert.equal(p.of('load')[0].mraid, true);
    on.viewableChange(false);
    on.stateChange('default');
    on.stateChange('hidden');
    assert.deepEqual(p.of('end').map(e => e.why), ['closed']);
  });

  test('without MRAID and IntersectionObserver the load is the show', () => {
    const p = page({ io: false });
    assert.deepEqual(p.names(), ['show', 'load']);
    assert.equal(p.of('show')[0].via, 'load');
  });

  test('no endpoint or token: nothing runs; a failing beacon falls back to fetch', () => {
    const calls = [];
    const ctx = { window: {}, document: { currentScript: { getAttribute: () => null } }, navigator: { sendBeacon: () => calls.push(1) }, Date };
    vm.runInNewContext(code, ctx);
    assert.equal(calls.length, 0);

    const fetched = [];
    const w = { innerWidth: 320, innerHeight: 50, addEventListener() {}, open() {} };
    w.parent = w;
    const d = { currentScript: { getAttribute: k => ({ 'data-smash-ep': 'e', 'data-smash-ctx': 'T' }[k]) }, visibilityState: 'visible', body: {}, addEventListener() {} };
    vm.runInNewContext(code, { window: w, document: d, navigator: { sendBeacon: () => false }, Date, setTimeout() {}, clearTimeout() {}, fetch: (u, o) => { fetched.push(JSON.parse(o.body).e); return Promise.resolve(); } });
    assert.deepEqual(fetched, ['show', 'load']);
  });

  test('everything the script sends passes the declared fields unchanged', () => {
    const p = page();
    p.see(1); p.at(1000);
    tap(p);
    p.fire('click', { isTrusted: true, target: A, defaultPrevented: false });
    p.at(0);
    p.d.activeElement = FRAME;
    p.fire('blur', {});
    p.at(0);
    p.hide();
    assert.deepEqual(p.names(), ['load', 'show', 'view', 'click', 'focus', 'end']);

    const got = [];
    trk.on('*', m => got.push(m));
    const token = trk.pack({ req: 'r1' });
    for (const m of p.sent) {
      const before = got.length;
      trk.handleCallback(Object.assign(Readable.from([Buffer.from(JSON.stringify({ ...m, t: token }))]), { method: 'POST', url: '/t', headers: {} }), { writeHead() {}, end() {} });
      assert.equal(got.length, before, 'async');
    }
    return new Promise(resolve => setTimeout(resolve, 20)).then(() => {
      assert.deepEqual(got.map(m => [m.event, m.data]), p.sent.map(m => [m.e, JSON.parse(JSON.stringify(m.d))]));
    });
  });
});
