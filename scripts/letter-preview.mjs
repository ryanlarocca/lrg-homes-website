// Local preview of the letter page (/q/<code>) without the real back end.
//
//   node scripts/letter-preview.mjs            → http://localhost:4173/q/abc1234
//   PORT=5000 node scripts/letter-preview.mjs
//
// Serves the site like Vercel does here (clean URLs, /q/:code → letter.html) and runs the real api/scan.js,
// pointed at a fake Mission Control inside this process. Fake codes (all made-up data):
//   /q/abc1234  a normal owner: photo, year owned, nearby building
//   /q/nophoto  no photo, no year, no county facts (no table)
//   /q/optout1  already opted out
//   /q/zzzzzzz  unknown code (any other 7-character code too)
//   /q/apidown  Mission Control answers 503
//   /q/apislow  Mission Control never answers in time (the proxy gives up after 4 s)
// Any event name of the shape [a-z_]{2,40} is forwarded (checkback, checkback_contact, …): no list to update here.
// Every event body the proxy forwards is printed and kept at GET /__events (DELETE /__events clears it).
// Posts to /api/submit-lead are answered here and kept at GET /__leads. Add ?debug=1 to the page for its event panel.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4173);
const QUIET = !!process.env.QUIET;
const require = createRequire(import.meta.url);

const BASE = {
  ok: true, version: 'B', test: true, opted_out: false,
  call_number: '+16506803671', call_display: '(650) 680-3671', text_number: '+16506803671',
  video: { id: 'letter-jan27', src: '/assets/videos/got-a-letter-safe.mp4?v=2', src_small: null,
           poster: '/assets/images/got-a-letter-poster.jpg', label: 'About 1 minute' },
  nearby: null,
};
const OWNERS = {
  abc1234: { ...BASE, code: 'abc1234',
    property: { address: '123 Main St', city: 'San Jose', state: 'CA', zip: '95112' },
    owned_since: 1998, units: 4, has_photo: true,
    facts: { lot_sqft: 6250, building_sqft: 3480, year_built: 1962, units: 4, stories: null },   // stories blank: its row is hidden
    text_body: 'Hi Ryan, I got your letter about 123 Main St.',
    nearby: { title: '6 units in Sunnyvale', line: 'Bought in 2025, as is, tenants in place.', photo: '/assets/images/stories/limewood/exterior.jpg' } },
  nophoto: { ...BASE, code: 'nophoto', version: 'A', test: false,
    property: { address: '456 Oak Ave', city: 'Santa Clara', state: 'CA', zip: '95050' },
    owned_since: null, units: null, has_photo: false,
    text_body: 'Hi Ryan, I got your letter about 456 Oak Ave.' },
  optout1: { ...BASE, code: 'optout1', opted_out: true,
    property: { address: '789 Elm St', city: 'Campbell', state: 'CA', zip: '95008' },
    owned_since: 2004, units: 3, has_photo: false,
    text_body: 'Hi Ryan, I got your letter about 789 Elm St.' },
};
const PHOTO = path.join(ROOT, 'assets/images/stories/limewood/exterior.jpg');

const events = [];
const leads = [];

// ─── Fake Mission Control ────────────────────────────────────────────────────
const mc = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    const code = u.searchParams.get('code') || '';
    if (req.headers['x-website-secret'] !== 'preview-secret') { res.writeHead(401); return res.end('{"ok":false}'); }
    if (code === 'apidown') { res.writeHead(503); return res.end('{"ok":false}'); }
    if (code === 'apislow') return setTimeout(() => { try { res.end('{}'); } catch (e) {} }, 8000);
    if (u.pathname === '/api/scan/page') {
      const o = OWNERS[code];
      if (!o) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"ok":false}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(o));
    }
    if (u.pathname === '/api/scan/photo') {
      if (!OWNERS[code] || !OWNERS[code].has_photo) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(fs.readFileSync(PHOTO));
    }
    if (u.pathname === '/api/scan/event' && req.method === 'POST') {
      let j = null; try { j = JSON.parse(body); } catch (e) {}
      if (j) {
        events.push(j);
        if (!QUIET) for (const e of j.events) console.log(`[event] ${j.code} ${e.event} ${JSON.stringify(e.detail)}`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    res.writeHead(404); res.end();
  });
});

