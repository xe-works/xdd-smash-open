# Framework

xdd-smash is built around one idea: everything is a feature, and a feature is built from hooks.

A hook is a function that receives the request context, does something with it, and returns it. That is the entire model. Whether you are writing a DSP adapter, an SSP filter, a dedup system, or a creative wrapper — it is all hooks. The framework takes care of when to call them and in what order.

The pipeline runs on every bid request. It has five stages. At each stage the framework calls all hooks that match the current request. A hook can pass the request forward, modify it, or stop it entirely by returning `null`. A hook registered as an observer only watches: it runs after the others of its stage and cannot stop anything.

Features are the unit of packaging. A feature is a directory in `features/` with one or more hooks and a `register(registry)` function. Features are either stateless (no external dependencies, always continue) or stateful (depend on Redis or similar, must be fail-open).

The injector is a built-in feature. It simplifies the daily work of writing DSP and SSP adapters when integrating with [Xeworks](https://xe.works). Instead of registering hooks manually, you drop a file in the right directory and the injector loads it at startup.

Not everything is a per-request hook. HTTP endpoints, callbacks, and shared long-lived clients are services. A service lives in a registry by name and binds to HTTP routes. Features and services are both auto-loaded from their directories at startup, so adding either is dropping a folder.

---

## Contents

1. [Request and response](#request-and-response)
2. [Pipeline](#pipeline)
3. [Hook contract](#hook-contract)
   - [Decide and observe](#decide-and-observe)
   - [Hook order](#hook-order)
4. [Context API](#context-api)
   - [Reading context](#reading)
   - [What went over the wire](#what-went-over-the-wire)
   - [Modifying the outbound request](#modifying-the-outbound-request-prebid-dsp)
   - [Modifying the bid response](#modifying-the-bid-response-postbid-dsp--postbid-ssp)
   - [Signals](#signals)
   - [Tracking feature data](#tracking-feature-data)
   - [Reporting back to the caller](#reporting-back-to-the-caller)
5. [Injector](#injector)
   - [Directory structure](#directory-structure)
   - [File naming](#file-naming)
   - [Execution order](#execution-order)
   - [Adapter config](#adapter-config)
6. [Features](#features)
   - [Stateless](#stateless)
   - [Stateful](#stateful)
7. [Services and HTTP routing](#services-and-http-routing)
   - [Declaring routes](#declaring-routes)
   - [Using a service from a feature](#using-a-service-from-a-feature)
   - [Auto-loading](#auto-loading)
   - [Reference: tracking + impression-feedback](#reference-tracking--impression-feedback)
8. [A/B testing](#ab-testing)
9. [Examples](#examples)
10. [Glossary](#glossary)

---

## Request and response

A request is an OpenRTB 2.5 body sent by `POST` to any path, with the header `X-Smash-Protocol: openrtb/2.5`. What makes it a smash request is the `ext.smash` block, read from `imp[0].ext.smash` or, when it is not there, from the top-level `ext.smash`:

```json
"ext": { "smash": {
  "dsp": {
    "id": "333",
    "endpointId": "77",
    "knownBidder": "appnexus",
    "params": { "placementId": "123" },
    "destination": { "url": "https://dsp.example/bid" }
  },
  "ssp": { "id": "100", "endpointId": "5", "knownBidder": null, "params": {} },
  "ext": { "client": "acme" }
} }
```

| Field | | |
|---|---|---|
| `dsp.id` | required | the seat, `ctx.dsp.id` (always a string) |
| `dsp.destination.url` | required | where the DSP request goes |
| `dsp.endpointId`, `dsp.knownBidder`, `dsp.params` | optional | `ctx.dsp.*`; `knownBidder` picks the adapter directory |
| `ssp` | optional | same fields as `dsp` without `destination`, `ctx.ssp.*`; `ctx.ssp` is `null` without it |
| `ext` | optional | free-form data from the caller, `ctx.ext`. `ext.client` names the caller and becomes the `client` label of the [metrics](metrics.md). Features read their own per-request switches here, for example `ext.dspTrace` |

A request without `ext.smash`, `dsp.id` or `dsp.destination.url` gets HTTP 400, and so does one without the protocol header. `ext.smash` is removed before the request goes to the DSP.

A valid request always gets HTTP 200. The body is the DSP's response with the bids that survived, or `{ "seatbid": [] }` when there is nothing to return. Either way it carries `ext.smash`:

```json
"ext": { "smash": {
  "requestId": "0b0c7c1e-6a0f-4d0e-9a55-2f1d3c8e7a10",
  "elapsed": 43.1,
  "tmax": 300,
  "dsp": { "latency": 41.7, "status": "ok", "code": 200 },
  "pipeline": [{ "stage": "prebid-ssp", "handlers": ["my-feature/prebid-ssp"] }],
  "blockedBy": "prebid-dsp",
  "blockReason": "why a hook stopped the request",
  "warnings": [{ "feature": "my-feature", "reason": "cache unavailable" }],
  "errors": [{ "stage": "prebid-dsp", "handler": "my-feature/prebid-dsp", "error": "message" }],
  "ext": { "myFeature": {} }
} }
```

`elapsed` and `dsp.latency` are milliseconds. `dsp` is present when the DSP was called, with the [status of the call](#what-went-over-the-wire). `pipeline` lists the stages that ran and the labels of the hooks of each. `blockedBy`, `blockReason`, `warnings`, `errors` and `ext` appear only when set; see [Reporting back to the caller](#reporting-back-to-the-caller).

---

## Pipeline

```
Xeworks  -->  xdd-smash
                   |
              prebid-ssp      validate/block before doing anything
                   |
              prebid-dsp      shape the outbound request, set auth headers
                   |
              --- DSP ---     HTTP call to the DSP
                   |
              on-dsp-response the DSP answered (or did not): any result of the call
                   |
              postbid-dsp     validate/transform the DSP response
                   |
              postbid-ssp     final processing before returning to Xeworks
                   |
Xeworks  <--  response
```

| Stage | When | Typical use |
|---|---|---|
| `prebid-ssp` | Before DSP request is built | Validate SSP context, block bad traffic |
| `prebid-dsp` | Before DSP request is sent | Add DSP fields, set auth headers |
| `on-dsp-response` | Right after the DSP call, whatever it returned: bid, empty `seatbid`, 204, non-200, timeout, network error | Read what went over the wire (`ctx.io`), reject a response the DSP sent |
| `postbid-dsp` | After DSP responds with bids | Validate bid, filter |
| `postbid-ssp` | Before returning to Xeworks | Final filtering, creative wrapping |

`on-dsp-response` runs only when the DSP is actually called: not when a hook blocked earlier, the time ran out, or a hook supplied a stored response. Unlike the stages after it, it also runs when the DSP sent nothing to bid with.

---

## Hook contract

A hook is an exported default function. It receives `ctx`, modifies it, and returns it. Returning `null` stops the pipeline. Throwing is treated as a no-bid and logged to `ctx.meta.errors`.

```js
export default function(ctx) {
  return ctx;   // continue
  return null;  // no-bid
}

// async is fine
export default async function(ctx) { ... }
```

### Decide and observe

A hook either decides (the default) or observes. The type is given when the hook is registered:

```js
import { HOOK_TYPE } from '../../core/registry.js';

registry.register('postbid-dsp', target, hook, label);                                   // decides
registry.register('on-dsp-response', target, hook, label, { type: HOOK_TYPE.OBSERVE });   // observes
```

Any other value makes `register` throw.

| | `HOOK_TYPE.DECIDE` (default) | `HOOK_TYPE.OBSERVE` |
|---|---|---|
| Returns `null` | stops the pipeline: no-bid, `blockedBy` = the stage | ignored |
| Throws | logged to `ctx.meta.errors`, no-bid | logged to `ctx.meta.errors`, nothing else |
| Returns a promise | awaited before the next hook | not awaited; a rejection is counted in `smash_observer_errors_total` |
| Runs | in order until one stops the stage | after every decide hook of the stage, also when one of them stopped it |

An observer is for anything that watches rather than decides: logging, tracing, metrics. Because it runs last in its stage, it sees the stage's final state.

> [!IMPORTANT]
> **An observer must not change `ctx` or delay the response.**
> - Write only via `ctx.report()` and `ctx.track()`.
> - The pipeline does not await it, so call `ctx.report()` before any `await`.
> - Start I/O without awaiting it and catch its rejection.

### Hook order

**Choose the stage first.** `prebid-ssp` and `prebid-dsp` run back to back on the same context, and a hook can target a DSP in either. So a gate (a hook that may block the request) belongs in `prebid-ssp`, and enrichment and adapters in `prebid-dsp`: a blocked request then never pays for the enrichment.

When the place inside a stage matters too, give the hook an `order`, a `cost`, or both:

```js
import { HOOK_ORDER } from '../../core/registry.js';

registry.register('prebid-ssp', null, selector, 'my-selector/prebid-ssp', { order: HOOK_ORDER.EARLY });
registry.register('prebid-ssp', null, blocklist, 'my-blocklist/prebid-ssp');                              // default order, cost 0
registry.register('prebid-ssp', null, lookup, 'my-lookup/prebid-ssp', { cost: 6 });
```

| `order` | For a hook that |
|---|---|
| `HOOK_ORDER.EARLY` (`'early'`) | prepares something other hooks of the stage read |
| `HOOK_ORDER.DEFAULT` (`'default'`) | declares nothing; most hooks and every injector adapter |
| `HOOK_ORDER.LATE` (`'late'`) | needs the result of the other hooks of the stage |

`cost` says how expensive the hook is, an integer from 0 (the default) to 9. Among hooks of the same order the cheaper run first, so a cheap gate can block before an expensive one runs. As a guide:

| `cost` | The hook |
|---|---|
| 0 | works in memory |
| 3 | reads a cache such as Redis |
| 6 | calls an external service |

Both describe the hook itself, not its neighbours. Any other value makes `register` throw: a feature fails to start, and an adapter is not registered and is listed under `failed` at startup.

Within a stage hooks run in this order, each key compared only when the ones before it are equal:

1. **Type**: decide hooks, then [observers](#decide-and-observe), whatever their order.
2. **Order**: `early` → `default` → `late`.
3. **Cost**: cheapest first.
4. **Specificity**: least specific target first (the [injector's score](#execution-order)). A hook with no target scores 0.
5. **Label**.

> [!IMPORTANT]
> **Only the stage, `order` and `cost` are ways to order hooks.**
> - Label order only keeps the order the same on every machine. Neither the label, nor the registration order (even inside one feature), nor the directory name is a promise.
> - A hook with no `cost` counts as the cheapest. Set it on a hook that does I/O.
> - Use `cost` for independent checks, not for hooks that change the request: it is compared before specificity, so a general hook with a higher cost runs after a specific one and overrides it.

At startup the resolved order of every stage is printed under `hook order`: the hooks a request could run, before targets are matched. `registry.describe()` returns the same list.

```
  hook order:
    prebid-ssp
      1.  decide   early    cost 0  score 0  my-selector/prebid-ssp
      2.  decide   default  cost 0  score 0  my-blocklist/prebid-ssp
      3.  decide   default  cost 6  score 0  my-lookup/prebid-ssp
    prebid-dsp
      1.  decide   default  cost 0  score 0  user-dedup/prebid-dsp
      2.  decide   default  cost 0  score 1  dsp/appnexus/prebid-dsp.js
```

---

## Context API

### Reading

```js
// DSP — populated from ext.smash.dsp sent by Xeworks
ctx.dsp.id              // DSP seat id (buyer account identifier at the DSP)
ctx.dsp.endpointId      // DSP endpoint id on the Xeworks platform
ctx.dsp.knownBidder     // matched dsp/ directory name, null if not recognized
ctx.dsp.params          // per-request DSP params from ext.smash.dsp.params

// Caller: whatever the caller put in ext.smash.ext, {} when absent. Read-only.
ctx.ext.client          // who sent the request; the `client` label of the metrics

// SSP — populated from ext.smash.ssp sent by Xeworks
ctx.ssp.id              // SSP id on the Xeworks platform
ctx.ssp.endpointId      // SSP endpoint id on the Xeworks platform
ctx.ssp.knownBidder     // matched ssp/ directory name, null if not recognized
ctx.ssp.params          // per-request SSP params from ext.smash.ssp.params

// Inventory — which of the mutually exclusive objects the request carried.
// 'app' | 'site' | 'dooh' | null. Read this rather than guessing from
// publisher.bundle or content.page, which are both optional.
ctx.inventory

// Impression (single-imp shortcut — adapters work with impressions[0])
ctx.impression.isBanner
ctx.impression.isVideo
ctx.impression.isNative
ctx.impression.isRewarded     // true when imp.ext.rewarded / ext.prebid.is_rewarded_inventory / imp.rwdd
ctx.impression.instl          // true when imp.instl === 1 (interstitial)
ctx.impression.width
ctx.impression.height
ctx.impression.floor
ctx.impression.inventoryCode  // imp.tagid
ctx.impression.pbadslot
ctx.impression.api            // list of supported API frameworks

// Native detail. imp.native.request is a JSON string; it is parsed on first
// access and memoised, so reading these costs nothing on requests that ignore
// them. Both the bare and the {"native":{...}} wrapped request shape work.
ctx.impression.nativeVer        // imp.native.ver
ctx.impression.nativeRequest    // parsed Native Request object, null if absent/invalid
ctx.impression.nativeAssets     // request.assets
ctx.impression.nativePlcmttype  // request.plcmttype
ctx.impression.nativeContext    // request.context

// Device / user. Structured user agent (device.sua, OpenRTB 2.6) is folded into
// the flat fields it mirrors, so a hook never handles two shapes for one fact.
// A plain field always wins over the sua value it duplicates.
ctx.device.country      // device.geo.country
ctx.device.region       // device.geo.region
ctx.device.city         // device.geo.city
ctx.device.os
ctx.device.osv          // device.osv, else sua.platform.version as major.minor
ctx.device.type         // device.devicetype enum, else derived from sua.mobile
ctx.device.browsers     // every sua brand in order, null if absent
ctx.device.make
ctx.device.model
ctx.device.ifa
ctx.device.ua
ctx.device.ip
ctx.device.ipv6
ctx.device.lang         // device.language
ctx.device.dnt          // 0 when absent
ctx.device.lmt          // 0 when absent
ctx.device.connectiontype
ctx.user.id
ctx.user.buyeruid
ctx.user.eids           // user.ext.eids, [] when absent
ctx.user.ids            // {} unless a hook fills it

// Privacy
ctx.privacy.gdpr        // 0 | 1 | null
ctx.privacy.consent
ctx.privacy.usPrivacy
ctx.privacy.gpp         // regs.gpp, else regs.ext.gpp
ctx.privacy.gppSid      // regs.gpp_sid, else regs.ext.gpp_sid

// Publisher / content
ctx.publisher.domain
ctx.publisher.bundle
ctx.content.page
ctx.content.cats
```

### What went over the wire

`ctx.io` holds the DSP request and response exactly as they went over the wire. It is set right after the DSP call, so it can be read from `on-dsp-response` on. Unlike `ctx.meta`, it is never sent back to the caller: it carries auth headers and full bodies.

```js
ctx.io.dspRequest       // the built request: { url, body, headers, serialize() }; null when the DSP was not called
ctx.io.dspRequest.serialize()  // the body as sent, a string; built once, so reading it costs nothing
ctx.io.dspResponse      // { headers, raw } when a response came, or the one a stored response holds; null on a timeout or network error
ctx.io.dspResponse.raw  // the body as received, a string, for any HTTP status; null when the DSP sent none (204)

// the outcome of the call, read by the protocol codec, also returned to the caller in ext.smash.dsp
ctx.meta.dsp.status     // 'ok' (at least one bid) | 'no-bid' (204, or 200 without bids) | 'dsp-error' (another HTTP status, or a 200 that is not a JSON object) | 'timeout' | 'error'
ctx.meta.dsp.code       // the HTTP status when a response came, otherwise null
ctx.meta.dsp.latency    // ms
```

`dspRequest.headers` are the ones hooks set with `ctx.header()`; the client adds `Content-Type`, `Content-Length` and `Connection` when it sends.

The client knows only HTTP: it gives the code, headers and body, or a failure: `timeout` or `error` (the connection failed), which is the outcome of the call as is. What that means for the protocol (a bid, a no-bid, an error) is decided by the codec in `parseResponse`. A hook that supplies a stored response puts the same client result in `ctx._storedResponse`; it fills `ctx.io.dspResponse` the same way. The response to the caller is built from `ctx.io.dspResponse.raw`.

### Modifying the outbound request (prebid-dsp)

Do not mutate the raw request body directly. Use `ctx.set()` to apply patches:

```js
ctx.set('imp.ext.bidder', { inventoryCode: 'slot' });  // applied to all imps
ctx.set('ext.appnexus', { hb_source: 5 });
ctx.set('site.ext.rp', { site_id: 123 });

ctx.header('Authorization', `Basic ${creds}`);
ctx.endpoint('https://override.dsp.com/bid');
```

### Modifying the bid response (postbid-dsp / postbid-ssp)

```js
const res = ctx.response;  // shortcut for ctx.responses[0]

res.set('price', 1.23);
res.set('adomain', ['foo.com']);

res.creative?.inject(adm => adm.replace('CLICK_URL', trackerUrl));
```

To remove specific bids without returning a full no-bid:

```js
ctx.responses = ctx.responses.filter(r => r.price > 0.5);
return ctx;
```

### Signals

`ctx.signals` is a plain object for passing state between stages of the same request. Only hooks write to it.

```js
// prebid-ssp — write
ctx.signals.blockAdult = ctx.ssp.params.safeMode ?? false;

// postbid-dsp — read
if (ctx.signals.blockAdult) {
  ctx.responses = ctx.responses.filter(r => !ADULT_DOMAINS.has(r.adomain?.[0]));
}
```

### Tracking feature data

`ctx.track(namespace, data)` attaches feature data to the tracking token, to be read back by a tracking consumer when the impression fires. Repeated calls on one namespace merge.

```js
ctx.track('userDedup', { seen: true, source: 'redis' });
```

It is serialized under `ext.<namespace>` regardless of the `contextFields` config, so an operator leaving a field out of that list cannot silently break a feature. The namespace nesting is deliberate: A/B metric labels resolve by flat lookup, so nesting keeps high-cardinality feature data out of Prometheus labels.

### Reporting back to the caller

Four channels reach the caller, all inside `ext.smash` of the response, and all present on a no-bid as well as on a normal one.

```js
ctx.report('creativeGuard', { rejected: [{ crid: 'cr1', reason: 'no adm' }] });
ctx.meta.warnings.push({ feature: 'creative-guard', reason: 'no adm' });
ctx.meta.blockReason = 'creative-guard: all bids rejected';
```

- **`ctx.report(namespace, data)`** — structured, feature-owned data, landing under `ext.smash.ext.<namespace>`. Repeated calls on one namespace merge. Use it for anything the caller is meant to parse. The namespace is the feature name, or the bidder name when the hook is an adapter.
- **`ctx.meta.warnings`** — `{ feature, reason }`, for someone reading a log rather than for a parser.
- **`ctx.meta.blockReason`** — a string, set alongside returning `null`. The pipeline fills in `blockedBy` with the stage by itself.
- **`ctx.meta.errors`** — `{ stage, handler, error }`, pushed by the pipeline when a hook throws. Features do not write to it.

Adapters use the same channels. An adapter is an ordinary hook and the injector only saves it the registration, so an adapter that blocks sets `blockReason` and returns `null` exactly as a feature does.

`report` is the response counterpart of `track` above: same namespacing, but tracked data rides in the tracking token to the impression callback, while reported data goes back to the caller in the bid response.

---

## Injector

Injector is a built-in feature that simplifies writing DSP and SSP adapters when integrating with Xeworks. It discovers and loads hooks from the filesystem automatically at startup. Drop a file in the right directory and it registers itself with no manual wiring.

### Directory structure

```
features/injector/
  dsp/<bidder>/   hooks that run only when ctx.dsp.knownBidder matches
  dsp/_/          hooks that run for any DSP
  ssp/<bidder>/   hooks that run only when ctx.ssp.knownBidder matches
  ssp/_/          hooks that run for any SSP
```

### File naming

The filename encodes which stage to run on and optional targeting filters:

```
{scope.}stage.js
```

| File | Directory | Runs when |
|---|---|---|
| `prebid-dsp.js` | `appnexus` | Any request to Appnexus |
| `seat-333.prebid-dsp.js` | `appnexus` | Appnexus + seat 333 |
| `seat-333.prebid-dsp.js` | `_` | Any DSP, seat 333 |
| `ep-456.postbid-ssp.js` | `_` | Any SSP, endpoint 456 |
| `on-dsp-response.js` | `appnexus` | Any Appnexus call, whatever it returned |
| `seat-333.ep-456.prebid-dsp.js` | `appnexus` | Appnexus + seat 333 + endpoint 456 |

Unrecognised filenames (`config.json`, `helpers.js`, etc.) are silently skipped.

### Execution order

Adapters follow the [order of every hook](#hook-order). An adapter that declares nothing has the `default` order and cost 0, so among themselves adapters run least specific first:

```
dsp/_/seat-123.prebid-dsp.js        score 1  (seat only)
dsp/appnexus/prebid-dsp.js          score 1  (bidder only)
dsp/appnexus/seat-123.prebid-dsp.js score 2  (bidder + seat)
```

The score is the number of filters in the target: bidder, seat and endpoint count one each. Adapters with the same score run in label order, and the label is the file path (`dsp/_/seat-123.prebid-dsp.js`), so the first two above run in that order. That only keeps the order stable; it does not say which of them is more specific.

An adapter that must run elsewhere in its stage exports `order` or `cost` next to the hook:

```js
// features/injector/dsp/_/prebid-dsp.js — any DSP
import { HOOK_ORDER } from '../../../../core/registry.js';

export const order = HOOK_ORDER.LATE;   // after the adapters of each DSP

export default function(ctx) {
  ctx.set('imp.secure', 1);
  return ctx;
}
```

Any [pipeline stage](#pipeline) can be the stage in a file name, `on-dsp-response` included. The injector registers decide hooks; an observer is registered from a feature's `register`.

### Adapter config

Each adapter directory can have a `config.json` with built-in defaults. The root `config.json` merges over them field by field, so a deployment can override one value inside a nested section without restating the rest of it. Arrays and `null` replace rather than merge. Per-request params from `ext.smash.dsp.params` win last.

```
dsp/magnite/config.json             built-in defaults
config.json["adapters"]["magnite"]  deployment values
ctx.dsp.params                      per-request (wins)
```

```js
import { loadConfig } from '../../../core/config.js';

const cfg = loadConfig(
  resolve(__dir, 'config.json'),
  resolve(ROOT, 'config.json'),
  'adapters.magnite',
);

export default function(ctx) {
  const p = { ...cfg.params, ...ctx.dsp.params };
}
```

---

## Features

Features live in `features/<name>/` and self-register into the pipeline via a `register` function. They are [auto-loaded](#auto-loading) at startup — no wiring in `index.js`. `register` is called positionally as `register(registry, services, cfg)`; take what you need. A feature that only needs the registry keeps the classic `register(registry)` signature.

### Stateless

A stateless feature enriches or filters requests with no external dependencies. Use this pattern for anything that should never block a bid — which makes failure handling the feature's own job. The framework does not swallow exceptions: a hook that throws is recorded in `ctx.meta.errors` and the request ends as a no-bid, exactly as if it had returned `null`. A feature that must not block a bid therefore wraps whatever can fail in `try`/`catch` and returns `ctx`.

`features/geoedge-postbid/` is a reference implementation. It wraps banner creatives with an ad quality script in `postbid-ssp`. It is included as an example and starting point.

```json
{ "geoedge": { "enabled": true, "key": "your-key" } }
```

### Stateful

A stateful feature depends on external state such as Redis or a database. It must be fail-open: if the external service is unreachable, the hook adds a warning to `ctx.meta.warnings` and returns `ctx`. A bid is never blocked because of infrastructure.

`features/user-dedup/` is a reference implementation. It does Redis-backed IFA dedup in `prebid-dsp` and fails open if Redis is not configured or unreachable.

### Observing

A feature that watches registers its hook as an [observer](#decide-and-observe): it cannot block a bid by accident, and it sees each stage's final state.

`features/dsp-trace/` is a reference implementation. It observes `on-dsp-response` and, when the caller asks, returns the DSP request and response as they went over the wire, read from [`ctx.io`](#what-went-over-the-wire).

---

## Services and HTTP routing

Hooks run per bid request. Some things do not fit that model: an HTTP endpoint that receives a callback, a shared client, background work. Those are services.

A service is a directory in `services/` with an `index.js` that exports `register(services, cfg)`. It registers an instance into the service registry by name and exposes plain methods. It knows nothing about HTTP.

```js
// services/tracking/index.js
export function register(services, cfg) {
  return services.register('tracking', createTrackingService(cfg.tracking ?? {}));
}
```

### Declaring routes

A service does not touch the router. It declares routes as data via `routes()`; the path comes from its own config, the handler is one of its methods `(req, res) => void`. The framework binds them at startup.

```js
routes() {
  return [
    { method: 'GET',  path: cfg.route, handler: handleCallback },
    { method: 'POST', path: cfg.route, handler: handleCallback },
  ];
}
```

The router matches the exact path, with `*` as a per-method catch-all. The bid endpoint is `POST *`; an exact service route like `POST /t` always beats the catch-all. `GET /metrics` and the bid endpoint are themselves ordinary routes.

### Using a service from a feature

A feature receives the service registry and pulls services by name:

```js
// features/impression-feedback/index.js
export function register(registry, services, cfg) {
  const tracking = services.get('tracking');
  if (cfg.impFeedback?.enabled && tracking?.enabled) {
    registry.register('postbid-ssp', null, hook(cfg.impFeedback, tracking), LABEL);
  }
}
```

### Auto-loading

`services/*` and `features/*` are discovered and loaded at startup — dropping a directory with an `index.js` is enough, the root `index.js` is not touched. Services load before features (features depend on them). `register` is called positionally:

- services: `register(services, cfg)`
- features: `register(registry, services, cfg)`

Extra arguments are ignored, so an existing feature with `register(registry)` keeps working unchanged when this repo is merged into a child fork.

### Reference: tracking + impression-feedback

`services/tracking/` is a reusable service. It packs an arbitrary context object into an opaque token (`pack`), injects a tracker into a creative (`inject`), receives the callback and fans the decoded context out to consumers. `features/impression-feedback/` is a thin `postbid-ssp` feature that decides which creatives to tag and calls `tracking.inject`.

The token is AES-256-GCM ciphertext (base64url transport). Only the fleet holds the key, so only the callback endpoint can decode it — the browser carries ciphertext only. Injection is creative-type aware:

- **display** — a `<script>` appended to the adm (context in a `data-` attribute, beacon via `POST`).
- **video** — a VAST `<Impression>` pixel before every `</InLine>`/`</Wrapper>` (context in `?c=`).
- **native** — an impression tracker added to the parsed Native Ad Response (context in `?c=`). Native 1.2 responses get an `eventtrackers` entry (`event: 1`, `method: 1`); 1.1 responses get an `imptrackers` URL. Exactly one of the two is written, never both — a 1.2 renderer that also honours the legacy field would otherwise count one render twice. `jstracker` is left alone for the same reason. A response counts as 1.2 when it already carries an `eventtrackers` array or declares `ver >= 1.2`.

Native creatives are mutated through `NativeCreative.mutate(fn)`, which hands `fn` the parsed response object (unwrapped from `{"native":{...}}` if wrapped) and shares one parse/stringify round-trip across every queued mutation. A non-JSON adm is returned untouched rather than corrupted.

Consumers are the seam for collection; there are none by default. Enable via the `tracking` and `impFeedback` config namespaces (both ship `enabled: false`).

---

## A/B testing

Experiments split traffic into variants and change behaviour per request via **config overrides**; the assignment rides into the tracking token for attribution.

```json
"abTesting": { "enabled": true, "experiments": [
  { "id": "dedup-ttl",
    "metrics": [
      { "on": "postbid-dsp", "labels": ["experiment", "variant", "dsp"], "observe": [{ "field": "price", "as": "sum" }] },
      { "on": "impression",  "labels": ["experiment", "variant", "dsp"], "observe": [{ "field": "price", "as": "sum" }] } ],
    "variants": [
      { "name": "control",   "weight": 50, "config": { "userDedup": { "ttlMs": 60000 } } },
      { "name": "treatment", "weight": 50, "config": { "userDedup": { "ttlMs": 10000 } } } ] } ] }
```

- **Config** (`abTesting`): a list of experiments. Each variant has a `weight` and an optional `config` patch keyed by namespace. Optional per experiment: `salt` (re-randomisation seed; defaults to `id`), `target` (`matchesTarget` shape to scope eligibility), `bucketBy` (what to bucket on; default `meta.requestId` = per-request).

  `bucketBy` takes either one dot-path into ctx or a list of them:

  ```json
  "bucketBy": "device.ifa"                    // sticky per device
  "bucketBy": ["device.ifa", "device.ua"]     // sticky per that combination
  ```

  A list is resolved in order and joined with a separator that cannot occur in the values, so `("ab", "c")` and `("a", "bc")` can never share a bucket.

  A part that does not resolve contributes an empty string, so the remaining parts still decide: with `["device.ifa", "device.ua"]` a request carrying no `ifa` stays sticky per `ua`. The case to watch is a request where *no* part resolves — all of those share one seed and therefore land in a single variant. Pick paths so at least one is near-universal for the traffic in question.

  A zero-filled `ifa` from an opted-out device is a real value here, not a missing one, so every such device buckets together on that part; in a composite the other parts still separate them.
- **Selector** (`features/ab-testing/`, a `prebid-ssp` hook with the `early` [order](#hook-order)): for each eligible experiment it deterministically buckets `hash(bucketBy value + salt)` by weight, writes `ctx.experiment[expId] = variant`, and merges `variant.config` into `ctx.configOverrides` by namespace.
- **Applying a variant**: a feature reads its effective config through `resolveConfig(ctx, cfg, namespace)` (`core/config.js`) instead of its static `_cfg` — it overlays `ctx.configOverrides[namespace]`. So a variant changes any migrated feature's config without touching its logic. `user-dedup` is the first migrated feature.
- **Attribution**: the tracking token carries a snapshot of the context via `ctx.serialize(res, fields)` (a method on core `BidContext`). The wire fields are chosen in config (`impFeedback.contextFields`) from the `CONTEXT_FIELDS` schema — a single, stable, documented map of wire key → value from ctx, decoupled from ctx's internals. Include `experiment` (variant assignments) and `pipeline` (executed hook trace) to split outcomes by variant; a tracking consumer or event sink then slices by any field it carries (dsp, ssp, country, …) with no code change. A feature can also label its own in-auction metrics per group with `variantFor(ctx, namespace)` — e.g. `user-dedup` adds a `variant` label, giving block-rate per group.
- **Result metrics (config-driven, per experiment)**: each experiment declares a `metrics` list; each entry picks a **measurement point** via `on` — a pipeline stage (`prebid-ssp`/`prebid-dsp`/`postbid-dsp`/`postbid-ssp`) or the detached `impression` event. A pipeline-stage entry makes the feature register a hook at that stage that records one point **per bid** (`ctx.responses`), serialized through `ctx.serialize`; an `impression` entry attaches a tracking consumer that records **per rendered impression** (the decoded token). So bid volume/price is measured at `postbid-dsp`, impression volume/price at `impression`, from one config shape. Each entry has `labels` (breakdown axes, e.g. `["experiment","variant","dsp"]`) and `observe` — a list of `{ field, as: "sum" | "histogram", buckets? }` with the aggregation type declared explicitly (never inferred). Metrics are named by stage: `smash_ab_<stage>_total` (count), `smash_ab_<stage>_<field>_total` (sum), `smash_ab_<stage>_<field>` (histogram) — e.g. `smash_ab_postbid_dsp_total`, `smash_ab_postbid_dsp_price_total`, `smash_ab_impression_price_total`. Names are shared across experiments (labelNames are the union; each experiment fills only its own labels, `none` otherwise), so adding a `dsp` breakdown or a `price` sum is a per-experiment config edit, not code. `impression` label/observe fields must also be in `impFeedback.contextFields` (they ride the token); pipeline-stage fields are serialized on demand and have no such constraint. Keep labels to bounded axes; high-cardinality slicing belongs in an event sink.

---

## Examples

### Minimal DSP adapter

```js
// features/injector/dsp/appnexus/prebid-dsp.js
export default function(ctx) {
  const placementId = ctx.dsp.params.placementId ?? null;
  if (!placementId) return null;

  ctx.set('imp.ext.bidder', { placementId });
  ctx.set('imp.secure', 1);
  ctx.header('Accept', 'application/json');
  return ctx;
}
```

### Seat filter (any DSP)

```js
// features/injector/dsp/_/seat-123.prebid-dsp.js
export default function(ctx) {
  if (!ctx.impression.api?.includes(7)) return null;
  return ctx;
}
```

### SSP endpoint filter

```js
// features/injector/ssp/_/ep-2788.postbid-ssp.js
const BLOCKED_CRIDS = new Set(['democrid1234qwerty:16']);

export default function(ctx) {
  ctx.responses = ctx.responses.filter(r => !BLOCKED_CRIDS.has(r.crid));
  return ctx;
}
```

---

## Glossary

**Bid.** A response from a DSP that includes a price and a creative. The DSP sends a bid when it wants to buy an impression. No response or an empty response is a no-bid.

**SSP (Supply-Side Platform).** The ad exchange or publisher platform that sends bid requests. In xdd-smash, SSP refers to the source of traffic coming through Xeworks.

**DSP (Demand-Side Platform).** The buyer. An external ad platform that responds to bid requests with a price and a creative. xdd-smash calls the DSP over HTTP on every request.

**Pre-bid stage.** Everything that happens before the DSP responds. Includes `prebid-ssp` (processing the incoming Xeworks request) and `prebid-dsp` (shaping it for the DSP).

**Postbid.** Everything that happens after the DSP responds. Includes `on-dsp-response` (any result of the DSP call), `postbid-dsp` (processing the DSP response) and `postbid-ssp` (finalizing before returning to Xeworks).

**Seat.** A buyer account identifier used by DSPs. `ctx.dsp.id` is the seat id. Used in injector file naming as `seat-N`.

**Endpoint.** An integration point identified by the Xeworks platform. `ctx.dsp.endpointId` is the ID of the DSP endpoint configured in Xeworks. `ctx.ssp.endpointId` is the ID of the SSP endpoint in Xeworks. Used in injector file naming as `ep-N`.

**knownBidder.** The name of a recognized DSP or SSP. Maps to a directory under `features/injector/dsp/` or `features/injector/ssp/`. If Xeworks does not pass a recognized name, it is `null` and only `_/` hooks run.

**IFA (Identifier for Advertising).** A device-level identifier used for targeting and frequency capping. Available as `ctx.device.ifa`.

**tmax.** Maximum time in milliseconds allowed for the full round-trip. Comes from the original bid request. xdd-smash uses it to set the DSP HTTP timeout.

**No-bid.** A response with no bids. Always a 200 with an empty `seatbid` array. Returning `null` from a hook produces a no-bid.

**Hook.** A JS file that exports a default function `(ctx) => ctx | null`. The core building block of everything in xdd-smash.

**Decide hook / observer.** The two types of hook. A decide hook (the default) can stop the pipeline by returning `null`. An observer, registered with `{ type: HOOK_TYPE.OBSERVE }`, only watches: it runs after the decide hooks of its stage and cannot stop anything.

**Hook order / cost.** Where a hook runs inside its stage. `order` is `early`, `default` or `late`; `cost` (0 to 9) puts cheaper hooks first among those of the same order. See [Hook order](#hook-order).

**ctx.io.** The DSP request and response as they went over the wire, for hooks to read. Never sent back to the caller.

**Feature.** A directory in `features/` with one or more hooks and a `register(registry)` function. The unit of functionality in xdd-smash.

**Injector.** A built-in feature that loads hooks from the filesystem by convention. The primary tool for writing DSP and SSP adapters when working with Xeworks.

**ctx (BidContext).** The internal request model passed through the entire pipeline. Hooks never work with raw OpenRTB — only with `ctx`.

**Signals.** A plain object on `ctx.signals` for passing state between pipeline stages within a single request. Set by one hook, read by another downstream.

**Service.** A directory in `services/` that registers a long-lived instance by name and exposes methods. For work that is not a per-request hook: HTTP endpoints, callbacks, shared clients. Auto-loaded before features.

**Router.** The HTTP route table `core/server.js` dispatches on. Matches an exact path, with `*` as a per-method catch-all. Core endpoints (bid `POST *`, `GET /metrics`) and service routes are all entries in it.

**Consumer.** A callback registered on a service that receives decoded events — the seam where collection is plugged in. The tracking service has none by default.
