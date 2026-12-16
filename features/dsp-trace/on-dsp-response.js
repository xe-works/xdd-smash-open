function safeUrl(url) {
    try {
        const u = new URL(url);
        return `${u.origin}${u.pathname}`;
    } catch {
        return null;
    }
}

export default function dspTrace(ctx) {
    if (ctx.ext?.dspTrace !== true) return ctx;

    const { status, code } = ctx.meta.dsp;
    const { dspRequest, dspResponse } = ctx.io;

    ctx.report('dspTrace', {
        request: { url: safeUrl(dspRequest.url), raw: dspRequest.serialize() },
        response: { status, code, raw: dspResponse?.raw ?? null },
    });

    return ctx;
}
