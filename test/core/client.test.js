import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createClient } from '../../core/client.js';

// A real DSP on a local port: the client is tested on what goes over the wire.
const BID = '{"id":"r1","seatbid":[{"bid":[{"id":"b1","impid":"i1","price":1.5}]}]}';
let received = null;

const dsp = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    received = body;
    const reply = {
      '/bid': () => { res.writeHead(200, { 'x-dsp': 'yes' }); res.end(BID); },
      '/bad-json': () => { res.writeHead(200); res.end('not json'); },
      '/no-bid': () => { res.writeHead(204, { 'x-dsp': 'yes' }); res.end(); },
      '/error': () => { res.writeHead(500, { 'x-dsp': 'yes' }); res.end('boom'); },
      '/slow': () => setTimeout(() => { res.writeHead(200); res.end(BID); }, 300),
    }[req.url];
    reply();
  });
});
await new Promise(resolve => dsp.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${dsp.address().port}`;

after(() => {
  dsp.closeAllConnections();
  dsp.close();
});

const client = createClient();
const send = (path, request = {}, timeoutMs = 1000) => client.request({ url: base + path, body: { id: 'r1' }, headers: {}, ...request }, timeoutMs);

describe('client.request', () => {
  test('writes the string a built request serializes, calling serialize once', async () => {
    let calls = 0;
    const raw = '{"id":"r1","as":"built"}';
    await send('/bid', { serialize: () => { calls++; return raw; } });
    assert.equal(received, raw);
    assert.equal(calls, 1);
  });

  test('serializes a plain request body itself', async () => {
    await send('/bid', { body: { id: 'plain' } });
    assert.equal(received, '{"id":"plain"}');
  });

  test('200: the parsed body, the body text as received and the headers', async () => {
    const result = await send('/bid');
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.body, JSON.parse(BID));
    assert.equal(result.raw, BID);
    assert.equal(result.headers['x-dsp'], 'yes');
  });

  test('200 with a body that is not JSON: dsp-error, the text is kept', async () => {
    const result = await send('/bad-json');
    assert.equal(result.status, 'dsp-error');
    assert.equal(result.code, 200);
    assert.equal(result.raw, 'not json');
  });

  test('204: no-bid with headers, no body read', async () => {
    const result = await send('/no-bid');
    assert.equal(result.status, 'no-bid');
    assert.equal(result.headers['x-dsp'], 'yes');
    assert.equal(result.raw, undefined);
  });

  test('non-200: dsp-error with the code and headers, the body is not read', async () => {
    const result = await send('/error');
    assert.equal(result.status, 'dsp-error');
    assert.equal(result.code, 500);
    assert.equal(result.headers['x-dsp'], 'yes');
    assert.equal(result.raw, undefined);
  });

  test('timeout: no response, so no headers or body', async () => {
    const result = await send('/slow', {}, 50);
    assert.deepEqual(result, { status: 'timeout' });
  });

  test('network error: no response, so no headers or body', async () => {
    const closed = http.createServer();
    await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${closed.address().port}/bid`;
    await new Promise(resolve => closed.close(resolve));

    const result = await client.request({ url, body: {}, headers: {} }, 1000);
    assert.equal(result.status, 'error');
    assert.equal(result.headers, undefined);
    assert.equal(result.raw, undefined);
  });
});
