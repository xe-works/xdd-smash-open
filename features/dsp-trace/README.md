# dsp-trace

Returns the DSP request and response exactly as they went over the wire, for
the caller to log (the XE sample logger).

- Stage: `on-dsp-response`, as an observer in the `finalize` phase (after the other observers)
- Namespace: `dspTrace`

Off unless the root config allows it: the bid endpoint has no auth, and the
trace hands the DSP exchange to whoever made the call.

```json
{ "dspTrace": { "enabled": true } }
```

Then the caller asks per request with `imp[0].ext.smash.ext.dspTrace = true` and
gets, on a bid and on a no-bid alike:

```json
"ext": { "smash": {
  "dsp": { "latency": 42, "status": "ok", "code": 200 },
  "ext": { "dspTrace": {
    "request":  { "url": "https://dsp.example/bid", "raw": "{\"id\":\"r1\",...}" },
    "response": { "raw": "{\"id\":\"r1\",\"seatbid\":[...]}" }
  } }
} }
```

`request.raw` is the string the client sent, `response.raw` the one it got,
before any hook touched the bids. Both come from `ctx.io`, so nothing is built
or serialized again. The hook is synchronous and does no I/O, so it adds no
wait to the response.

The trace has no status or code: the outcome of the call is in `ext.smash.dsp`
(`ok` only when the DSP bid, `no-bid` on a 204 or a 200 without bids). A bid a
hook dropped later stays `ok`.

## When there is no trace

- The DSP was not called: a prebid hook stopped the request, or `tmax` ran out.
- The caller did not ask, or the feature is off in the root config.

A trace can still miss parts:

- `response.raw` is `null` when the DSP sent no body (204) or no response came (timeout, connection error). On any other HTTP status it holds the body.
- `request.url` has no user, password or query string. No headers.

> [!NOTE]
> A stored response (`ctx._storedResponse`) does not run `on-dsp-response`, so it gives no trace.
