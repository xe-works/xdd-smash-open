import { detectCodec } from './protocol/detect.js';
import { readSignal } from './signal.js';
import { createClient } from './client.js';
import { recordObserverError, recordRequest } from './metrics.js';
import { HOOK_TYPE } from './registry.js';
import { errorMessage } from './utils.js';
import { performance } from 'node:perf_hooks';

const _defaultClient = createClient();

let _overheadMs = 5;

export function configurePipeline({ overheadMs } = {}) {
  if (overheadMs != null) _overheadMs = overheadMs;
}

export async function pipeline(req, body, registry, client = _defaultClient) {
  const codec = detectCodec(req.headers['x-smash-protocol']);
  const signal = readSignal(body);
  const ctx = codec.parseRequest(body, signal);

  const start = performance.now();
  let result;

  try {
    result = await _run(ctx, codec, registry, client);
    return result;
  } catch (err) {
    ctx.meta.errors.push({ stage: 'pipeline', error: errorMessage(err) });
    throw err;
  } finally {
    recordRequest(ctx, performance.now() - start, result?.seatbid?.length > 0);
  }
}

async function _run(ctx, codec, registry, client) {
  if (await runChain('prebid-ssp', ctx, registry) === null) return codec.buildNoResponse(ctx);
  if (await runChain('prebid-dsp', ctx, registry) === null) return codec.buildNoResponse(ctx);

  if (ctx.timeLeft(80) <= 0) {
    ctx.meta.blockedBy = 'tmax';
    return codec.buildNoResponse(ctx);
  }

  if (ctx._storedResponse) {
    const stored = ctx._storedResponse;
    ctx.io.dspResponse = stored.failure ? null : { headers: stored.headers, raw: stored.response };
    if (!ctx.responses.length) {
      ctx.responses = codec.parseResponse(stored).bids ?? [];
    }
  } else {
    const dspReq = codec.buildRequest(ctx);
    const dspStart = performance.now();
    const result = await client.request(dspReq, Math.max(0, ctx.meta.tmax - _overheadMs));

    const latency = performance.now() - dspStart;
    const { status, code, bids } = codec.parseResponse(result);

    ctx.meta.dsp = { latency, status, code };
    ctx.io.dspRequest = dspReq;
    ctx.io.dspResponse = result.failure ? null : { headers: result.headers, raw: result.response };

    ctx.responses = bids ?? [];
  }

  // No bids to decide on, but the observers still see the result of the call.
  if (!ctx.responses.length) {
    await runChain('postbid-dsp', ctx, registry, { observeOnly: true });
    return codec.buildNoResponse(ctx);
  }

  if (await runChain('postbid-dsp', ctx, registry) === null) return codec.buildNoResponse(ctx);
  if (await runChain('postbid-ssp', ctx, registry) === null) return codec.buildNoResponse(ctx);

  return codec.buildResponse(ctx) ?? codec.buildNoResponse(ctx);
}

// Runs the hooks of a stage: decide, then observe. With observeOnly, the decide hooks are skipped.
async function runChain(stage, ctx, registry, { observeOnly = false } = {}) {
  const trace = { stage, handlers: [] };
  ctx.meta.pipeline.push(trace);

  let result = ctx;
  if (!observeOnly) {
    result = await runDecide(stage, ctx, registry.resolveLabeled(stage, ctx, HOOK_TYPE.DECIDE), trace);
  }

  runObserve(stage, ctx, registry.resolveLabeled(stage, ctx, HOOK_TYPE.OBSERVE), trace);
  return result;
}

async function runDecide(stage, ctx, hooks, trace) {
  for (const { handler, label } of hooks) {
    let result;
    try {
      result = await handler(ctx);
    } catch (err) {
      trace.handlers.push(label);
      ctx.meta.errors.push({ stage, handler: label, error: errorMessage(err) });
      ctx.meta.blockedBy = stage;
      ctx.meta.blockLabel ??= label;
      return null;
    }

    trace.handlers.push(label);

    if (result === null) {
      ctx.meta.blockedBy = stage;
      ctx.meta.blockLabel ??= label;
      return null;
    }
  }

  return ctx;
}

function runObserve(stage, ctx, hooks, trace) {
  for (const { handler, label } of hooks) {
    trace.handlers.push(label);
    try {
      const pending = handler(ctx);
      if (typeof pending?.then === 'function') {
        pending.catch(() => recordObserverError(ctx, stage, label));
      }
    } catch (err) {
      ctx.meta.errors.push({ stage, handler: label, error: errorMessage(err) });
    }
  }
}
