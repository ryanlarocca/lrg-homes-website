/**
 * api/scan.js
 * Thin proxy between the letter page (/q/<code>) and Mission Control, which owns the letter data.
 *
 *   GET  /api/scan?code=abc1234          → Mission Control GET /api/scan/page   (JSON, no-store)
 *   GET  /api/scan?photo=1&code=abc1234  → Mission Control GET /api/scan/photo  (JPEG, cached a day)
 *   POST /api/scan                       → Mission Control POST /api/scan/event (always 204)
 *
 * Same hand-off as api/submit-lead.js: the Mission Control base URL below is the one that file uses, and every
 * request carries x-website-secret = WEBSITE_FORM_SECRET. MISSION_CONTROL_URL overrides the base (local testing).
 * The POST side never throws and always answers 204, like api/video-event.js (same bot filter on the user-agent).
 */

const MC_BASE = 'https://mission-control-three-chi.vercel.app'; // same as api/submit-lead.js
const TIMEOUT_MS = 4000;
const CODE_RE = /^[A-Za-z0-9]{7}$/;
const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pingdom|monitor|preview|curl|wget|python|node-fetch|axios|go-http/i;
// Shape check only: Mission Control accepts any event name of this shape, so a new event needs no change here.
const EVENT_RE = /^[a-z_]{2,40}$/;
const MAX_EVENTS = 50;

// ─── Best-effort rate limit (per warm instance, per IP, per minute) ──────────
const LIMITS = { lookup: 30, event: 300 };
const hits = new Map();
function limited(ip, kind) {
  const now = Date.now();
  const key = kind + '|' + ip;
  let h = hits.get(key);
  if (!h || now - h.start > 60000) { h = { start: now, n: 0 }; hits.set(key, h); }
  h.n += 1;
  if (hits.size > 5000) { for (const [k, v] of hits) if (now - v.start > 60000) hits.delete(k); }
  return h.n > LIMITS[kind];
}
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || String(req.headers['x-real-ip'] || '') || 'unknown';
}

function base() {
  return (process.env.MISSION_CONTROL_URL || MC_BASE).replace(/\/+$/, '');
}
function secret() {
  return (process.env.WEBSITE_FORM_SECRET || '').trim();
}

async function upstream(path, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const headers = Object.assign({ 'x-website-secret': secret() }, (init && init.headers) || {});
    const res = await fetch(base() + path, Object.assign({}, init, { headers, signal: ctrl.signal }));
    // Read the body inside the timeout too.
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, type: res.headers.get('content-type') || '', buf };
  } finally {
    clearTimeout(timer);
  }
}

function decode(v) {
  const s = String(v || '');
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

function cleanEvent(e) {
  if (!e || typeof e !== 'object' || typeof e.event !== 'string' || !EVENT_RE.test(e.event)) return null;
  let detail = e.detail && typeof e.detail === 'object' && !Array.isArray(e.detail) ? e.detail : {};
  // 3,800: the letter form (name, contact, building, a 1,000-character box …) fits; Mission Control caps at 4 KB.
  try { if (JSON.stringify(detail).length > 3800) detail = { truncated: true }; } catch (err) { detail = {}; }
  const ts = Number(e.ts);
  return {
    event: e.event,
    path: typeof e.path === 'string' ? e.path.slice(0, 300) : '',
    detail,
    ts: Number.isFinite(ts) ? ts : Date.now(),
  };
}

// ─── GET: page data / photo ──────────────────────────────────────────────────
async function handleGet(req, res) {
  const q = req.query || {};
  const code = typeof q.code === 'string' ? q.code : '';
  const photo = q.photo === '1' || q.photo === 'true';

  if (!CODE_RE.test(code)) {
    res.setHeader('Cache-Control', 'no-store');
    return photo ? res.status(404).end() : res.status(404).json({ ok: false });
  }
  if (limited(clientIp(req), 'lookup')) {
    res.setHeader('Cache-Control', 'no-store');
    return photo ? res.status(429).end() : res.status(429).json({ ok: false, error: 'rate limited' });
  }
  const lc = code.toLowerCase();

  if (photo) {
    try {
      const r = await upstream('/api/scan/photo?code=' + encodeURIComponent(lc), { method: 'GET' });
      if (r.status !== 200 || !/^image\//.test(r.type) || !r.buf.length) return res.status(404).end();
      res.setHeader('Content-Type', r.type);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.status(200).send(r.buf);
    } catch (err) {
      console.error('[scan] photo', err && err.message);
      return res.status(404).end();
    }
  }

  res.setHeader('Cache-Control', 'no-store');
  try {
    const r = await upstream('/api/scan/page?code=' + encodeURIComponent(lc), { method: 'GET' });
    if (r.status === 404) return res.status(404).json({ ok: false });
    if (r.status !== 200) return res.status(502).json({ ok: false, error: 'upstream ' + r.status });
    let json;
    try { json = JSON.parse(r.buf.toString('utf8')); } catch (e) { return res.status(502).json({ ok: false, error: 'bad upstream json' }); }
    return res.status(200).json(json);
  } catch (err) {
    const why = err && err.name === 'AbortError' ? 'timeout' : 'unreachable';
    console.error('[scan] page', why, err && err.message);
    return res.status(502).json({ ok: false, error: why });
  }
}

// ─── POST: events ────────────────────────────────────────────────────────────
async function handlePost(req, res) {
  try {
    const ua = String(req.headers['user-agent'] || '');
    if (!ua || BOT_RE.test(ua)) return res.status(204).end();
    if (limited(clientIp(req), 'event')) return res.status(204).end();

    let b = req.body;
    if (Buffer.isBuffer(b)) b = b.toString('utf8');
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
    if (!b || typeof b !== 'object') return res.status(204).end();
    if (typeof b.code !== 'string' || !CODE_RE.test(b.code)) return res.status(204).end();

    const events = (Array.isArray(b.events) ? b.events : []).slice(0, MAX_EVENTS).map(cleanEvent).filter(Boolean);
    if (!events.length) return res.status(204).end();

    const body = {
      code: b.code.toLowerCase(),
      visitor_id: typeof b.visitor_id === 'string' ? b.visitor_id.slice(0, 64) : null,
      session_id: typeof b.session_id === 'string' ? b.session_id.slice(0, 64) : null,
      referrer: typeof b.referrer === 'string' ? b.referrer.slice(0, 500) : '',
      events,
      user_agent: ua.slice(0, 400),
      geo: {
        country: decode(req.headers['x-vercel-ip-country']).slice(0, 8) || null,
        region: decode(req.headers['x-vercel-ip-country-region']).slice(0, 16) || null,
        city: decode(req.headers['x-vercel-ip-city']).slice(0, 80) || null,
      },
    };

    const r = await upstream('/api/scan/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (r.status >= 300) console.error('[scan] event upstream', r.status, r.buf.toString('utf8').slice(0, 200));
  } catch (err) {
    console.error('[scan] event', err && err.message);
  }
  return res.status(204).end();
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET' || req.method === 'HEAD') return await handleGet(req, res);
    if (req.method === 'POST') return await handlePost(req, res);
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).end();
  } catch (err) {
    console.error('[scan]', err && err.message);
    try { if (req.method === 'POST') return res.status(204).end(); return res.status(502).json({ ok: false, error: 'proxy' }); } catch (e) { /* already sent */ }
  }
};
