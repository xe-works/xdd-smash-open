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
or serialized again. The hook is synchronous and does no I/O, so it adds no
wait to the response.

## When there is no trace

- The DSP was not called: a prebid hook stopped the request, or `tmax` ran out.
- The caller did not ask, or the feature is off in the root config.

A trace can still miss parts:

- `response.raw` is `null` when no body was read: 204, non-200, timeout, network error.
- `request.url` has no user, password or query string. No headers.

> [!NOTE]
> A stored response (`ctx._storedResponse`) does not run `on-dsp-response`, so it gives no trace.
