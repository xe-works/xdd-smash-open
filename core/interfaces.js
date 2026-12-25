/**
 * INTERFACES
 *
 * Contracts between core components.
 * Runtime validators are used by features/adapter/validate.js to catch mistakes early.
 */

//
// A pipeline hook function. Implemented by every adapter and tool.
// Returns ctx to continue the chain, null to block (no bid).
//
// signature: (ctx: BidContext) => BidContext | null | Promise<BidContext | null>

export function assertHook(fn, label) {
  if (typeof fn !== 'function') {
    throw new InterfaceError(`${label}: must export a default function (Hook)`);
  }
}

//
// Handles one wire protocol on both sides.
//
// parseRequest  (body: object, signal: Signal) → BidContext
// buildRequest  (ctx: BidContext)              → DspRequest
// parseResponse (result: ClientResult)         → { status, code, bids: BidResponse[] | null }
// buildResponse (ctx: BidContext)              → object | null

export function assertCodec(codec, label) {
  for (const method of ['parseRequest', 'buildRequest', 'parseResponse', 'buildResponse']) {
    if (typeof codec[method] !== 'function') {
      throw new InterfaceError(`${label}: codec missing method "${method}"`);
    }
  }
}

//
// Returned by codec.buildRequest(). Passed directly to client.request().
//
// { url: string, body: object, headers: object }

export function assertDspRequest(req, label) {
  if (typeof req.url !== 'string' || !req.url) {
    throw new InterfaceError(`${label}: DspRequest.url must be a non-empty string`);
  }
  if (!req.body || typeof req.body !== 'object') {
    throw new InterfaceError(`${label}: DspRequest.body must be an object`);
  }
}

//
// Resolves the hook chain for a given stage + context.
// Returned hooks are ordered least-specific → most-specific.
//
// resolve(stage: string, ctx: BidContext) → Hook[]

export function assertRegistry(registry, label) {
  if (typeof registry?.resolve !== 'function') {
    throw new InterfaceError(`${label}: registry must implement resolve(stage, ctx)`);
  }
}

//
// Wraps DSP ad markup. Adapters call inject() to modify the creative.
// serialize() is called by buildResponse only when _dirty = true.
//
// inject(fn: (adm: string) => string): void
// serialize(): string | null
// _dirty: boolean

export function assertCreative(creative, label) {
  for (const method of ['inject', 'serialize']) {
    if (typeof creative[method] !== 'function') {
      throw new InterfaceError(`${label}: creative missing method "${method}"`);
    }
  }
}

//
// What a service promises to the features that use it. Declared by the service
// when it registers, asked for by a feature through services.require().
//
// { version: number, methods: string[] }
//
// version grows by one whenever a method is added; a method is never removed
// or changed under the same name, so "version >= n" is all a feature has to ask.

export function assertServiceContract(name, instance, contract) {
  const label = `service "${name}"`;
  if (!Number.isInteger(contract?.version) || contract.version < 1) {
    throw new InterfaceError(`${label}: contract.version must be a positive integer`);
  }
  if (!Array.isArray(contract.methods)) {
    throw new InterfaceError(`${label}: contract.methods must be an array`);
  }
  for (const method of contract.methods) {
    if (typeof instance?.[method] !== 'function') {
      throw new InterfaceError(`${label}: contract declares "${method}", the service has no such method`);
    }
  }
}

//
// Returned by client.request(): what happened over HTTP, nothing about the protocol.
// codec.parseResponse() turns it into the outcome of the DSP call.
// A hook can supply one instead of the DSP call: ctx._storedResponse.
//
// { code: number, headers: object, response: string | null }   a response came, any HTTP status, the body as received
// { failure: 'timeout' }                                       no response in time
// { failure: 'error', message: string }                        no response: the connection failed

export const CLIENT_FAILURE = {
  TIMEOUT: 'timeout',
  ERROR: 'error',
};

//
// The outcome of the DSP call: ctx.meta.dsp.status, returned to the caller in ext.smash.dsp.
// A client failure is the outcome as is.
//
export const DSP_STATUS = {
  OK: 'ok',
  NO_BID: 'no-bid',
  DSP_ERROR: 'dsp-error',
  TIMEOUT: 'timeout',
  ERROR: 'error',
};


export class InterfaceError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'InterfaceError';
  }
}
