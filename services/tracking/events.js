// Named events on top of the impression callback.
//
// A feature that owns an event declares it with its fields; the service knows
// the envelope and nothing about what an event means. Everything in `d` comes
// from a browser, so only declared fields of the declared type get through.
//
// envelope (POST body):  { v: 1, t: <token>, e: <event>, s: <seq>, d: { ... } }
// field types:           'string' | 'number' | 'boolean', or a nested object of the same

const NAME = /^[a-z_]{1,24}$/;
const TYPES = ['string', 'number', 'boolean'];
const MAX_STRING = 256;

function assertFields(fields, label, depth = 0) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error(`${label}: fields must be an object`);
  for (const [key, type] of Object.entries(fields)) {
    if (TYPES.includes(type)) continue;
    if (type && typeof type === 'object' && depth < 2) assertFields(type, `${label}.${key}`, depth + 1);
    else throw new Error(`${label}.${key}: type must be one of ${TYPES.join(', ')} or a nested object`);
  }
}

function clean(data, fields) {
  const out = {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  for (const [key, type] of Object.entries(fields)) {
    const v = data[key];
    if (typeof type === 'object') {
      if (v && typeof v === 'object' && !Array.isArray(v)) out[key] = clean(v, type);
    } else if (type === 'number') {
      if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    } else if (type === 'string') {
      if (typeof v === 'string') out[key] = v.slice(0, MAX_STRING);
    } else if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

export function createEvents() {
  const defined = new Map();
  const handlers = new Map();

  function defineEvent(name, fields) {
    if (!NAME.test(name ?? '')) throw new Error(`tracking event "${name}": name must match ${NAME}`);
    if (defined.has(name)) throw new Error(`tracking event "${name}" already defined`);
    assertFields(fields, `tracking event "${name}"`);
    defined.set(name, fields);
  }

  // event is a defined name, or '*' for all of them.
  function on(event, handler) {
    if (typeof handler !== 'function') throw new Error(`tracking.on("${event}"): handler must be a function`);
    if (!handlers.has(event)) handlers.set(event, []);
    handlers.get(event).push(handler);
  }

  // Returns the envelope of a body that is one, null otherwise.
  function parse(text) {
    if (!text || text[0] !== '{') return null;
    try {
      const body = JSON.parse(text);
      return body && typeof body === 'object' ? body : {};
    } catch {
      return {};
    }
  }

  function emit(envelope, context, meta) {
    const fields = defined.get(envelope.e);
    if (!fields) return false;
    const message = {
      event: envelope.e,
      seq: Number.isInteger(envelope.s) && envelope.s > 0 && envelope.s < 1000 ? envelope.s : 1,
      data: clean(envelope.d, fields),
      context,
      meta,
    };
    for (const handler of [...(handlers.get(envelope.e) ?? []), ...(handlers.get('*') ?? [])]) {
      try { handler(message); } catch {}
    }
    return true;
  }

  const events = () => [...defined].map(([name, fields]) => ({ name, fields }));

  return { defineEvent, on, parse, emit, events, has: name => defined.has(name) };
}
