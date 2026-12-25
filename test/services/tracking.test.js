import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createTrackingService } from '../../services/tracking/index.js';
import { detect } from '../../core/creative/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64');

function svc(overrides = {}) {
  return createTrackingService({
    enabled: true,
    route: '/t',
    endpointUrl: 'https://smash.example/t',
    cdnScriptUrl: 'https://cdn.example/track.js',
    activeKeyid: 1,
    keyring: { 1: KEY },
    ...overrides,
  });
}

function fakeRes() {
  return {
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
    end(body) { this.body = body; },
  };
}

test('pack/unpack round-trips the context', () => {
  const t = svc();
  const ctx = { req: 'r1', ts: 123, bid: { id: 'b1', price: 1.5, crid: 'cr-1' } };
  assert.deepEqual(t.unpack(t.pack(ctx)), ctx);
});

test('a bigger context still round-trips (gzip path)', () => {
  const t = svc();
  const ctx = { req: 'r1', blob: 'x'.repeat(2000) };
  assert.deepEqual(t.unpack(t.pack(ctx)), ctx);
});

test('a tampered token fails to unpack', () => {
  const t = svc();
  const token = t.pack({ a: 1 });
  const flip = token[12] === 'A' ? 'B' : 'A';
  const bad = token.slice(0, 12) + flip + token.slice(13);
  assert.throws(() => t.unpack(bad));
});

test('a token sealed under another key does not unpack here', () => {
  const other = svc({ keyring: { 1: Buffer.alloc(32, 9).toString('base64') } });
  const token = other.pack({ a: 1 });
  assert.throws(() => svc().unpack(token));
});

test('inject display appends a <script> carrying the token, endpoint and cdn', () => {
  const t = svc();
  const creative = detect('<div>ad</div>', 1);
  assert.equal(t.inject(creative, 'display', { req: 'r1' }), 'display');

  const out = creative.serialize();
  assert.ok(out.includes('<div>ad</div>'));
  assert.ok(out.includes('src="https://cdn.example/track.js"'));
  assert.ok(out.includes('data-smash-ep="https://smash.example/t"'));

  const m = out.match(/data-smash-ctx="([^"]+)"/);
  assert.ok(m, 'token attribute present');
  assert.deepEqual(t.unpack(m[1]), { req: 'r1' });
});

test('inject video splices an <Impression> before </InLine>', () => {
  const t = svc();
  const creative = detect('<VAST><Ad><InLine></InLine></Ad></VAST>', 2);
  assert.equal(t.inject(creative, 'video', { req: 'r1' }), 'video');

  const out = creative.serialize();
  assert.ok(out.includes('<Impression><![CDATA[https://smash.example/t?c='));
  assert.match(out, /<Impression>.*<\/InLine>/s);
});

test('inject video leaves a self-closing VAST untouched', () => {
  const t = svc();
  const creative = detect('<VAST version="4.0"/>', 2);
  t.inject(creative, 'video', { req: 'r1' });
  assert.equal(creative.serialize(), '<VAST version="4.0"/>');
});

test('inject native appends an eventtracker on a 1.2 response', () => {
  const t = svc();
  const creative = detect(JSON.stringify({
    native: { ver: '1.2', assets: [], link: { url: 'https://adv.example' } },
  }), 4);
  assert.equal(t.inject(creative, 'native', { req: 'r1' }), 'native');

  const out = JSON.parse(creative.serialize());
  assert.equal(out.native.eventtrackers.length, 1);
  const [tr] = out.native.eventtrackers;
  assert.equal(tr.event, 1);
  assert.equal(tr.method, 1);
  assert.ok(tr.url.startsWith('https://smash.example/t?c='));

  // 1.1 field must stay untouched — writing both would double-count.
  assert.equal(out.native.imptrackers, undefined);
  assert.deepEqual(t.unpack(new URL(tr.url).searchParams.get('c')), { req: 'r1' });
});

