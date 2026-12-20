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

// What a hook does, which decides where it runs inside its type list.
// Phases run in the order they are declared here.
// Within a stage the order is: type → phase → specificity score → label.
//   GATE     — may block the request; runs before work it would make useless
//   ENRICH   — adds data to the request (cache reads, external lookups)
//   DEFAULT  — anything that declares nothing
//   FINALIZE — must see the request after every other hook changed it
export const HOOK_PHASE = Object.freeze({
  GATE: 'gate',
  ENRICH: 'enrich',
  DEFAULT: 'default',
  FINALIZE: 'finalize',
});

const PHASES = Object.values(HOOK_PHASE);

export function createRegistry() {
  const index = new Map(STAGES.map(s => [s, new Map(TYPES.map(t => [t, []]))]));

  function register(stage, target, handler, label, { type = HOOK_TYPE.DECIDE, phase = HOOK_PHASE.DEFAULT } = {}) {
    if (!STAGES.includes(stage)) {
      throw new Error(`Unknown stage "${stage}". Valid: ${STAGES.join(', ')}`);
    }
    if (!TYPES.includes(type)) {
      throw new Error(`Unknown hook type "${type}". Valid: ${TYPES.join(', ')}`);
    }
    if (!PHASES.includes(phase)) {
      throw new Error(`Unknown hook phase "${phase}". Valid: ${PHASES.join(', ')}`);
    }
    assertHook(handler, label);

    const entries = index.get(stage).get(type);
    entries.push({ handler, target, phase, rank: PHASES.indexOf(phase), score: specificity(target), label });
    entries.sort((a, b) => (a.rank - b.rank) || (a.score - b.score) || byLabel(a, b));
  }

  // Returns handlers matching ctx, ordered by phase, then least-specific → most-specific.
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
        phase: e.phase,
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

  function byLabel(a, b) {
      if (a.label < b.label) return -1;
      if (a.label > b.label) return 1;
      return 0;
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