// ─── The site ────────────────────────────────────────────────────────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.vtt': 'text/vtt', '.xml': 'application/xml', '.txt': 'text/plain', '.ico': 'image/x-icon' };

function sendFile(req, res, file) {
  const stat = fs.statSync(file);
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  if (range && type === 'video/mp4') {           // video needs byte ranges (Safari above all)
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : stat.size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function resolveStatic(p) {
  if (/^\/q\/[^/]+$/i.test(p) || p === '/letter') return { file: path.join(ROOT, 'letter.html'), robots: true };
  if (p === '/') return { file: path.join(ROOT, 'index.html') };
  const safe = path.normalize(decodeURIComponent(p)).replace(/^(\.\.[/\\])+/, '');
  if (/^\/(node_modules|logs|api|scripts|lib)\b/.test(safe) || /\/\./.test(safe)) return null;
  const f = path.join(ROOT, safe);
  if (!f.startsWith(ROOT)) return null;
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return { file: f };
  if (fs.existsSync(f + '.html')) return { file: f + '.html' };          // cleanUrls
  return null;
}

// Vercel-style req/res around the real api/scan.js.
const scan = require(path.join(ROOT, 'api/scan.js'));
function vercelRes(res) {
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); return res; };
  res.send = (b) => { res.end(b); return res; };
  return res;
}

const site = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  let raw = [];
  req.on('data', (c) => raw.push(c));
  req.on('end', async () => {
    const buf = Buffer.concat(raw).toString('utf8');
    try {
      if (u.pathname === '/__events') {
        if (req.method === 'DELETE') events.length = 0;
        res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(events));
      }
      if (u.pathname === '/__leads') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(leads)); }
      if (u.pathname === '/api/scan') {
        const type = String(req.headers['content-type'] || '');
        let body = buf;
        if (/application\/json/.test(type)) { try { body = JSON.parse(buf); } catch (e) { body = buf; } }
        req.query = Object.fromEntries(u.searchParams);
        req.body = body;
        // A made-up client IP per request so repeated test loads don't hit the proxy's per-IP limit.
        if (!req.headers['x-forwarded-for']) req.headers['x-forwarded-for'] = '10.0.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);
        Object.assign(req.headers, { 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'CA', 'x-vercel-ip-city': 'San%20Jos%C3%A9' });
        return await scan(req, vercelRes(res));
      }
      if (u.pathname === '/api/submit-lead') {
        try { leads.push(JSON.parse(buf)); } catch (e) {}
        if (!QUIET) console.log('[lead]', buf);
        res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"success":true}');
      }
      if (u.pathname === '/api/video-event') { res.writeHead(204); return res.end(); }
      if (/\.html$/.test(u.pathname) && u.pathname !== '/letter.html') {   // cleanUrls: /x.html → /x
        res.writeHead(308, { Location: u.pathname.replace(/\.html$/, '') + u.search }); return res.end();
      }
      const r = resolveStatic(u.pathname);
      if (!r) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      if (r.robots) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      return sendFile(req, res, r.file);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
});

mc.listen(0, '127.0.0.1', () => {
  process.env.MISSION_CONTROL_URL = `http://127.0.0.1:${mc.address().port}`;
  process.env.WEBSITE_FORM_SECRET = 'preview-secret';
  site.listen(PORT, () => {
    console.log(`Letter page preview: http://localhost:${PORT}/q/abc1234  (also nophoto, optout1, zzzzzzz, apidown, apislow; add ?debug=1)`);
  });
});