test('inject native falls back to imptrackers on a 1.1 response', () => {
  const t = svc();
  const creative = detect(JSON.stringify({
    native: { ver: '1.1', assets: [], imptrackers: ['https://dsp.example/imp'] },
  }), 4);
  assert.equal(t.inject(creative, 'native', { req: 'r1' }), 'native');

  const out = JSON.parse(creative.serialize());
  assert.equal(out.native.imptrackers.length, 2);
  assert.equal(out.native.imptrackers[0], 'https://dsp.example/imp');
  assert.ok(out.native.imptrackers[1].startsWith('https://smash.example/t?c='));
  assert.equal(out.native.eventtrackers, undefined);
});

test('inject native treats an existing eventtrackers array as 1.2 even without ver', () => {
  const t = svc();
  const creative = detect(JSON.stringify({ native: { assets: [], eventtrackers: [] } }), 4);
  t.inject(creative, 'native', { req: 'r1' });

  const out = JSON.parse(creative.serialize());
  assert.equal(out.native.eventtrackers.length, 1);
  assert.equal(out.native.imptrackers, undefined);
});

test('inject native handles the bare (unwrapped) response shape', () => {
  const t = svc();
  const creative = detect(JSON.stringify({ ver: '1.2', assets: [] }), 4);
  t.inject(creative, 'native', { req: 'r1' });

  const out = JSON.parse(creative.serialize());
  assert.equal(out.native, undefined, 'no wrapper is invented');
  assert.equal(out.eventtrackers.length, 1);
});

test('inject native leaves a non-JSON adm untouched', () => {
  const t = svc();
  const creative = detect('{"native": broken', 4);
  t.inject(creative, 'native', { req: 'r1' });
  assert.equal(creative.serialize(), '{"native": broken');
});

test('inject returns null for an unsupported type', () => {
  const t = svc();
  const creative = detect('<div>ad</div>', 1);
  assert.equal(t.inject(creative, 'audio', { req: 'r1' }), null);
  assert.equal(creative._dirty, false);
});

test('GET callback decodes ?c, fans out to consumers, returns the pixel', async () => {
  const t = svc();
  const seen = [];
  t.addConsumer(c => seen.push(c));

  const token = t.pack({ req: 'r1', n: 2 });
  const res = fakeRes();
  await t.handleCallback({ url: `/t?c=${token}` }, res);

  assert.deepEqual(seen, [{ req: 'r1', n: 2 }]);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'image/gif');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.ok(Buffer.isBuffer(res.body));
});

test('POST callback reads the token from the body', async () => {
  const t = svc();
  const seen = [];
  t.addConsumer(c => seen.push(c));

  const token = t.pack({ req: 'r9' });
  const req = Readable.from([Buffer.from(token)]);
  req.method = 'POST';
  req.url = '/t';
  const res = fakeRes();
  await t.handleCallback(req, res);

  assert.deepEqual(seen, [{ req: 'r9' }]);
  assert.equal(res.statusCode, 200);
});

test('callback with a bad token still returns the pixel and skips consumers', async () => {
  const t = svc();
  const seen = [];
  t.addConsumer(c => seen.push(c));

  const res = fakeRes();
  await t.handleCallback({ url: '/t?c=not-a-real-token' }, res);

  assert.equal(seen.length, 0);
  assert.equal(res.statusCode, 200);
});

test('routes() declares GET+POST when enabled, nothing when not', () => {
  assert.deepEqual(
    svc().routes().map(r => [r.method, r.path]),
    [['GET', '/t'], ['POST', '/t']],
  );
  assert.equal(svc({ enabled: false }).enabled, false);
  assert.deepEqual(svc({ enabled: false }).routes(), []);
  assert.deepEqual(svc({ endpointUrl: '' }).routes(), []);
  assert.deepEqual(svc({ keyring: { 1: '' } }).routes(), []);
});

