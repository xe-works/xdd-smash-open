(function () {
  'use strict';
  try {
    var me = document.currentScript, ep = me && me.getAttribute('data-smash-ep'), tok = me && me.getAttribute('data-smash-ctx'), early = (me && me.smashQ) || [];
    if (!ep || !tok) return;
    var w = window, d = document, t0 = (me && me.smashT) || Date.now(), MAX_CLICKS = 5, MAX_FOCUS = 3, TOUCH_MS = 2000;
    var clicks = 0, focuses = 0, clickAt = 0, last = null, touches = 0, shownAt = null, seenAt = null, ratio = null, raw = null, waits = null, best = 0, onAt = null, onMs = 0, ended = false, active = d.activeElement, viewTimer = null;

    function safe(f) { try { var v = f(); return v === undefined ? null : v; } catch (e) { return null; } }
    function send(e, s, data) {
      var body = JSON.stringify({ v: 1, t: tok, e: e, s: s, d: data });
      if (safe(function () { return navigator.sendBeacon && navigator.sendBeacon(ep, body); })) return;
      safe(function () { fetch(ep, { method: 'POST', mode: 'no-cors', keepalive: true, credentials: 'omit', body: body }).catch(function () {}); });
    }
    function find(name) {
      var x = w;
      for (var i = 0; i < 6; i++) {
        var hit = safe(function () { return x[name]; });
        if (hit) return hit;
        var p = safe(function () { return x.parent; });
        if (!p || p === x) return null;
        x = p;
      }
      return null;
    }
    function since(at, now) { return at ? now - at : undefined; }
    function inFrame() { return safe(function () { return d.activeElement.tagName === 'IFRAME'; }) === true; }

    // Position is kept in percent of the ad: enough to see taps that always hit
    // one spot, useless for anything else.
    function pct(v, all) { return all > 0 && typeof v === 'number' ? Math.round(1000 * v / all) / 10 : undefined; }
    function touch(e, at) {
      if (e.type === 'pointerdown') {
        touches++;
        last = { at: at || Date.now(), trusted: e.isTrusted === true, kind: e.pointerType || undefined, x: pct(e.clientX, w.innerWidth), y: pct(e.clientY, w.innerHeight), sx: e.clientX, sy: e.clientY };
      } else if (last && e.type === 'pointercancel') last.cancel = true;
      else if (last && e.type === 'pointerup') { last.hold = (at || Date.now()) - last.at; last.moved = Math.round(Math.abs(e.clientX - last.sx) + Math.abs(e.clientY - last.sy)); }
    }

    // `how` is what was noticed, the touch is the evidence that goes with it.
    function click(how, trusted) {
      var now = Date.now();
      if (clicks >= MAX_CLICKS || (clickAt && now - clickAt < 300)) return;
      clickAt = now;
      clicks++;
      send('click', clicks, {
        how: how, trusted: trusted, ms: now - t0, sinceShown: since(shownAt, now), sinceSeen: since(seenAt, now), ratio: ratio === null ? undefined : ratio, vis: d.visibilityState,
        touch: last ? { ago: now - last.at, trusted: last.trusted, kind: last.kind, x: last.x, y: last.y, hold: last.hold, moved: last.moved } : undefined
      });
    }

    function wrap(o, n, how) {
      safe(function () {
        var f = o && o[n];
        if (typeof f !== 'function' || f.smash) return;
        var g = function () { safe(function () { click(how); }); return f.apply(this, arguments); };
        g.smash = 1;
        o[n] = g;
      });
    }

    function onClick(e) {
      var n = e.target;
      while (n && n.tagName !== 'A' && n.tagName !== 'AREA') n = n.parentNode;
      if (!n || !n.href || /^(javascript:|#)/i.test(n.getAttribute('href') || '')) return;
      setTimeout(function () { if (!e.defaultPrevented) click('link', e.isTrusted === true); }, 0);
    }

    // A frame inside the ad took the focus. A tap in it does that, and so does
    // a script with no tap at all, and from here the two look the same: a touch
    // inside a frame of another origin never reaches this document. So it is
    // reported as what it is and never as a click.
    function onFocusMove() {
      setTimeout(function () {
        var a = d.activeElement, now = Date.now();
        if (a && a !== active && a.tagName === 'IFRAME' && focuses < MAX_FOCUS) {
          focuses++;
          send('focus', focuses, { ms: now - t0, sinceShown: since(shownAt, now), touchAgo: last ? now - last.at : undefined, vis: d.visibilityState });
        }
        active = a;
      }, 0);
    }

    // The ad set off for another page, or went out of sight, right after a touch
    // in this document and nothing else told why: it opened its page in a way
    // not seen here. A guess, and named as one. A touch that turned into a
    // scroll is no tap.
    function leave() {
      if (last && !last.cancel && Date.now() - last.at < TOUCH_MS && !(clickAt >= last.at)) click('leave');
    }

    // Mediation loads banners ahead in a box of no size, and the SDK calls them
    // viewable all the same. That is not a show until there is a box to see.
    function noBox() { return w.innerWidth <= 1 || w.innerHeight <= 1; }

    function shown(via) {
      if (shownAt) return;
      if (noBox()) { waits = via; return; }
      shownAt = Date.now();
      send('show', 1, { via: via, ms: shownAt - t0, w: w.innerWidth, h: w.innerHeight });
      if (raw !== null) seen(raw);
    }
    function seen(r) {
      if (noBox()) r = 0;
      ratio = Math.round(r * 100);
      best = Math.max(best, ratio);
      if (r >= 0.5) { if (!onAt) onAt = Date.now(); } else if (onAt) { onMs += Date.now() - onAt; onAt = null; }
      if (r < 0.5) { clearTimeout(viewTimer); viewTimer = null; return; }
      if (seenAt || viewTimer) return;
      viewTimer = setTimeout(function () { seenAt = Date.now(); send('view', 1, { ms: seenAt - t0, sinceShown: since(shownAt, seenAt), ratio: ratio }); }, 1000);
    }

    function end(why) {
      if (ended) return;
      ended = true;
      var now = Date.now();
      send('end', 1, { why: why, ms: now - t0, sinceShown: since(shownAt, now), onMs: onMs + (onAt ? now - onAt : 0), best: best, clicks: clicks, touches: touches, touchAgo: last ? now - last.at : undefined, focus: inFrame() });
    }

    var m = find('mraid');
    if (m) {
      wrap(m, 'open', 'mraid');
      if (safe(function () { return m.isViewable(); }) === true) shown('mraid');
      safe(function () { m.addEventListener('viewableChange', function (on) { if (on) shown('mraid'); else leave(); }); });
      // Some SDKs report 100% for an ad that is loaded and not on screen yet.
      safe(function () {
        m.addEventListener('exposureChange', function (p) {
          var on = safe(function () { return m.isViewable(); }) === true;
          raw = p / 100;
          if (on && p > 0) shown('mraid');
          seen(on ? raw : 0);
        });
      });
      safe(function () { m.addEventListener('stateChange', function (s) { if (s === 'hidden') end('closed'); }); });
    }
    wrap(w, 'open', 'window');
    if (typeof w.IntersectionObserver === 'function') {
      safe(function () {
        new w.IntersectionObserver(function (list) {
          var r = list[list.length - 1].intersectionRatio;
          raw = r;
          if (m && !shownAt) return;
          if (r > 0) shown('io');
          seen(r);
        }, { threshold: [0, 0.5, 1] }).observe(d.body || d.documentElement);
      });
    } else if (!m) shown('load');

    send('load', 1, { mraid: !!m, w: w.innerWidth, h: w.innerHeight, vis: d.visibilityState });

    early.forEach(function (q) { if (q[1].type === 'click') onClick(q[1]); else touch(q[1], q[0]); });
    ['pointerdown', 'pointerup', 'pointercancel'].forEach(function (n) { w.addEventListener(n, function (e) { touch(e); }, true); });
    w.addEventListener('click', onClick, true);
    w.addEventListener('blur', onFocusMove);
    w.addEventListener('resize', function () { if (waits && !shownAt) shown(waits); if (shownAt && raw !== null) seen(raw); });
    d.addEventListener('visibilitychange', function () { if (d.visibilityState === 'hidden') { leave(); if (shownAt || waits) end('hidden'); } });
    // An in-app browser opens over the ad, which hears no more than this. Later
    // by a turn, so that a click on a link is named first.
    w.addEventListener('beforeunload', function () { setTimeout(leave, 0); });
    w.addEventListener('pagehide', function () { leave(); end('pagehide'); });
  } catch (e) { /* the ad comes first */ }
})();
