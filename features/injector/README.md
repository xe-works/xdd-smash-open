# injector

The adapter framework: discovers DSP and SSP hooks from the filesystem at
startup, so adding an adapter is dropping a file.

Filename encodes the stage and any targeting: `seat-333.prebid-dsp.js` under
`dsp/appnexus/` runs for Appnexus on seat 333. `_/` matches any bidder.

Order within a stage: adapters are in the `default` phase, so they run after
the `gate` and `enrich` hooks of other features. Among themselves the least
specific run first (`_/` and bidder-only before bidder + seat), and adapters
with the same score run by label, which is the file path. An adapter that must
run elsewhere exports its phase next to the hook:

```js
export const phase = 'gate';   // gate | enrich | default | finalize
export default function(ctx) { /* ... */ return ctx; }
```

Each adapter directory carries a `config.json` with its endpoint and declared
capabilities. See `docs/framework.md` (Hook phases, Injector → Execution order).