function post(t, body) {
  const req = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
  req.method = 'POST';
  req.url = '/t';
  req.headers = { 'user-agent': 'UA/1' };
  const res = fakeRes();
  return t.handleCallback(req, res).then(() => res);
}

function withTap() {
  const t = svc();
  t.defineEvent('tap', { how: 'string', ms: 'number', ok: 'boolean', at: { x: 'number', y: 'number' } });
  const got = [];
  const impressions = [];
  t.on('tap', m => got.push(m));
  t.addConsumer(c => impressions.push(c));
  return { t, got, impressions, token: t.pack({ req: 'r1' }) };
}

test('a named event reaches its handlers with the context, and no consumer', async () => {
  const { t, got, impressions, token } = withTap();
  const all = [];
  t.on('*', m => all.push(m.event));

  const res = await post(t, { v: 1, t: token, e: 'tap', s: 3, d: { how: 'link', ms: 120, ok: true, at: { x: 1, y: 2 } } });

  assert.equal(res.statusCode, 200);
  assert.equal(got.length, 1);
  assert.deepEqual({ ...got[0], meta: { ...got[0].meta, at: 0 } }, {
    event: 'tap', seq: 3, data: { how: 'link', ms: 120, ok: true, at: { x: 1, y: 2 } }, context: { req: 'r1' }, meta: { at: 0, ua: 'UA/1' },
  });
  assert.deepEqual(all, ['tap']);
  assert.equal(impressions.length, 0);
});

test('only declared fields of the declared type get through', async () => {
  const { t, got, token } = withTap();
  await post(t, { t: token, e: 'tap', s: 'x', d: { how: 7, ms: '120', ok: 'yes', extra: 1, at: { x: 5, y: null, z: 9 }, __proto__: { p: 1 } } });
  await post(t, { t: token, e: 'tap', d: { how: 'a'.repeat(999), ms: Infinity, at: [1] } });
  await post(t, { t: token, e: 'tap', d: 'nope' });

  assert.deepEqual(got.map(m => [m.seq, m.data]), [
    [1, { at: { x: 5 } }],
    [1, { how: 'a'.repeat(256) }],
    [1, {}],
  ]);
});

test('an impression token still goes to consumers and to no event handler', async () => {
  const { t, got, impressions, token } = withTap();
  await post(t, token);
  assert.deepEqual(impressions, [{ req: 'r1' }]);
  assert.equal(got.length, 0);
});

test('an event that is not defined, has no token or a bad one, or is broken JSON is dropped', async () => {
  const { t, got, impressions, token } = withTap();
  const all = [];
  t.on('*', m => all.push(m));

  for (const body of [
    { t: token, e: 'other', d: {} },
    { e: 'tap', d: {} },
    { t: 'not-a-token', e: 'tap', d: {} },
    '{"t":',
    '{}',
  ]) assert.equal((await post(t, body)).statusCode, 200);

  assert.equal(got.length + all.length + impressions.length, 0);
});

test('a body over the limit is dropped, the pixel still comes back', async () => {
  const t = svc({ maxBodyBytes: 200 });
  t.defineEvent('tap', { how: 'string' });
  const got = [];
  t.on('tap', m => got.push(m));
  const token = t.pack({ req: 'r1' });

  await post(t, { t: token, e: 'tap', d: { how: 'x' } });
  const res = await post(t, { t: token, e: 'tap', d: { how: 'x'.repeat(300) } });

  assert.equal(got.length, 1);
  assert.equal(res.statusCode, 200);
});

test('a handler that throws does not stop the others', async () => {
  const { t, got, token } = withTap();
  const t2 = [];
  t.on('tap', () => { throw new Error('boom'); });
  t.on('tap', m => t2.push(m));
  await post(t, { t: token, e: 'tap', d: {} });
  assert.equal(got.length, 1);
  assert.equal(t2.length, 1);
});

