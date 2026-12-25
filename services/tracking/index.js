import { seal, open, parseKeyring } from './crypto.js';
import { serialize, deserialize } from './codec.js';
import { injectDisplay, injectDeferred } from './inject/display.js';
import { createEvents } from './events.js';
import { injectVideo } from './inject/video.js';
import { injectNative } from './inject/native.js';

// 1x1 transparent GIF, returned by the callback regardless of outcome.
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const MAX_BODY_BYTES = 16384;

// Resolves null for a body over the limit: it is read to the end and dropped,
// so the sender still gets its answer.
function readText(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => resolve(size <= limit ? Buffer.concat(chunks).toString() : null));
    req.on('error', reject);
  });
}

export function createTrackingService(cfg) {
  const keyring = parseKeyring(cfg.keyring);
  const activeKeyid = cfg.activeKeyid ?? 1;
  const activeKey = keyring[activeKeyid] ?? null;
  const enabled = !!cfg.enabled && !!cfg.endpointUrl && !!activeKey;

  const consumers = [];
  const events = createEvents();
  const maxBody = cfg.maxBodyBytes ?? MAX_BODY_BYTES;

  const pack = context => seal(serialize(context), activeKeyid, activeKey);
  const unpack = token => deserialize(open(token, keyring));

  // type ('display' | 'video' | 'native') is decided by the caller; token is
  // packed here so the queued transform stays a pure string (or, for native, a
  // pure object) op at serialize time.
  //
  // opts (display only): scriptUrl loads another client than cdnScriptUrl;
  // deferred fetches it after the ad's load event instead of with the markup.
  function inject(creative, type, context, opts = {}) {
    const token = pack(context);
    if (type === 'display') {
      const scriptUrl = opts.scriptUrl ?? cfg.cdnScriptUrl;
      creative.inject(adm => (opts.deferred
        ? injectDeferred(adm, { token, endpointUrl: cfg.endpointUrl, scriptUrl })
        : injectDisplay(adm, { token, endpointUrl: cfg.endpointUrl, cdnScriptUrl: scriptUrl })));
      return 'display';
    }
    if (type === 'video') {
      const url = `${cfg.endpointUrl}?c=${token}`;
      creative.inject(adm => injectVideo(adm, { url }));
      return 'video';
    }
    if (type === 'native') {
      const url = `${cfg.endpointUrl}?c=${token}`;
      creative.mutate(root => injectNative(root, { url }));
      return 'native';
    }
    return null;
  }

  const addConsumer = fn => consumers.push(fn);

  // POST carries the token in the body (no URL limit, used by the display
  // beacon); GET reads ?c (the VAST pixel and Image fallback). Only this server
  // holds the key. Any failure still returns the pixel and skips the fan-out.
  //
  // A POST body that is a JSON envelope is a named event and goes to the
  // handlers of that event. Anything else is the impression and goes to the
  // consumers. The two never mix: a consumer counts impressions and must not
  // see a click.
  async function handleCallback(req, res) {
    try {
      const text = req.method === 'POST'
        ? await readText(req, maxBody)
        : new URL(req.url, 'http://localhost').searchParams.get('c');
      const envelope = req.method === 'POST' ? events.parse(text) : null;
      if (envelope) {
        if (events.has(envelope.e) && typeof envelope.t === 'string') {
          events.emit(envelope, unpack(envelope.t), { at: Date.now(), ua: req.headers?.['user-agent'] ?? null });
        }
      } else if (text) {
        const context = unpack(text);
        for (const consumer of consumers) {
          try { consumer(context); } catch {}
        }
      }
    } catch {}
    res.writeHead(200, {
      'Content-Type': 'image/gif',
      'Content-Length': PIXEL.length,
      'Cache-Control': 'no-store',
    });
    res.end(PIXEL);
  }

  const routes = () => {
    if (!enabled) return [];
    const path = cfg.route ?? '/t';
    return [
      { method: 'GET', path, handler: handleCallback },
      { method: 'POST', path, handler: handleCallback },
    ];
  };

  return {
    name: 'tracking',
    enabled,
    endpointUrl: cfg.endpointUrl,
    cdnScriptUrl: cfg.cdnScriptUrl,
    pack, unpack, inject, addConsumer, handleCallback, routes,
    defineEvent: events.defineEvent, on: events.on, events: events.events,
  };
}

// 2: defineEvent, on, events; inject takes opts.
export const CONTRACT = { version: 2, methods: ['pack', 'unpack', 'inject', 'addConsumer', 'routes', 'defineEvent', 'on', 'events'] };

export function register(services, cfg) {
  return services.register('tracking', createTrackingService(cfg.tracking ?? {}), CONTRACT);
}
