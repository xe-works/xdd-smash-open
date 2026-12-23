# injector

The adapter framework: discovers DSP and SSP hooks from the filesystem at
startup, so adding an adapter is dropping a file.

Filename encodes the stage and any targeting: `seat-333.prebid-dsp.js` under
`dsp/appnexus/` runs for Appnexus on seat 333. `_/` matches any bidder.

Order within a stage: an adapter that declares nothing has the `default` order
and cost 0, so adapters run least specific first (`_/` with a seat or
bidder-only before bidder + seat). Adapters with the same score run by label,
which is the file path. An adapter that must run elsewhere in its stage exports
`order` or `cost` next to the hook:

```js
import { HOOK_ORDER } from '../../../../core/registry.js';

export const order = HOOK_ORDER.LATE; // EARLY | DEFAULT | LATE
export const cost = 3; // 0 to 9, cheaper first; for checks, not for adapters that change the request

export default function (ctx) {
    /* ... */ return ctx;
}
```

Each adapter directory carries a `config.json` with its endpoint and declared
capabilities. See `docs/framework.md` (Hook order, Injector → Execution order).