test('defineEvent refuses a bad name, a second definition and unknown types', () => {
  const t = svc();
  t.defineEvent('tap', { how: 'string' });
  assert.throws(() => t.defineEvent('tap', {}), /already defined/);
  assert.throws(() => t.defineEvent('Tap', {}), /name must match/);
  assert.throws(() => t.defineEvent(undefined, {}), /name must match/);
  assert.throws(() => t.defineEvent('a', null), /fields must be an object/);
  assert.throws(() => t.defineEvent('b', { x: 'date' }), /b"\.x: type must be/);
  assert.throws(() => t.defineEvent('c', { x: { y: { z: { q: 'string' } } } }), /type must be/);
  assert.throws(() => t.on('tap', 'fn'), /handler must be a function/);
  assert.deepEqual(t.events(), [{ name: 'tap', fields: { how: 'string' } }]);
});

test('inject display: opts pick the script and the deferred shape, no opts keep the old markup', () => {
  const t = svc();
  const plain = detect('<div>ad</div>', 1);
  t.inject(plain, 'display', { req: 'r1' });
  assert.match(plain.serialize(), /^<div>ad<\/div><script src="https:\/\/cdn\.example\/track\.js" data-smash-ep="https:\/\/smash\.example\/t" data-smash-ctx="[^"]+" async><\/script>$/);

  const other = detect('<div>ad</div>', 1);
  t.inject(other, 'display', { req: 'r1' }, { scriptUrl: 'https://cdn.example/other.js' });
  assert.ok(other.serialize().includes('<script src="https://cdn.example/other.js"'));

  const late = detect('<div>ad</div>', 1);
  t.inject(late, 'display', { req: 'r1' }, { scriptUrl: 'https://cdn.example/e.js?a=1&b="2"', deferred: true });
  const adm = late.serialize();
  assert.ok(adm.startsWith('<div>ad</div><script data-src="https://cdn.example/e.js?a=1&amp;b=&quot;2&quot;" data-ep="https://smash.example/t" data-ctx="'));
  assert.ok(!/<script[^>]* src=/.test(adm), 'nothing that holds the load event');
  assert.deepEqual(t.unpack(adm.match(/data-ctx="([^"]+)"/)[1]), { req: 'r1' });
});

test('the deferred loader fetches the script after load and hands over early taps', async () => {
  const { default: vm } = await import('node:vm');
  const t = svc();
  const c = detect('<i></i>', 1);
  t.inject(c, 'display', { req: 'r1' }, { scriptUrl: 'https://cdn.example/e.js', deferred: true });
  const code = c.serialize().match(/<script[^>]*>([\s\S]*)<\/script>/i)[1];

  const run = readyState => {
    const on = {};
    const added = [];
    const timers = [];
    const attrs = { 'data-src': 'https://cdn.example/e.js', 'data-ep': 'EP', 'data-ctx': 'TOK' };
    const el = () => ({ attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
    const document = { readyState, currentScript: { getAttribute: k => attrs[k] }, createElement: el, body: { appendChild: s => added.push(s) } };
    const window = { addEventListener: (n, f) => { (on[n] ??= []).push(f); } };
    vm.runInNewContext(code, { window, document, setTimeout: f => timers.push(f), Date });
    return { on, added, flush: () => timers.splice(0).forEach(f => f()) };
  };

  const early = run('loading');
  early.on.pointerdown[0]({ type: 'pointerdown' });
  assert.equal(early.added.length, 0);
  early.on.load[0]();
  early.flush();
  assert.equal(early.added.length, 1);
  assert.equal(early.added[0].src, 'https://cdn.example/e.js');
  assert.deepEqual(early.added[0].attrs, { 'data-smash-ep': 'EP', 'data-smash-ctx': 'TOK' });
  assert.equal(early.added[0].smashQ.length, 1);
  assert.equal(typeof early.added[0].smashT, 'number');

  const done = run('complete');
  done.flush();
  assert.equal(done.added.length, 1);
});
