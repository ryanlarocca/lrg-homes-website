/* track.js — visit tracking for people who came in through a letter QR code (/q/<code>).
 *
 * Loaded on every page. It does nothing at all unless this browser has scanned a letter code:
 *   - The letter page (letter.html) sets window.LRG_LETTER = true before loading this file and then calls
 *     LRGT.letter(code). That stores { code, visitor_id, first_seen } in localStorage under 'lrg-letter'.
 *   - Any other page: if 'lrg-letter' exists, sends page_view, link_click, video events, time_on_page and
 *     scroll_depth. If it does not exist, nothing is sent and nothing is stored.
 *
 * Events go to POST /api/scan (our own proxy to Mission Control) in small batches: every few seconds, and on
 * leave with navigator.sendBeacon. Nothing here goes to Google. It never throws, never blocks a navigation,
 * and works without localStorage / sessionStorage (private mode): ids then live for the page load only.
 *
 * ?debug=1 shows a small panel listing every event as it is sent.
 */
(function () {
  'use strict';
  if (window.LRGT) return;

  var KEY = 'lrg-letter';
  var ENDPOINT = '/api/scan';
  var FLUSH_MS = 4000;
  var CODE_RE = /^[A-Za-z0-9]{7}$/;
  var NAME_RE = /^[a-z_]{2,40}$/;
  var MAX_BATCH = 40;               // the proxy forwards at most 50 per post
  var SECTION_SEEN_MS = 2000;       // a section counts as seen after 2 continuous seconds at half
  var debug = /[?&]debug=1(&|$)/.test(location.search);

  var code = null, visitorId = null, sessionId = null, mode = null;
  var queue = [], timer = null, listeners = [];

  function safe(fn) { return function () { try { return fn.apply(this, arguments); } catch (e) { if (debug && window.console) console.warn('[track]', e); } }; }

  function rid() {
    try {
      var a = new Uint8Array(12);
      window.crypto.getRandomValues(a);
      var s = '';
      for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
      return s;
    } catch (e) {
      return Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
  }
  function store() { try { return window.localStorage; } catch (e) { return null; } }
  function readLetter() {
    try {
      var s = store(), v = s && s.getItem(KEY), o = v && JSON.parse(v);
      if (o && typeof o.code === 'string' && CODE_RE.test(o.code)) return o;
    } catch (e) {}
    return null;
  }
  function writeLetter(o) { try { var s = store(); if (s) s.setItem(KEY, JSON.stringify(o)); } catch (e) {} }
  function sessionIdNow() {
    try {
      var s = window.sessionStorage.getItem('lrg-sid');
      if (!s) { s = rid(); window.sessionStorage.setItem('lrg-sid', s); }
      return s;
    } catch (e) { return rid(); }
  }

  // ─── Sending ───────────────────────────────────────────────────────────────
  function post(events, leaving) {
    if (!code || !events.length) return;
    var body = JSON.stringify({
      code: code, visitor_id: visitorId, session_id: sessionId,
      referrer: document.referrer || '', events: events,
    });
    // text/plain keeps the beacon a "simple" request; the proxy parses the JSON from the string.
    var sent = false;
    try { if (navigator.sendBeacon) sent = navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'text/plain;charset=UTF-8' })); } catch (e) {}
    if (!sent) {
      try { fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: body, keepalive: true, credentials: 'same-origin' }).catch(function () {}); } catch (e) {}
    }
    if (debug) events.forEach(function (e) { panelLine(e, leaving); });
  }
  var flush = safe(function (leaving) {
    if (timer) { clearTimeout(timer); timer = null; }
    while (queue.length) post(queue.splice(0, MAX_BATCH), leaving);
  });
  var track = safe(function (event, detail, now) {
    if (!code || typeof event !== 'string' || !NAME_RE.test(event)) return;
    var e = { event: event, path: mode === 'letter' ? '/q/' + code : location.pathname, detail: detail && typeof detail === 'object' ? detail : {}, ts: Date.now() };
    queue.push(e);
    for (var i = 0; i < listeners.length; i++) { try { listeners[i](e); } catch (err) {} }
    if (now) flush(false);
    else if (!timer) timer = setTimeout(function () { timer = null; flush(false); }, FLUSH_MS);
  });

  // ─── Debug panel (?debug=1) ────────────────────────────────────────────────
  var panel = null;
  function panelLine(e, leaving) {
    try {
      if (!panel) {
        panel = document.createElement('div');
        panel.setAttribute('aria-hidden', 'true');
        panel.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:9999;max-width:min(360px,calc(100vw - 16px));max-height:38vh;overflow:auto;background:rgba(40,40,40,.88);color:#ddd;font:11px/1.4 ui-monospace,Menlo,monospace;padding:6px 8px;border-radius:6px;pointer-events:none';
        document.body.appendChild(panel);
      }
      var d = document.createElement('div');
      var t = new Date(e.ts).toTimeString().slice(0, 8);
      d.textContent = t + ' ' + e.event + ' ' + JSON.stringify(e.detail) + (leaving ? ' (beacon)' : '');
      panel.appendChild(d);
      panel.scrollTop = panel.scrollHeight;
    } catch (err) {}
  }

  // ─── Time on page and scroll depth ─────────────────────────────────────────
  var visibleMs = 0, visibleSince = document.visibilityState === 'hidden' ? null : Date.now(), furthest = 0;
  function seconds() { return Math.round((visibleMs + (visibleSince ? Date.now() - visibleSince : 0)) / 1000); }
  var measureScroll = safe(function () {
    var doc = document.documentElement;
    var h = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var seen = (window.scrollY || doc.scrollTop || 0) + window.innerHeight;
    var pct = h > 0 ? Math.min(100, Math.round(seen / h * 100)) : 100;
    if (pct > furthest) furthest = pct;
  });

  // ─── Sections (letter page): seen = half of it (or half the screen) on screen for 2 continuous seconds ──
  var sections = {};   // id → { el, on, since, total, seen }
  var io = null, ticker = null, lastTick = Date.now();
  function qualifies(entry) {
    if (!entry.isIntersecting) return false;
    var r = entry.boundingClientRect, vis = entry.intersectionRect.height, vh = window.innerHeight || 1;
    return (r.height > 0 && vis / r.height >= 0.5) || vis / vh >= 0.5;
  }
  var tick = safe(function () {
    var now = Date.now(), dt = now - lastTick;
    lastTick = now;
    if (document.visibilityState === 'hidden') return;
    Object.keys(sections).forEach(function (id) {
      var s = sections[id];
      if (!s.on) return;
      s.total += dt;
      if (!s.seen && s.since && now - s.since >= SECTION_SEEN_MS) { s.seen = true; track('section_view', { section: id }); }
    });
  });
  var watchSections = safe(function (root) {
    if (!('IntersectionObserver' in window)) return;
    var th = []; for (var i = 0; i <= 20; i++) th.push(i / 20);
    if (!io) {
      io = new IntersectionObserver(function (entries) {
        tick();   // bank time up to this moment before the state changes
        entries.forEach(function (en) {
          var id = en.target.getAttribute('data-section'), s = sections[id];
          if (!s || s.el !== en.target) return;
          var q = qualifies(en);
          if (q && !s.on) s.since = Date.now();
          if (!q) s.since = null;
          s.on = q;
        });
      }, { threshold: th });
      ticker = setInterval(tick, 250);
    }
    (root || document).querySelectorAll('[data-section]').forEach(function (el) {
      var id = el.getAttribute('data-section');
      if (!id || (sections[id] && sections[id].el === el)) return;
      if (sections[id]) io.unobserve(sections[id].el);
      sections[id] = { el: el, on: false, since: null, total: sections[id] ? sections[id].total : 0, seen: sections[id] ? sections[id].seen : false };
      io.observe(el);
    });
  });
  function sectionTimes() {
    var out = {}, any = false;
    Object.keys(sections).forEach(function (id) { var t = Math.round(sections[id].total / 1000); if (t > 0) { out[id] = t; any = true; } });
    return any ? out : null;
  }

  // ─── Leaving: time, scroll, sections in one beacon ─────────────────────────
  var lastLeave = '';
  var leave = safe(function () {
    if (!code) return;
    tick();
    measureScroll();
    var secs = seconds(), st = sectionTimes();
    var sig = secs + '|' + furthest + '|' + JSON.stringify(st);
    if (sig !== lastLeave) {             // hidden + pagehide often fire together: send the totals once
      lastLeave = sig;
      track('time_on_page', { seconds: secs });
      track('scroll_depth', { pct: furthest });
      if (mode === 'letter' && st) track('section_time', { sections: st });
    }
    flush(true);
  });
  document.addEventListener('visibilitychange', safe(function () {
    if (document.visibilityState === 'hidden') {
      if (visibleSince) { visibleMs += Date.now() - visibleSince; visibleSince = null; }
      leave();
    } else {
      visibleSince = Date.now();
      lastTick = Date.now();
      Object.keys(sections).forEach(function (id) { if (sections[id].on) sections[id].since = Date.now(); });   // "continuous" restarts
    }
  }));
  window.addEventListener('pagehide', function () { leave(); });
  // Some browsers drop a beacon sent from pagehide during a same-tab navigation (headless Chromium does);
  // beforeunload and the tap on the link itself come earlier, so the totals are sent from there too.
  window.addEventListener('beforeunload', function () { leave(); });
  var onLeavingTap = safe(function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a || a.target === '_blank' || ev.defaultPrevented) return;
    var href = a.getAttribute('href') || '';
    if (/^(#|tel:|sms:|mailto:|javascript:)/i.test(href)) return;   // tel: / sms: hide the page instead: visibilitychange covers it
    leave();   // bubble phase: the page's own capture-phase link_click is already queued, so it goes in the same beacon
  });
  window.addEventListener('scroll', measureScroll, { passive: true });

  // ─── Videos: through the VT object in video.js, plus any other <video> on the page ─────────────────
  function soundOn(v) { return !v.muted && v.volume > 0; }
  var hookVideo = safe(function (id, v) {
    if (!v || v.__lrgTrack) return;
    v.__lrgTrack = true;
    var started = false, ended = false, marks = {}, sound = null;
    v.addEventListener('play', safe(function () {
      if (ended) { ended = false; track('video_replay', { video: id }); }
      else if (!started) { started = true; track('video_play', { video: id }); }
    }));
    v.addEventListener('playing', safe(function () {
      if (sound === null) { sound = soundOn(v); track('video_sound', { video: id, on: sound }); }
    }));
    v.addEventListener('volumechange', safe(function () {
      if (sound === null) return;                     // not started yet: the first play reports the state
      var now = soundOn(v);
      if (now !== sound) { sound = now; track('video_sound', { video: id, on: now }); }
    }));
    v.addEventListener('timeupdate', safe(function () {
      if (!v.duration || !isFinite(v.duration)) return;
      var p = v.currentTime / v.duration * 100;
      [25, 50, 75].forEach(function (q) { if (p >= q && !marks[q]) { marks[q] = true; track('video_progress', { video: id, pct: q }); } });
    }));
    v.addEventListener('ended', safe(function () { ended = true; track('video_complete', { video: id }); }));
  });
  function videoId(v) {
    var host = v.closest && v.closest('[data-video-id]');
    if (host) return host.getAttribute('data-video-id');
    if (v.getAttribute('data-video-id')) return v.getAttribute('data-video-id');
    var src = v.currentSrc || v.getAttribute('src') || (v.querySelector('source') && v.querySelector('source').getAttribute('src')) || '';
    var base = src.split('?')[0].split('/').pop().replace(/\.[a-z0-9]+$/i, '');
    return base || v.id || 'video';
  }
  var hookVideos = safe(function () {
    window.lrgOnVideo = function (id, el) { hookVideo(id, el); };
    if (window.VT && window.VT.watched) window.VT.watched.forEach(function (p) { hookVideo(p[0], p[1]); });
    document.querySelectorAll('video').forEach(function (v) { hookVideo(videoId(v), v); });
  });

  // ─── Links and buttons (other pages) ───────────────────────────────────────
  var onClick = safe(function (ev) {
    var t = ev.target && ev.target.closest ? ev.target.closest('a, button') : null;
    if (!t) return;
    var href = t.tagName === 'A' ? (t.getAttribute('href') ? t.href : '') : '';
    var text = (t.innerText || t.textContent || t.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    track('link_click', { href: href, text: text }, !!href);   // a link may leave the page: send right away
  });

  // ─── Start ─────────────────────────────────────────────────────────────────
  function begin(c, v) {
    code = c; visitorId = v; sessionId = sessionIdNow();
    measureScroll();
    hookVideos();
    document.addEventListener('click', onLeavingTap, false);
  }

  // Letter page: called by letter.html with the code from the URL.
  var letter = safe(function (c) {
    if (typeof c !== 'string' || !CODE_RE.test(c)) return false;
    c = c.toLowerCase();
    var prev = readLetter();
    var o = { code: c, visitor_id: (prev && prev.visitor_id) || rid(), first_seen: (prev && prev.first_seen) || new Date().toISOString() };
    writeLetter(o);
    mode = 'letter';
    begin(c, o.visitor_id);
    return { previous: prev };
  });
  // Letter page: the code turned out to be unknown — give back the code this browser had before, if any.
  var restore = safe(function (prev) { if (prev && prev.code) writeLetter(prev); });

  function siteStart() {
    if (window.LRG_LETTER) return;   // the letter page starts itself
    var o = readLetter();
    if (!o) return;                  // no letter code in this browser: do nothing at all
    mode = 'site';
    begin(o.code, o.visitor_id || rid());
    track('page_view', { title: document.title.slice(0, 120) });
    document.addEventListener('click', onClick, true);
  }

  window.LRGT = {
    letter: letter,
    restore: restore,
    track: track,
    flush: flush,
    watchSections: watchSections,
    onTrack: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    debug: debug,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', safe(siteStart));
  else safe(siteStart)();
})();
