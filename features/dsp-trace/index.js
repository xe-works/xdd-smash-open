import { HOOK_TYPE } from '../../core/registry.js';
import hook from './postbid-dsp.js';

const LABEL = 'dsp-trace/postbid-dsp';

export function register(registry, _services, cfg) {
    if (cfg.dspTrace?.enabled !== true) return null;

    registry.register('postbid-dsp', null, hook, LABEL, { type: HOOK_TYPE.OBSERVE });
    return { side: 'feature', bidder: 'dsp-trace', stage: 'postbid-dsp', label: LABEL };
}
