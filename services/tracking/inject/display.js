import { attrEscape } from './escape.js';

// Service-internal: the display/banner injection shape used by tracking.inject().
// Appends a <script> that loads the CDN client and carries the opaque context
// token + the callback endpoint as data-attributes; the client reads them and
// fires the beacon. Full JS runs in the render frame, so no URL-length pressure.
export function injectDisplay(adm, { token, endpointUrl, cdnScriptUrl }) {
  const tag =
    `<script src="${attrEscape(cdnScriptUrl)}"` +
    ` data-smash-ep="${attrEscape(endpointUrl)}"` +
    ` data-smash-ctx="${attrEscape(token)}" async></script>`;
  return adm + tag;
}

// An SDK shows an ad only after its load event, and a script tag in the markup,
// async or not, holds that event until the file arrives: a slow CDN would cost
// the impression. This shape fetches the file after load instead. Pointer
// events that come earlier are kept for it in `smashQ`, with the time the
// markup ran in `smashT`. Everything but the token is the same in every ad.
const BOOT = "!function(w,d,c){var q=[],t=Date.now();['pointerdown','pointerup','click'].forEach(function(n){w.addEventListener(n,function(e){q.length<9&&q.push([Date.now(),e])},!0)});" +
  "function g(){setTimeout(function(){try{var s=d.createElement('script');s.smashQ=q;s.smashT=t;s.src=c.getAttribute('data-src');" +
  "s.setAttribute('data-smash-ep',c.getAttribute('data-ep'));s.setAttribute('data-smash-ctx',c.getAttribute('data-ctx'));" +
  "(d.body||d.documentElement).appendChild(s)}catch(e){}},0)}'complete'===d.readyState?g():w.addEventListener('load',g)}(window,document,document.currentScript)";

export function injectDeferred(adm, { token, endpointUrl, scriptUrl }) {
  return `${adm}<script data-src="${attrEscape(scriptUrl)}" data-ep="${attrEscape(endpointUrl)}" data-ctx="${attrEscape(token)}">${BOOT}</script>`;
}
