import { assertHook } from './interfaces.js';

export const STAGES = ['prebid-ssp', 'prebid-dsp', 'on-dsp-response', 'postbid-dsp', 'postbid-ssp'];

// A hook decides (default) or observes. Each type has its own list per stage,
// the value is its index there, and decide hooks run before observe hooks.
//   DECIDE  — null or a throw blocks the request (runDecide)
//   OBSERVE — runs after every decide hook of the stage, also when one of them
//             blocked; null is ignored and a throw is only recorded (runObserve)
export const HOOK_TYPE = Object.freeze({
  DECIDE: 0,
  OBSERVE: 1,
});

const TYPES = Object.values(HOOK_TYPE);

export function createRegistry() {
  const index = new Map(STAGES.map(s => [s, TYPES.map(() => [])]));

  function register(stage, target, handler, label, { type = HOOK_TYPE.DECIDE } = {}) {
    if (!STAGES.includes(stage)) {
      throw new Error(`Unknown stage "${stage}". Valid: ${STAGES.join(', ')}`);
    }
    if (!TYPES.includes(type)) {
      throw new Error(`Unknown hook type "${type}". Valid: HOOK_TYPE.${Object.keys(HOOK_TYPE).join(', HOOK_TYPE.')}`);
    }
    assertHook(handler, label);

    const entries = index.get(stage)[type];
    entries.push({ handler, target, score: specificity(target), label });
    entries.sort((a, b) => a.score - b.score);
  }

  // Returns handlers matching ctx, ordered least-specific → most-specific.
  // Without a type: every hook of the stage in run order (decide, then observe).
  // With a type: only the hooks of that type.
  function resolve(stage, ctx, type) {
    return select(stage, ctx, type).map(e => e.handler);
  }

  function resolveLabeled(stage, ctx, type) {
    return select(stage, ctx, type).map(e => ({ handler: e.handler, label: e.label }));
  }

  return { register, resolve, resolveLabeled };

  function select(stage, ctx, type) {
    const lists = index.get(stage);
    if (!lists) return [];

    const entries = type === undefined ? lists.flat() : (lists[type] ?? []);
    return entries.filter(e => matchesTarget(e.target, ctx));
  }
}

function specificity(target) {
  if (!target) return 0;

  // Two-sided format: { dsp: {...}, ssp: {...} }
  if ('dsp' in target || 'ssp' in target) {
    let score = 0;
    for (const side of [target.dsp, target.ssp]) {
      if (!side) continue;
      if (side.knownBidder) score += 1;
      if (side.seatId) score += 1;
      if (side.endpointId) score += 1;
    }
    return score;
  }

  // Legacy format: { _side, knownBidder, seatId, endpointId }
  let score = 0;
  if (target.knownBidder) score += 1;
  if (target.seatId) score += 1;
  if (target.endpointId) score += 1;
  return score;
}

export function matchesTarget(target, ctx) {
  if (!target) return true;

  // Two-sided format: { dsp: {...}, ssp: {...} }
  if ('dsp' in target || 'ssp' in target) {
    if (target.dsp !== undefined && !matchesSeat(target.dsp, ctx.dsp)) return false;
    if (target.ssp !== undefined && !matchesSeat(target.ssp, ctx.ssp)) return false;
    return true;
  }

  // Legacy format: { _side, knownBidder, seatId, endpointId }
  const seat = target._side === 'ssp' ? ctx.ssp : ctx.dsp;
  return matchesSeat(target, seat);
}

function matchesSeat(criteria, seat) {
  if (!seat) return false;
  if (criteria.knownBidder && seat.knownBidder !== criteria.knownBidder) return false;
  if (criteria.seatId && seat.id !== criteria.seatId) return false;
  if (criteria.endpointId && seat.endpointId !== criteria.endpointId) return false;
  return true;
}
