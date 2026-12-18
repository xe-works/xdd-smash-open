import http from 'node:http';
import https from 'node:https';
import { CLIENT_FAILURE } from './interfaces.js';

export function createClient() {
  const agentOpts = {
    keepAlive: true,
    keepAliveMsecs: 10_000,
    maxSockets: Infinity,
    maxFreeSockets: 256,
  };

  const httpAgent = new http.Agent(agentOpts);
  const httpsAgent = new https.Agent(agentOpts);

  async function request({ url, body, headers, serialize }, timeoutMs) {
    const parsed = new URL(url);
    const transport = parsed.protocol === 'https:' ? https : http;
    const agent = parsed.protocol === 'https:' ? httpsAgent : httpAgent;
    const payload = serialize ? serialize() : JSON.stringify(body);

    return new Promise((resolve) => {
      let done = false;
      const chunks = [];

      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          chunks.length = 0;
          resolve({ failure: CLIENT_FAILURE.TIMEOUT });
        }
      }, timeoutMs);

      const req = transport.request(url, {
        method: 'POST',
        agent,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'Connection': 'keep-alive',
          ...headers,
        },
      }, (res) => {
        if (done) {
          res.resume();
          return;
        }

        res.on('data', (chunk) => {
          if (!done) chunks.push(chunk);
        });
        res.on('end', () => {
          if (done) return;
          clearTimeout(timer);
          done = true;
          resolve({ code: res.statusCode, headers: res.headers, response: Buffer.concat(chunks).toString() || null });
        });
      });

      req.on('error', (err) => {
        if (!done) {
          clearTimeout(timer);
          done = true;
          resolve({ failure: CLIENT_FAILURE.ERROR, message: err.message });
        }
      });

      req.write(payload);
      req.end();
    });
  }

  return { request };
}
