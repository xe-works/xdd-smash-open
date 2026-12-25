# xdd-smash

**Making programmatic programmable.** An open-source proxy bidder you run next to
your ad platform. Every bid request passes through your code on its way to the
DSP and back.

```js
// features/injector/dsp/_/prebid-dsp.js    runs for every DSP
export default function(ctx) {
  if (ctx.privacy.gdpr === 1 && !ctx.privacy.consent) return null;   // no-bid

  ctx.set('imp.bidfloor', Math.max(ctx.impression.floor, 0.5));      // never sell under $0.50
  return ctx;                                                        // on to the DSP
}
```

Save that file and restart. Every DSP request now carries your floor, and
requests without consent stop before they cost you a DSP call. That is the whole
deployment of a traffic rule.

```
SSP / SDK -> ad management platform (e.g. Xeworks) -> xdd-smash -> DSP
```

## Why run it

- **Change traffic logic the same day.** Enrichment, filtering, floors, pricing
  and creative wrapping are functions in your repository, not tickets in a
  vendor's backlog.
- **It carries real load.** 100,000+ requests per second in production on a
  handful of servers, with under 1 ms added at p99 by in-memory features.
- **You can see what it did.** Every response names the hooks that ran, the
  total time and the DSP's share of it. Turn on `dsp-trace` and you get the
  exact request the DSP received and its raw answer.
- **Test on live traffic before you commit.** `ab-testing` splits traffic and
  changes any feature's settings per request, so a change proves itself on a
  share of traffic first.
- **Small enough to read.** The core is under 2,000 lines in 25 files, with one
  runtime dependency (`prom-client`), no build step and plain ES modules on
  Node 22. `redis` is installed for the `user-dedup` feature only.
- **Yours.** Apache 2.0. What you build on it stays private if you want it to.

What it is used for depends on where you sit:
[ad network](docs/audiences/ad-network.md) ·
[curator](docs/audiences/curator.md) ·
[performance network](docs/audiences/performance-network.md) ·
[publisher](docs/audiences/publisher.md) ·
[SSP](docs/audiences/ssp.md).

## Try it in two minutes

Node 22 or newer.

```sh
git clone https://github.com/xe-works/xdd-smash-open.git && cd xdd-smash-open
npm ci && npm start                          # listens on :3001
```

In a second terminal, start a stand-in DSP that always bids $1.50:

```sh
node -e 'require("http").createServer((q,s)=>{let b="";q.on("data",c=>b+=c).on("end",()=>{const r=JSON.parse(b);s.end(JSON.stringify({id:r.id,seatbid:[{bid:[{id:"1",impid:r.imp[0].id,price:1.5,adm:"<b>ad</b>"}]}]}))})}).listen(4000)'
```

In a third, send an OpenRTB 2.5 request. The `X-Smash-Protocol` header and the
`ext.smash` block, which says where the DSP is, are all that make it a smash
request:

```sh
curl -s http://localhost:3001/ \
  -H 'Content-Type: application/json' \
  -H 'X-Smash-Protocol: openrtb/2.5' \
  -d '{
    "id": "1", "tmax": 300,
    "imp": [{
      "id": "1", "bidfloor": 0.1, "banner": { "w": 300, "h": 250 },
      "ext": { "smash": {
        "dsp": { "id": "1", "endpointId": "1",
                 "destination": { "url": "http://localhost:4000/bid" } },
        "ssp": { "id": "1" }
      } }
    }]
  }'
```

You get the bid back, plus `ext.smash` with the stages and hooks that ran.
A valid request always gets HTTP 200: the DSP's bids, or an empty `seatbid`
when there is nothing to return. `ext.smash` is removed from the request before
it reaches the DSP.

