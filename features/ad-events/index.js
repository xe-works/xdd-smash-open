import { matchesTarget } from '../../core/registry.js';
import { EVENTS } from './events.js';
import { record } from './metrics.js';

const NAME = 'ad-events';
const LABEL = 'tool/ad-events/postbid-ssp';
const NEEDS = { version: 2, methods: ['inject', 'defineEvent', 'on'] };

export function createAdEventsHook(cfg, tracking, { random = Math.random } = {}) {
  const targets = cfg.targets ?? [{}];
  const share = cfg.share ?? 1;
  const fields = cfg.contextFields;

  return function adEventsHook(ctx) {
    try {
      if (ctx._raw?.regs?.coppa === 1) return ctx;
      if (!targets.some(t => matchesTarget(t, ctx))) return ctx;

      for (const res of ctx.responses) {
        if (!res.creative?.isHtml || res._adEventsDone || random() >= share) continue;
        const context = { ...ctx.serialize(res, fields), client: ctx.ext?.client ?? null, dspEndpoint: ctx.dsp?.endpointId ?? ctx.dsp?.id ?? null };
        tracking.inject(res.creative, 'display', context, { scriptUrl: cfg.scriptUrl, deferred: true });
        res._adEventsDone = true;
      }
    } catch (err) {
      ctx.meta.errors.push({ stage: 'tool', handler: LABEL, error: err?.message ?? String(err) });
    }
    return ctx;
  };
}

export function register(registry, services, cfg) {
  const fcfg = cfg.adEvents ?? {};
  if (fcfg.enabled !== true || !fcfg.scriptUrl) return null;

  const tracking = services.require('tracking', NEEDS, NAME);
  if (!tracking.enabled) return null;

  for (const [name, fields] of Object.entries(EVENTS)) tracking.defineEvent(name, fields);
  tracking.on('*', record);

  registry.register('postbid-ssp', null, createAdEventsHook(fcfg, tracking), LABEL);
  return { side: 'feature', bidder: NAME, stage: 'postbid-ssp', label: LABEL };
}
