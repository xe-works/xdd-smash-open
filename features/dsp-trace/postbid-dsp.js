function safeUrl(url) {
    try {
        const u = new URL(url);
        return `${u.origin}${u.pathname}`;
    } catch {
        return null;
    }
}

export default function dspTrace(ctx) {
    if (!ctx.ext?.dspTrace) return ctx;

    const { dspRequest, dspResponse } = ctx.io;
    // A stored response: the DSP was not called.
    if (!dspRequest) return ctx;

    ctx.report('dspTrace', {
        request: { url: safeUrl(dspRequest.url), raw: dspRequest.serialize() },
        response: { raw: dspResponse?.raw ?? null },
    });

    return ctx;
}