The full request and response shape is in
[docs/framework.md](docs/framework.md#request-and-response).

## How you build on it

Every request runs through four stages. A hook is a function bound to one of
them: it receives the request context, changes it, and returns it.

```
caller  -->  prebid-ssp  -->  prebid-dsp  -->  DSP
                                                |
caller  <--  postbid-ssp  <--  postbid-dsp  <---+
```

| Stage | When it runs | Use it to |
|---|---|---|
| `prebid-ssp` | request arrived | validate supply, block bad traffic |
| `prebid-dsp` | before the DSP request goes out | enrich, add DSP fields and auth |
| `postbid-dsp` | the DSP returned bids | validate and filter bids |
| `postbid-ssp` | before the response goes back | final filtering, creative wrapping |

A hook either **decides** or **observes**. A decide hook can stop the request by
returning `null`. An observer only watches: the pipeline does not wait for it,
and its failure never blocks a request or changes a bid. That keeps logging and
tracing I/O off the bid path. Observers of `postbid-dsp` also run when the DSP
returned no bids, so a trace covers every DSP call.

The context is the bid request normalised into one shape, whatever the caller
sent: `ctx.impression`, `ctx.device`, `ctx.user`, `ctx.privacy`, `ctx.dsp`,
`ctx.ssp`. `ctx.set()` queues a patch on the outbound request, and `imp.*` paths
apply to every impression.

There are two ways to add code:

- **An adapter** is one file under `features/injector/`. The file name is the
  registration: `dsp/appnexus/prebid-dsp.js` runs for one bidder,
  `dsp/_/seat-123.prebid-dsp.js` for one seat on any bidder, `dsp/_/prebid-dsp.js`
  for every DSP.
- **A feature** is a directory under `features/` with its own config, state and
  tests. Its `index.js` registers the hooks, and every such directory is loaded
  at startup:

```js
// features/my-feature/index.js
import hook from './prebid-dsp.js';

const LABEL = 'my-feature/prebid-dsp';

export function register(registry) {
  registry.register('prebid-dsp', null, hook, LABEL);
  return { side: 'feature', bidder: 'my-feature', stage: 'prebid-dsp', label: LABEL };
}
```

## What ships with it

Working features to use or to copy from:

| Feature | What it does |
|---|---|
| `injector` | per-DSP and per-SSP adapters loaded from files |
| `user-dedup` | drops repeat requests for a device within a time window (Redis) |
| `ab-testing` | splits traffic and changes any feature's config per request |
| `geoedge-postbid` | wraps creatives with an ad-quality tag |
| `impression-feedback` | reports rendered impressions back to your features |
| `dsp-trace` | returns the exact DSP request and raw response to the caller, off by default |

Prometheus metrics are built in: requests by outcome, pipeline overhead, DSP
latency, blocks by stage. See [docs/metrics.md](docs/metrics.md).

## Running it in production

How we run it, and what to expect:

- **Processes.** One Node process per CPU core, each on its own port (`PORT`)
  or unix socket (`SOCKET`), with nginx in front. Processes share nothing, so
  you scale by adding processes and servers.
- **Latency.** In-memory features add under 1 ms at p99. A feature that reads
  Redis on every request adds about 2 ms at p50. Your numbers depend on your
  features and on where the servers sit relative to the caller and the DSPs.
- **Roll out gradually.** It is one HTTP hop, so the calling platform decides
  which DSPs go through it and can send a share of their traffic first.
- **Fail open.** A feature that needs Redis or another service must return
  `ctx` when the dependency is slow, so the request goes on without its data.
  When a cluster runs hot, external calls are the first thing to time out, and
  this is the difference between a slower feature and lost bids. It is your
  code's job: the framework does not hide a failure from you.
- **A broken hook costs one request.** If a decide hook throws, the error is
  recorded in `ctx.meta.errors` and that request ends as a no-bid. The process
  keeps serving.

Deployment tooling is not part of this repository. You can run smash yourself
from what is described above, or have xdd run it for you as a paid service,
managed smash: see [docs/deployment.md](docs/deployment.md).

Not there yet: a guide for platforms other than Xeworks
([#25](https://github.com/xe-works/xdd-smash-open/issues/25)). Smash ships
integrated with [Xeworks](https://xe.works); nothing in `core/` depends on it.

## Before you expose it

Smash trusts its caller. The bid endpoint has no authentication, and the caller
names the DSP URL the request goes to.

- Run it on a private network, or allow only your own callers at the firewall.
- Do not expose the bid endpoint to the internet.
- Set `metricsToken`, or `/metrics` is open.

Declared callers and an allowlist of DSP destinations are in progress:
[#57](https://github.com/xe-works/xdd-smash-open/issues/57).

## Keep your edge private

Apache 2.0 does not ask you to publish anything. Keep a private copy and pull
updates from here:

```sh
git clone https://github.com/xe-works/xdd-smash-open.git my-smash && cd my-smash
git remote rename origin upstream
git remote add origin git@github.com:<you>/my-smash.git      # your private repository
git push -u origin main

git fetch upstream && git merge upstream/main                # later, to update
```

Write your code in `features/` and leave `core/` alone, and updates merge
cleanly.

## Docs and help

- [docs/framework.md](docs/framework.md): stages, hooks, the context, building features
- [docs/metrics.md](docs/metrics.md): Prometheus metrics
- [CONTRIBUTING.md](CONTRIBUTING.md): how to contribute, and how review works

Questions and bugs: [open an issue](https://github.com/xe-works/xdd-smash-open/issues).

The framework runs without us. If you want a hand with code review, custom
features, deployment or hosting, write to dima@xe.works.

## License

Copyright 2026 xDD Group, UAB.

This project is licensed under the [Apache License, Version 2.0](LICENSE).

Unless otherwise explicitly stated, the license applies to all source code,
feature modules, services, tests, documentation, and other material contained
in this repository.

Additional modules, integrations, managed hosting, implementation services,
code review, and support not contained in this repository may be offered
separately under commercial terms.
