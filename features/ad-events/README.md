# ad-events

Reports what happened to a served banner: it loaded, was shown, was in view, was clicked, ended. Each event goes to Prometheus and to any handler you subscribe. Nothing is stored and nothing is blocked.

- Stage: `postbid-ssp`
- Namespace: `adEvents`
- Needs: service `tracking`, contract version 2
- Formats: banner (HTML markup). Video and native are left untouched.

```json
{
  "tracking": { "enabled": true, "endpointUrl": "https://smash.example/t", "keyring": { "1": "<base64 key>" } },
  "adEvents": { "enabled": true, "scriptUrl": "https://cdn.example/events.<hash>.js", "share": 0.1, "targets": [{}] }
}
```

| Key | Meaning |
|---|---|
| `scriptUrl` | Where you host `client/events.js`. Plain ES5, no build step. Put a hash in the name and cache it forever |
| `share` | Part of the banners that get the script, 0 to 1. Default 1 |
| `targets` | Same format as other features. Default: everyone |
| `contextFields` | What goes into the token, see `CONTEXT_FIELDS` in `core/BidContext.js`. `client` and `dspEndpoint` are always added |

A request with `regs.coppa = 1` never gets the script.

## How it gets into the ad

A short inline loader is appended to the markup. It fetches the script only after the ad's `load` event, so a slow CDN cannot hold the impression back. Touches that happen before the script arrives are kept for it. Every error is swallowed, and an event is sent with `sendBeacon`, so a click never waits for it.

The script reads nothing but its own document. It does not touch other scripts in the ad or their requests.

## Events

Declared in [`events.js`](events.js). The tracking service passes only these fields, of these types. Times are milliseconds; `ms` counts from the moment the markup ran.

| Event | When | Fields |
|---|---|---|
| `load` | The script ran inside the ad | `mraid`, `w`, `h`, `vis` |
| `show` | The ad has a size and is on screen | `via` (`mraid`, `io`, `load`), `ms`, `w`, `h` |
| `view` | Half of it stayed in view for one second | `ms`, `sinceShown`, `ratio` |
| `focus` | A frame inside the ad took the focus | `ms`, `sinceShown`, `touchAgo`, `vis` |
| `click` | See below | `how`, `trusted`, `ms`, `sinceShown`, `sinceSeen`, `ratio`, `vis`, `touch` |
| `end` | The ad was hidden, unloaded or closed | `why` (`hidden`, `pagehide`, `closed`), `ms`, `sinceShown`, `onMs`, `best`, `clicks`, `touches`, `touchAgo`, `focus` |

`load` is not `show`. Mediation loads banners ahead, often in a box of no size; a show is reported only once there is a box to see.

### What counts as a click

| `how` | What was noticed |
|---|---|
| `link` | A click on a link in the ad's own document. `trusted: false` means a script made it |
| `mraid` | The ad called `mraid.open` |
| `window` | The ad called `window.open` |
| `leave` | The page was hidden or unloaded within 2 seconds of a touch and nothing above explained it. A guess, and named as one |

`touch` is the last touch seen in the ad's own document: `ago`, `trusted`, `kind`, position `x` and `y` in percent of the ad, `hold`, `moved`. A click without `touch` had none, for example `mraid.open` called from a timer.

At most 5 clicks are sent per ad, and never two within 300 ms.

### Why `focus` is not a click

When the ad holds a frame from another origin, a tap inside that frame never reaches the outer document. All the outer document can see is that the frame took the focus. A frame also takes the focus with no tap at all: a script can do it, and so can an automated browser. From outside the two cases look the same.

So a focus is reported as `focus`, with `touchAgo` when a touch was seen shortly before, and it is counted apart from clicks. Adding it to clicks counts taps that never happened.

## What this feature does not see or do

- **A tap inside a frame of another origin.** It shows up as `focus` at most. Only the script that runs inside that frame can count it.
- **Who opened the ad.** A creative scanner or a bot runs the script the same way a phone does. Telling them apart needs the sender's address and is left to a handler.
- **Repeats.** One served ad can be opened more than once, and each opening reports its own events. Counting each ad once needs storage shared between processes, which is outside what smash keeps. Extend the feature, or do it in a handler, if you need it.

## Metrics

| Metric | Type | Labels |
|---|---|---|
| `smash_ad_events_total` | counter | `client`, `endpoint_id`, `event` (`load`, `show`, `view`, `focus`, `end`) |
| `smash_ad_clicks_total` | counter | `client`, `endpoint_id`, `how`, `touch` (`yes`, `no`) |
| `smash_ad_click_delay_milliseconds` | histogram | `client`, `endpoint_id` |

`touch="yes"` means a trusted touch in the ad's document no more than 2 seconds before the click.

```promql
# CTR on clicks that came with a touch
sum(rate(smash_ad_clicks_total{touch="yes"}[1h])) / sum(rate(smash_ad_events_total{event="show"}[1h]))

# Focus without a click, per show: high values point at automated openings
sum(rate(smash_ad_events_total{event="focus"}[1h])) / sum(rate(smash_ad_events_total{event="show"}[1h]))
```

## Your own handler

```js
// features/my-sink/index.js
export function register(registry, services) {
  const tracking = services.require('tracking', { version: 2, methods: ['on'] }, 'my-sink');
  tracking.on('click', ({ event, seq, data, context, meta }) => {
    // data: the fields above. context: what went into the token. meta: { at, ua }.
  });
}
```

`on('*', handler)` receives every event. A handler that throws does not affect the others or the response.
