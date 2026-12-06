// End-to-end check of the letter page against the local preview (scripts/letter-preview.mjs must be running).
//
//   node scripts/letter-preview.mjs &      (QUIET=1 to silence the event log)
//   node scripts/letter-check.cjs          → prints PASS/FAIL per check, saves phone screenshots to docs/letter-preview/
//
// Uses the preinstalled Playwright Chromium. The Google tag script is replaced by an empty stub (and every request
// to a Google host is recorded) so the check can prove no Google request carries the letter code.

const { chromium, devices } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.BASE || 'http://localhost:4173';
const OUT = path.join(__dirname, '..', 'docs', 'letter-preview');
const SHOTS = !process.env.NO_SHOTS;
fs.mkdirSync(OUT, { recursive: true });

const IPHONE_UA = devices['iPhone 13'].userAgent;
const ANDROID_UA = devices['Pixel 5'].userAgent;
let fails = 0;
function check(name, ok, extra) {
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra !== undefined && !ok ? '  → ' + JSON.stringify(extra).slice(0, 400) : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function events() { return (await (await fetch(BASE + '/__events')).json()).flatMap((b) => b.events.map((e) => ({ ...e, body: b }))); }
async function clear() { await fetch(BASE + '/__events', { method: 'DELETE' }); }
const names = (evs) => evs.map((e) => e.event);

const googleHits = [];
async function newPhone(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: opts.ua || IPHONE_UA, ...(opts.ctx || {}),
  });
  await ctx.route(/google|gstatic|doubleclick/, async (route) => {
    const r = route.request();
    googleHits.push({ url: r.url(), headers: await r.allHeaders(), post: r.postData() || '' });
    if (/googletagmanager\.com\/gtag\/js/.test(r.url())) return route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* stub */' });
    if (/fonts\.(googleapis|gstatic)/.test(r.url())) return route.continue().catch(() => {});
    return route.fulfill({ status: 204, body: '' });
  });
  if (opts.init) await ctx.addInitScript(opts.init);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|net::ERR_FAILED|fonts\./.test(m.text())) page.errors.push(m.text()); });
  page.on('pageerror', (e) => page.errors.push(String(e)));
  return { ctx, page };
}
async function noHScroll(page) { return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth); }
async function shot(page, name, full) { if (SHOTS) await page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: !!full }); }
async function hide(page) {   // what a phone does when it switches to the dialer / messages / home screen
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

(async () => {
  const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});

  // ── 1. Normal owner ──────────────────────────────────────────────────────
  const leadsBefore = (await (await fetch(BASE + '/__leads')).json()).length;
  await clear();
  let { ctx, page } = await newPhone(browser);
  await page.goto(BASE + '/q/abc1234?look=daylight');
  await page.waitForSelector('#photo:not([hidden])');
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 400) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); });   // load lazy images for the full-page shot
  await sleep(400);
  await shot(page, '01-owner-top');
  await shot(page, '02-owner-full', true);
  check('owner: headline', (await page.textContent('#headline')) === "Hi, I'm Ryan. I wrote to you about this building.");
  check('owner: year sentence', (await page.textContent('#intro')).startsWith("You've owned it since 1998. Here's a one-minute video"));
  check('owner: photo label', (await page.textContent('#photoStreet')) === '123 Main St' && (await page.textContent('#photoCity')) === 'San Jose, CA 95112');
  check('owner: photo loaded', await page.evaluate(() => document.getElementById('photoImg').naturalWidth > 0));
  check('owner: street view tag', (await page.textContent('#photoSrc')) === 'From Google Street View');
  check('owner: address block hidden', await page.evaluate(() => document.getElementById('addr').hidden));
  check('owner: tel link', (await page.getAttribute('#callBtn', 'href')) === 'tel:+16506803671');
  check('owner: iOS sms link', (await page.getAttribute('#textBtn', 'href')) === 'sms:+16506803671&body=Hi%20Ryan%2C%20I%20got%20your%20letter%20about%20123%20Main%20St.');
  check('owner: number under buttons', (await page.textContent('#ctaNum')) === '(650) 680-3671');
  check('owner: nearby shown', !(await page.evaluate(() => document.getElementById('sNearby').hidden)));
  check('owner: two reviews', (await page.$$('#revList .review')).length === 2);
  check('owner: no privacy link', (await page.$$('#legal a')).length === 0);
  check('owner: no horizontal scroll', await noHScroll(page));
  check('owner: robots meta', (await page.getAttribute('meta[name=robots]', 'content')) === 'noindex, nofollow');
  check('owner: video slot has data video', (await page.getAttribute('#video', 'data-video')) === '/assets/videos/got-a-letter-safe.mp4?v=2');
  check('owner: no captions track', (await page.$$('track')).length === 0);
  await sleep(500);
  let ev = await events();
  check('scan sent once', names(ev).filter((n) => n === 'scan').length === 1, names(ev));
  const scan = ev.find((e) => e.event === 'scan');
  check('scan body shape', scan && scan.body.code === 'abc1234' && /^[0-9a-f]{24}$/.test(scan.body.visitor_id) && scan.body.session_id && scan.path === '/q/abc1234' && typeof scan.ts === 'number', scan && scan.body);
  check('proxy added geo + ua', scan && scan.body.geo && scan.body.geo.city === 'San José' && /iPhone/.test(scan.body.user_agent), scan && scan.body.geo);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('lrg-letter')));
  check('lrg-letter stored', stored && stored.code === 'abc1234' && stored.visitor_id === scan.body.visitor_id && stored.first_seen, stored);

  // Video: tap, plays inline, progress / complete / replay / sound.
  await page.click('#video');
  await page.waitForSelector('#sVideo video');
  await page.waitForFunction(() => { const v = document.querySelector('#sVideo video'); return v && !v.paused && v.currentTime > 0.2; }, null, { timeout: 15000 }).catch(() => {});
  check('video: playing inline', await page.evaluate(() => { const v = document.querySelector('#sVideo video'); return !!v && !v.paused && v.playsInline; }));
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.muted = true; });
  await sleep(200);
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.muted = false; v.volume = 0.5; });
  await sleep(200);
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.volume = 0.7; });   // still "on": no event
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration * 0.3; });
  await sleep(700);
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration * 0.55; });
  await sleep(700);
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration * 0.8; });
  await sleep(700);
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration - 0.3; });
  await page.waitForFunction(() => document.querySelector('#sVideo video').ended, null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => document.querySelector('#sVideo video').play());
  await sleep(600);
  await shot(page, '03-video-playing');
  await page.evaluate(() => document.querySelector('#sVideo video').pause());

  // Call / Text taps: must be sent at tap time.
  await page.click('#callBtn').catch(() => {});
  await sleep(400);
  ev = await events();
  check('tap_call reached the server at tap time', ev.some((e) => e.event === 'tap_call' && e.detail.number === '+16506803671'), names(ev));
  await page.click('#textBtn').catch(() => {});
  await sleep(400);
  ev = await events();
  check('tap_text reached the server at tap time', ev.some((e) => e.event === 'tap_text' && e.detail.number === '+16506803671'), names(ev));

  // "I'd like a number" form.
  await page.click('#opt-number .row-btn');
  check('number form opens', await page.isVisible('#form-number'));
  await page.fill('#ph-number', '408 555 12');
  await page.fill('#nt-number', 'Unit 1 $2,100, unit 2 $2,300');
  await page.click('#form-number .btn-submit');
  check('bad phone: error shown', await page.isVisible('#err-number'));
  check('bad phone: typing kept', (await page.inputValue('#ph-number')) === '408 555 12' && (await page.inputValue('#nt-number')) === 'Unit 1 $2,100, unit 2 $2,300');
  check('phone field is tel keyboard', (await page.getAttribute('#ph-number', 'type')) === 'tel');
  await page.locator('#opt-number').scrollIntoViewIfNeeded();
  await shot(page, '04-form-number-error');
  await page.fill('#ph-number', '(408) 555-1234');
  await page.click('#form-number .btn-submit');
  check('number form: thank-you', /Sent\. Thank you\./.test(await page.textContent('#opt-number')));
  await shot(page, '05-form-number-sent');
  // "Curious" form.
  await page.click('#opt-curious .row-btn');
  await page.fill('#ph-curious', '1-650-555-9876');
  await page.fill('#nt-curious', 'Mornings are best');
  await page.click('#form-curious .btn-submit');
  check('curious form: thank-you', /Sent\. Thank you\./.test(await page.textContent('#opt-curious')));
  await sleep(300);
  ev = await events();
  const fs1 = ev.find((e) => e.event === 'form_submit' && e.detail.option === 'number');
  const fs2 = ev.find((e) => e.event === 'form_submit' && e.detail.option === 'curious');
  check('form_submit number', fs1 && fs1.detail.phone === '+14085551234' && fs1.detail.note === 'Unit 1 $2,100, unit 2 $2,300', fs1);
  check('form_submit curious', fs2 && fs2.detail.phone === '+16505559876' && fs2.detail.note === 'Mornings are best', fs2);
  check('form_open + tap_option', ev.filter((e) => e.event === 'form_open').length === 2 && ev.filter((e) => e.event === 'tap_option').length >= 2, names(ev));
  check('no backup lead when the page data loaded', (await (await fetch(BASE + '/__leads')).json()).length === leadsBefore);

  // Check-back chips.
  await page.click('#chips .chip >> nth=0');
  const want6 = new Date(); want6.setDate(1); want6.setMonth(want6.getMonth() + 6);
  const m6 = want6.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  check('chip 6m: thank-you with month', (await page.textContent('#laterThanks')).includes("I'll check back with you in " + m6 + '. If anything changes before then, my number is (650) 680-3671.'), await page.textContent('#laterThanks'));
  await page.locator('#sOptions').scrollIntoViewIfNeeded();
  await shot(page, '06-checkback');
  await page.click('#chips .chip >> nth=2');
  const want24 = new Date(); want24.setDate(1); want24.setMonth(want24.getMonth() + 24);
  check('chip changed to 2y', (await page.textContent('#laterThanks')).includes(want24.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })));
  await sleep(300);
  ev = await events();
  check('checkback events', JSON.stringify(ev.filter((e) => e.event === 'checkback').map((e) => e.detail.when)) === '["6m","2y"]', ev.filter((e) => e.event === 'checkback'));

  // Opt-out.
  await page.click('#optoutLink');
  check('optout confirm line', (await page.textContent('#optoutBox p')) === 'Take 123 Main St off your list?');
  await page.locator('#sOptout').scrollIntoViewIfNeeded();
  await shot(page, '07-optout-confirm');
  await page.click('#optNo');
  check('never mind restores the link', await page.isVisible('#optoutLink'));
  await page.click('#optoutLink');
  await page.click('#optYes');
  check('optout done text', (await page.textContent('#optoutBox')).includes("You're off my list for good. You won't get any more letters from me about 123 Main St.") && !(await page.textContent('#optoutBox')).includes('sorry'));
  await shot(page, '08-optout-done');
  await sleep(300);
  ev = await events();
  check('optout event', ev.some((e) => e.event === 'optout'));

  // Video events.
  const vids = ev.filter((e) => /^video_/.test(e.event));
  check('video_play once', vids.filter((e) => e.event === 'video_play').length === 1, names(vids));
  check('video_progress 25/50/75', JSON.stringify(vids.filter((e) => e.event === 'video_progress').map((e) => e.detail.pct)) === '[25,50,75]', vids);
  check('video_complete', vids.some((e) => e.event === 'video_complete'));
  check('video_replay', vids.some((e) => e.event === 'video_replay'));
  const snd = vids.filter((e) => e.event === 'video_sound').map((e) => e.detail.on);
  check('video_sound first state then real changes only', JSON.stringify(snd) === '[true,false,true]', snd);
  check('video events carry the video id', vids.every((e) => e.detail.video === 'letter-jan27'), vids.map((e) => e.detail));

  // Sections: scroll the page top to bottom, 2.4 s per stop.
  await page.evaluate(() => window.scrollTo(0, 0));
  const H = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= H; y += 420) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await sleep(2400); }
  await hide(page);
  await sleep(500);
  ev = await events();
  if (process.env.DBG) console.log(ev.map((e) => e.event + ' ' + JSON.stringify(e.detail)).slice(-30).join('\n'));
  const seen = ev.filter((e) => e.event === 'section_view').map((e) => e.detail.section);
  check('section_view for every section, once', ['top', 'video', 'contact', 'how', 'options', 'reviews', 'nearby', 'optout'].every((s) => seen.filter((x) => x === s).length === 1), seen);
  // Totals can go out more than once per page view (each hide / leave sends running totals): the last one counts.
  const last = (n) => ev.filter((e) => e.event === n).pop();
  const top = last('time_on_page'), sd = last('scroll_depth'), st = last('section_time');
  check('leave: time_on_page (running total)', top && top.detail.seconds > 20, top && top.detail);
  check('leave: scroll_depth 100', sd && sd.detail.pct === 100, sd && sd.detail);
  check('leave: section_time totals for every section', st && Object.keys(st.detail.sections).length === 8, st && st.detail);
  check('owner: no console errors', page.errors.length === 0, page.errors);

  // Gtag: only letter_* events with the three params, and page_location without the code.
  const dl = await page.evaluate(() => JSON.stringify(Array.from(window.dataLayer, (a) => Array.from(a))));
  check('Google: no code in dataLayer', !/abc1234/i.test(dl));
  check('Google: no address / phone in dataLayer', !/Main St|555|680-?3671|6803671/.test(dl), dl);
  const gEvents = JSON.parse(dl).filter((a) => a[0] === 'event');
  check('Google: only letter_* / site video events', gEvents.every((a) => /^letter_(scan|video|tap|form|optout)$/.test(a[1]) || /^video_/.test(a[1])), gEvents.map((a) => a[1]));
  check('Google: letter params', gEvents.filter((a) => /^letter_/.test(a[1])).every((a) => a[2].letter_campaign === 'mf-jan-2027' && a[2].letter_version === 'B' && a[2].letter_test === true && Object.keys(a[2]).every((k) => ['letter_campaign', 'letter_version', 'letter_test', 'pct', 'what'].includes(k))), gEvents);
  check('Google: config page_location is /letter', JSON.parse(dl).some((a) => a[0] === 'config' && a[2] && /\/letter$/.test(a[2].page_location) && a[2].page_path === '/letter'));
  // The code is out of the address bar before Google's tag loads (the tag reads the address itself for top= / dl=).
  check('address bar: the code is gone (/letter)', new URL(page.url()).pathname === '/letter', page.url());
  check('Google: no request carries the code anywhere', !googleHits.some((h) => /abc1234/i.test(h.url + ' ' + h.post + ' ' + JSON.stringify(h.headers))), googleHits.filter((h) => /abc1234/i.test(h.url + ' ' + h.post + ' ' + JSON.stringify(h.headers))).map((h) => h.url.slice(0, 200)));
  check('events to our own back end keep path /q/<code>', ev.length > 0 && ev.every((e) => e.path === '/q/abc1234'), [...new Set(ev.map((e) => e.path))]);
  // Reload at /letter: the tab remembers the code, so the owner still sees their own page.
  await page.reload();
  await page.waitForFunction(() => /123 Main St/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
  check('reload at /letter keeps the owner\'s page', /123 Main St/.test(await page.evaluate(() => document.body.innerText)));
  check('Google: letter_video pcts', JSON.stringify(gEvents.filter((a) => a[1] === 'letter_video').map((a) => a[2].pct)) === '[0,25,50,75,100]', gEvents.filter((a) => a[1] === 'letter_video'));
  await ctx.close();

  // ── 2. Same browser profile later visits other pages: track.js follows ───
  await clear();
  ({ ctx, page } = await newPhone(browser));
  await page.goto(BASE + '/q/abc1234');
  await page.waitForSelector('#photo:not([hidden])');
  await sleep(300);
  await page.click('#revMore');
  await page.waitForURL(/\/reviews$/);
  await sleep(500);
  await page.click('.footer a[href="about.html"]');
  await page.waitForURL(/\/about/);
  await sleep(300);
  await page.goto(BASE + '/');
  await page.click('#intro .slot-cover');
  await page.waitForFunction(() => { const v = document.querySelector('#intro video'); return v && !v.paused && v.currentTime > 0.2; }, null, { timeout: 15000 }).catch(() => {});
  await page.evaluate(() => { document.querySelector('#intro video').muted = true; });
  await sleep(300);
  await hide(page);
  await sleep(500);
  ev = await events();
  check('letter: link_click for See all reviews', ev.some((e) => e.event === 'link_click' && /\/reviews$/.test(e.detail.href) && e.path === '/q/abc1234'), ev.filter((e) => e.event === 'link_click'));
  check('site: page_view on /reviews and /about', ev.some((e) => e.event === 'page_view' && e.path === '/reviews') && ev.some((e) => e.event === 'page_view' && e.path === '/about'), ev.filter((e) => e.event === 'page_view').map((e) => e.path));
  check('site: link_click with text', ev.some((e) => e.event === 'link_click' && e.path === '/reviews' && /about/.test(e.detail.href) && e.detail.text.length <= 80), ev.filter((e) => e.event === 'link_click'));
  check('site: time_on_page + scroll_depth on leave', ev.some((e) => e.event === 'time_on_page' && e.path === '/reviews') && ev.some((e) => e.event === 'scroll_depth' && e.path === '/'), names(ev));
  check('site: home video play + sound with video id', ev.some((e) => e.event === 'video_play' && e.path === '/' && e.detail.video === 'got-a-letter') && JSON.stringify(ev.filter((e) => e.event === 'video_sound' && e.path === '/').map((e) => e.detail.on)) === '[true,false]', ev.filter((e) => /video/.test(e.event)));
  check('site: same visitor id, same tab session', new Set(ev.map((e) => e.body.visitor_id)).size === 1 && new Set(ev.map((e) => e.body.session_id)).size === 1);
  check('site: no section events off the letter page', !ev.some((e) => /^section_/.test(e.event) && e.path !== '/q/abc1234'));
  check('site pages: no console errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 3. Visitor without a letter code: track.js does nothing ─────────────
  await clear();
  ({ ctx, page } = await newPhone(browser));
  await page.goto(BASE + '/reviews');
  await page.click('.footer a[href="about.html"]');
  await sleep(300);
  await page.goto(BASE + '/');
  await hide(page);
  await sleep(500);
  check('no code: nothing sent, nothing stored', (await events()).length === 0 && (await page.evaluate(() => localStorage.length)) === 0);
  await ctx.close();

  // ── 4. No photo, no year (Android) ───────────────────────────────────────
  await clear();
  ({ ctx, page } = await newPhone(browser, { ua: ANDROID_UA }));
  await page.goto(BASE + '/q/nophoto?look=daylight');
  await page.waitForSelector('#addr:not([hidden])');
  await sleep(300);
  await shot(page, '09-nophoto-top');
  check('nophoto: address block', (await page.textContent('#addrStreet')) === '456 Oak Ave' && (await page.textContent('#addrCity')) === 'Santa Clara, CA 95050');
  check('nophoto: no photo area', await page.evaluate(() => document.getElementById('photo').hidden));
  check('nophoto: no year sentence', (await page.textContent('#intro')) === "Here's a one-minute video on who I am and how I buy.");
  check('Android sms link', (await page.getAttribute('#textBtn', 'href')) === 'sms:+16506803671?body=Hi%20Ryan%2C%20I%20got%20your%20letter%20about%20456%20Oak%20Ave.');
  check('nophoto: nearby hidden', await page.evaluate(() => document.getElementById('sNearby').hidden));
  check('nophoto: no horizontal scroll', await noHScroll(page));
  const dl2 = await page.evaluate(() => JSON.stringify(Array.from(window.dataLayer, (a) => Array.from(a))));
  check('nophoto: Google gets version A, test false', /"letter_scan",\{"letter_campaign":"mf-jan-2027","letter_version":"A","letter_test":false\}/.test(dl2), dl2);
  check('nophoto: no console errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 5. Opted out already ─────────────────────────────────────────────────
  ({ ctx, page } = await newPhone(browser));
  await page.goto(BASE + '/q/optout1?look=daylight');
  await page.waitForSelector('#optedOut:not([hidden])');
  await sleep(300);
  await shot(page, '10-opted-out');
  check('opted out: only bar + done + number', await page.evaluate(() => document.getElementById('page').hidden) && (await page.textContent('#optedOutBox')).includes('789 Elm St') && (await page.textContent('#optedOutBox')).includes('(650) 680-3671'));
  check('opted out: no console errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 6. Unknown code / API down / API slow: the general page ─────────────
  for (const [c, file, why] of [['zzzzzzz', '11-unknown-code', 'unknown code'], ['apidown', '12-api-down', 'api 502'], ['apislow', '13-api-timeout', 'api 502 timeout']]) {
    await clear();
    ({ ctx, page } = await newPhone(browser));
    await page.goto(BASE + '/q/' + c + '?debug=1&look=daylight');
    await page.waitForFunction((w) => document.getElementById('debugLine').textContent.includes(w), why, { timeout: 9000 }).catch(() => {});
    await sleep(300);
    await shot(page, file);
    check(c + ': general headline', (await page.textContent('#headline')) === "Hi, I'm Ryan. I wrote to you about your building.");
    check(c + ': no address, no year', await page.evaluate(() => document.getElementById('photo').hidden && document.getElementById('addr').hidden) && !/owned/.test(await page.textContent('#intro')));
    check(c + ': default number works', (await page.getAttribute('#callBtn', 'href')) === 'tel:+16506803671' && (await page.textContent('#ctaNum')) === '(650) 680-3671');
    check(c + ': debug line', (await page.textContent('#debugLine')).includes(why), await page.textContent('#debugLine'));
    check(c + ': no horizontal scroll', await noHScroll(page));
    if (c === 'zzzzzzz') {
      await page.click('#opt-number .row-btn');
      await page.fill('#ph-number', '4085551234');
      await page.click('#form-number .btn-submit');
      await sleep(400);
      const leads = await (await fetch(BASE + '/__leads')).json();
      check('unknown code: backup lead posted', leads.some((l) => l.phone === '+14085551234'), leads);
      await page.click('#callBtn').catch(() => {});
      await sleep(300);
      check('unknown code: taps still recorded', (await events()).some((e) => e.event === 'tap_call'));
    }
    check(c + ': no console errors', page.errors.filter((e) => !/status of (404|502)/.test(e)).length === 0, page.errors);
    await ctx.close();
  }

  // ── 7. Private mode: storage throws ──────────────────────────────────────
  await clear();
  ({ ctx, page } = await newPhone(browser, { init: () => {
    for (const k of ['localStorage', 'sessionStorage']) Object.defineProperty(window, k, { configurable: true, get() { throw new Error('denied'); } });
  } }));
  await page.goto(BASE + '/q/abc1234');
  await page.waitForSelector('#photo:not([hidden])');
  await page.click('#callBtn').catch(() => {});
  await sleep(400);
  ev = await events();
  check('no storage: page works, events sent', ev.some((e) => e.event === 'scan') && ev.some((e) => e.event === 'tap_call'), names(ev));
  check('no storage: no page errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 8. Desktop 1440 ─────────────────────────────────────────────────────
  {
    const c2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await c2.route(/googletagmanager/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    const p2 = await c2.newPage();
    const errs = []; p2.on('pageerror', (e) => errs.push(String(e)));
    await p2.goto(BASE + '/q/abc1234');
    await p2.waitForSelector('#photo:not([hidden])');
    await sleep(300);
    if (SHOTS) await p2.screenshot({ path: path.join(OUT, '14-desktop-1440.png') });
    await c2.close();
  }
  {   // the site's Night look (dark-mode phones, or after 7 pm)
    const { ctx: c3, page: p3 } = await newPhone(browser);
    await p3.goto(BASE + '/q/abc1234?look=night');
    await p3.waitForSelector('#photo:not([hidden])');
    await sleep(400);
    await shot(p3, '15-owner-night');
    await c3.close();
  }
  {
    const c2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await c2.route(/googletagmanager/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    const p2 = await c2.newPage();
    const errs = []; p2.on('pageerror', (e) => errs.push(String(e)));
    await p2.goto(BASE + '/q/abc1234');
    await p2.waitForSelector('#photo:not([hidden])');
    check('desktop: no horizontal scroll', await noHScroll(p2));
    check('desktop: Android-style sms link off iOS', /^sms:\+16506803671\?body=/.test(await p2.getAttribute('#textBtn', 'href')));
    check('desktop: no page errors', errs.length === 0, errs);
    await c2.close();
  }

  // ── Google never saw a code ──────────────────────────────────────────────
  const codeRe = /abc1234|nophoto|optout1|zzzzzzz|apidown|apislow/i;
  const leaks = googleHits.filter((h) => codeRe.test(h.url) || codeRe.test(h.post) || Object.values(h.headers).some((v) => codeRe.test(v)));
  check('no request to a Google host carries a code (url, headers, body)', leaks.length === 0, leaks);
  console.log('Google requests seen:', googleHits.length, [...new Set(googleHits.map((h) => new URL(h.url).host))].join(', '));

  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
