import { HOOK_PHASE, HOOK_TYPE } from '../../core/registry.js';
import hook from './on-dsp-response.js';

const LABEL = 'dsp-trace/on-dsp-response';

export function register(registry, _services, cfg) {
    if (cfg.dspTrace?.enabled !== true) return null;

    registry.register('on-dsp-response', null, hook, LABEL, { type: HOOK_TYPE.OBSERVE, phase: HOOK_PHASE.FINALIZE });
    return { side: 'feature', bidder: 'dsp-trace', stage: 'on-dsp-response', label: LABEL };
}
