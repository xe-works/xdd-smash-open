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
    ctx._rawDspResponse = ctx._storedResponse;
    if (!ctx.responses.length) {
      const bids = codec.parseResponse(ctx._storedResponse);
      if (!bids) return codec.buildNoResponse(ctx);
      ctx.responses = bids;
    }
  } else {
    const dspReq = codec.buildRequest(ctx);
    const dspStart = performance.now();
    const result = await client.request(dspReq, Math.max(0, ctx.meta.tmax - _overheadMs));

    ctx.meta.dsp = {
      latency: performance.now() - dspStart,
      status: result.status,
      code: result.code ?? null,
    };
    ctx.io.dspRequest = dspReq;
    ctx.io.dspResponse = result.headers ? { headers: result.headers, raw: result.raw ?? null } : null;

    if (await runChain('on-dsp-response', ctx, registry) === null) return codec.buildNoResponse(ctx);
    if (result.status !== 'ok') return codec.buildNoResponse(ctx);

    ctx._rawDspResponse = result.body;

    const bids = codec.parseResponse(result.body);
    if (!bids) return codec.buildNoResponse(ctx);
    ctx.responses = bids;
  }

  if (await runChain('postbid-dsp', ctx, registry) === null) return codec.buildNoResponse(ctx);
  if (await runChain('postbid-ssp', ctx, registry) === null) return codec.buildNoResponse(ctx);

  return codec.buildResponse(ctx) ?? codec.buildNoResponse(ctx);
}

async function runChain(stage, ctx, registry) {
  const trace = { stage, handlers: [] };
  ctx.meta.pipeline.push(trace);

  const result = await runDecide(stage, ctx, registry.resolveLabeled(stage, ctx, HOOK_TYPE.DECIDE), trace);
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
