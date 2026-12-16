# dsp-trace

Returns the DSP request and response exactly as they went over the wire, for
the caller to log (the XE sample logger).

- Stage: `on-dsp-response`, as an observer
- Namespace: `dspTrace`

Off unless the root config allows it: the bid endpoint has no auth, and the
trace hands the DSP exchange to whoever made the call.

```json
{ "dspTrace": { "enabled": true } }
```

Then the caller asks per request with `imp[0].ext.smash.ext.dspTrace = true` and
gets, on a bid and on a no-bid alike:

```json
"ext": { "smash": { "ext": { "dspTrace": {
  "request":  { "url": "https://dsp.example/bid", "raw": "{\"id\":\"r1\",...}" },
  "response": { "status": "ok", "code": null, "raw": "{\"id\":\"r1\",\"seatbid\":[...]}" }
} } } }
```

`request.raw` is the string the client sent, `response.raw` the one it got,
before any hook touched the bids. Both come from `ctx.io`, so nothing is built
or serialized again. `response.raw` is `null` when no body was read: 204,
non-200, timeout, network error. No trace when the DSP was not called.

No headers, and the URL without user, password or query string: adapters put
keys and tokens there.
