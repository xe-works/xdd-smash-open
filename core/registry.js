import { assertHook } from './interfaces.js';

export const STAGES = ['prebid-ssp', 'prebid-dsp', 'on-dsp-response', 'postbid-dsp', 'postbid-ssp'];

// A hook decides (default) or observes. Each type has its own list per stage,
// and types run in the order they are declared here: decide, then observe.
//   DECIDE  — null or a throw blocks the request (runDecide)
//   OBSERVE — runs after every decide hook of the stage, also when one of them
//             blocked; null is ignored and a throw is only recorded (runObserve)
export const HOOK_TYPE = Object.freeze({
  DECIDE: 'decide',
  OBSERVE: 'observe',
});

const TYPES = Object.values(HOOK_TYPE);

// Where a hook runs among the hooks of its type in the stage. Values run in the
// order they are declared here.
//   EARLY   — prepares something other hooks of the stage read
//   DEFAULT — anything that declares nothing
//   LATE    — needs the result of the other hooks of the stage
export const HOOK_ORDER = Object.freeze({
  EARLY: 'early',
  DEFAULT: 'default',
  LATE: 'late',
});

const ORDERS = Object.values(HOOK_ORDER);

// How expensive a hook is, 0 (in-memory) to MAX_COST. Cheaper hooks run first
// among hooks of the same order.
const MAX_COST = 9;

export function createRegistry() {
  const index = new Map(STAGES.map(s => [s, new Map(TYPES.map(t => [t, []]))]));

  function register(stage, target, handler, label, { type = HOOK_TYPE.DECIDE, order = HOOK_ORDER.DEFAULT, cost = 0 } = {}) {
    if (!STAGES.includes(stage)) {
      throw new Error(`Unknown stage "${stage}". Valid: ${STAGES.join(', ')}`);
    }
    if (!TYPES.includes(type)) {
      throw new Error(`Unknown hook type "${type}". Valid: ${TYPES.join(', ')}`);
    }
    if (!ORDERS.includes(order)) {
      throw new Error(`Unknown hook order "${order}". Valid: ${ORDERS.join(', ')}`);
    }
    if (!Number.isInteger(cost) || cost < 0 || cost > MAX_COST) {
      throw new Error(`Invalid hook cost "${cost}". Valid: an integer from 0 to ${MAX_COST}`);
    }
    assertHook(handler, label);

    const entries = index.get(stage).get(type);
    entries.push({ handler, target, order, cost, score: specificity(target), label });
    entries.sort(compareEntries);
  }

  // Returns handlers matching ctx, in run order (see compareEntries).
  // Without a type: every hook of the stage in run order (decide, then observe).
  // With a type: only the hooks of that type.
  function resolve(stage, ctx, type) {
    return select(stage, ctx, type).map(e => e.handler);
  }

  function resolveLabeled(stage, ctx, type) {
    return select(stage, ctx, type).map(e => ({ handler: e.handler, label: e.label }));
  }

  // The registered order per stage, before any target is matched: every hook
  // a request could run, in run order. Stages with no hooks are left out.
  function describe() {
    const out = {};
    for (const [stage, lists] of index) {
      const hooks = TYPES.flatMap(type => lists.get(type).map(e => ({
        label: e.label,
        type,
        order: e.order,
        cost: e.cost,
        score: e.score,
        target: e.target ?? null,
      })));
      if (hooks.length > 0) out[stage] = hooks;
    }
    return out;
  }

  return { register, resolve, resolveLabeled, describe };

  function select(stage, ctx, type) {
    const lists = index.get(stage);
    if (!lists) return [];

    const entries = type === undefined ? TYPES.flatMap(t => lists.get(t)) : (lists.get(type) ?? []);
    return entries.filter(e => matchesTarget(e.target, ctx));
  }
}

// Run order of two hooks of one stage and type. Each key is compared only when
// the ones before it are equal: order → cost → score → label.
function compareEntries(a, b) {
  return ORDERS.indexOf(a.order) - ORDERS.indexOf(b.order)
    || a.cost - b.cost
    || a.score - b.score
    || compareLabels(a.label, b.label);
}

function compareLabels(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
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
