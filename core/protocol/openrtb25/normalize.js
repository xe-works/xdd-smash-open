import { performance } from 'node:perf_hooks';
import { BidResponse } from '../../BidResponse.js';
import { setPath } from '../../utils.js';
import { DSP_STATUS } from '../../interfaces.js';

// What the client got from the DSP → the outcome of the call and the bids.
// OpenRTB: a 204 or a 200 without bids is a no-bid.
export function parseResponse({failure, code, response}) {
  if (failure) {
    return { status: failure, code: null, bids: null };
  }
  if (code === 204) {
    return { status: DSP_STATUS.NO_BID, code, bids: null };
  }
  if (code !== 200) {
    return { status: DSP_STATUS.DSP_ERROR, code, bids: null };
  }

  const body = parseJson(response);
  if (!body) {
    return { status: DSP_STATUS.DSP_ERROR, code, bids: null };
  }

  const bids = parseBids(body);
  if (!bids) {
    return { status: DSP_STATUS.NO_BID, code, bids: null };
  }

  return { status: DSP_STATUS.OK, code, bids };
}

function parseJson(raw) {
  try {
    const body = JSON.parse(raw);
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

// DSP OpenRTB 2.5 response → BidResponse[]
function parseBids(body) {
  const seatbid = body.seatbid;
  if (!Array.isArray(seatbid) || seatbid.length === 0) return null;

  const bids = [];

  for (let si = 0; si < seatbid.length; si++) {
    const seat = seatbid[si];
    if (!Array.isArray(seat.bid)) continue;

    for (let bi = 0; bi < seat.bid.length; bi++) {
      const bid = seat.bid[bi];
      if (!bid || bid.price === undefined) continue;
      bids.push(new BidResponse(bid, seat.seat ?? null, si, bi));
    }
  }

  return bids.length > 0 ? bids : null;
}

function buildSmashMeta(ctx) {
  return {
    requestId: ctx.meta.requestId,
    elapsed: ctx.meta.startTime != null ? performance.now() - ctx.meta.startTime : undefined,
    tmax: ctx.meta.tmax,
    blockedBy: ctx.meta.blockedBy ?? undefined,
    blockReason: ctx.meta.blockReason ?? undefined,
    dsp: ctx.meta.dsp?.status != null ? ctx.meta.dsp : undefined,
    pipeline: ctx.meta.pipeline?.length ? ctx.meta.pipeline : undefined,
    warnings: ctx.meta.warnings?.length ? ctx.meta.warnings : undefined,
    errors: ctx.meta.errors?.length ? ctx.meta.errors : undefined,
    ext: ctx._reportExt ?? undefined,
  };
}

// No-bid response — always returned instead of 204.
// XE determines no-bid by seatbid: [].
export function buildNoResponse(ctx) {
  return {
    seatbid: [],
    ext: { smash: buildSmashMeta(ctx) },
  };
}

// BidContext → OpenRTB 2.5 response body (proxy: the DSP body as received + patches).
export function buildResponse(ctx) {
  if (!ctx.responses.length) return null;

  const body = parseJson(ctx.io.dspResponse?.raw);
  if (!body) return null;

  const included = new Set(ctx.responses.map(r => `${r._seatIndex}:${r._bidIndex}`));

  for (const res of ctx.responses) {
    const bid = body.seatbid?.[res._seatIndex]?.bid?.[res._bidIndex];
    if (!bid) continue;

    for (const { path, value } of res._patches) {
      setPath(bid, path, value);
    }

    if (res.creative?._dirty) {
      bid.adm = res.creative.serialize();
    }
  }

  for (let si = 0; si < (body.seatbid ?? []).length; si++) {
    const seat = body.seatbid[si];
    if (!Array.isArray(seat.bid)) continue;
    seat.bid = seat.bid.filter((_, bi) => included.has(`${si}:${bi}`));
  }

  body.seatbid = (body.seatbid ?? []).filter(s => s.bid?.length > 0);

  if (!body.seatbid.length) return null;

  body.ext = body.ext ?? {};
  body.ext.smash = buildSmashMeta(ctx);

  return body;
}
