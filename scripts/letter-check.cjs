// End-to-end check of the letter page (/q/<code>) against the local preview. Matches the page as of 2026-12-06:
// the 12-4 rework (headline, Email + Copy, map + county table, 4 steps, offer + curious forms) plus the 12-6
// check-back chips (3m / 6m / 1y) and the optional check-back contact form, and the main page's alternate hero
// for visitors coming from their letter page.
//
//   QUIET=1 node scripts/letter-preview.mjs &
//   NODE_PATH=<a node_modules with playwright> node scripts/letter-check.cjs
//
// Prints PASS/FAIL per check and a final count; exits 1 on any failure. Saves 390-px phone screenshots to
// docs/letter-preview/ (NO_SHOTS=1 to skip). Every request to a Google host is recorded and stubbed, so the check
// can prove none of them carries a letter code, a name or a phone number. All data here is made up.

const { chromium, devices } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.BASE || 'http://localhost:4173';
const OUT = path.join(__dirname, '..', 'docs', 'letter-preview');
const SHOTS = !process.env.NO_SHOTS;
const CHROME = process.env.PW_CHROME || '/Users/ryanlarocca/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell';
fs.mkdirSync(OUT, { recursive: true });

const IPHONE_UA = devices['iPhone 13'].userAgent;
const ANDROID_UA = devices['Pixel 5'].userAgent;
let passes = 0, fails = 0;
const failed = [];
function check(name, ok, extra) {
  if (ok) passes++; else { fails++; failed.push(name); }
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra !== undefined && !ok ? '  → ' + JSON.stringify(extra).slice(0, 400) : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function events() { return (await (await fetch(BASE + '/__events')).json()).flatMap((b) => b.events.map((e) => ({ ...e, body: b }))); }
let log = [];   // events cleared so far in the current scenario (clear() keeps them here)
async function clear(reset) { if (reset) log = []; else log.push(...(await events())); await fetch(BASE + '/__events', { method: 'DELETE' }); }
async function leads() { return (await (await fetch(BASE + '/__leads')).json()); }
const names = (evs) => evs.map((e) => e.event);
const monthAhead = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + n); return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); };

const googleHits = [];
async function newPhone(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: opts.ua || IPHONE_UA, ...(opts.ctx || {}),
  });
  await ctx.route(/google|gstatic|doubleclick|facebook/, async (route) => {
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
async function shotEl(page, sel, name) { if (SHOTS) { await page.locator(sel).scrollIntoViewIfNeeded(); await sleep(150); await page.screenshot({ path: path.join(OUT, name + '.png') }); } }
async function hide(page) {   // what a phone does when it switches to the dialer / messages / home screen
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
const txt = async (page, sel) => ((await page.textContent(sel)) || '').replace(/\s+/g, ' ').trim();
const visible = (page, sel) => page.isVisible(sel);

(async () => {
  const browser = await chromium.launch(fs.existsSync(CHROME) ? { executablePath: CHROME } : {});

  // ── 1. Normal owner (iPhone) ─────────────────────────────────────────────
  const leadsBefore = (await leads()).length;
  await clear(true);
  let { ctx, page } = await newPhone(browser, { ctx: { permissions: ['clipboard-read', 'clipboard-write'] } });
  await page.goto(BASE + '/q/abc1234?look=daylight');
  await page.waitForSelector('#photo:not([hidden])');
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 400) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); });
  await sleep(400);
  await shot(page, '01-owner-top');
  await shot(page, '02-owner-full', true);

  // Top
  check('owner: headline', (await txt(page, '#headline')) === "Hi, I'm Ryan. I'm the one who wrote to you about your building on Main Street.", await txt(page, '#headline'));
  check('owner: intro', (await txt(page, '#intro')) === "Before we talk, here's one minute on who I am and how I buy.");
  check('owner: photo label', (await txt(page, '#photoStreet')) === '123 Main St' && (await txt(page, '#photoCity')) === 'San Jose, CA 95112');
  check('owner: photo loaded', await page.evaluate(() => document.getElementById('photoImg').naturalWidth > 0));
  check('owner: street view tag', (await txt(page, '#photoSrc')) === 'From Google Street View');
  check('owner: address block hidden (photo shown)', await page.evaluate(() => document.getElementById('addr').hidden));
  check('owner: robots meta', (await page.getAttribute('meta[name=robots]', 'content')) === 'noindex, nofollow');
  check('top-right link goes to /?from=letter (no code)', (await page.getAttribute('#homeLink', 'href')) === '/?from=letter');
  // Video
  check('video: slot points at the letter video', (await page.getAttribute('#video', 'data-video')) === '/assets/videos/got-a-letter-safe.mp4?v=2');
  check('video: title + label', (await txt(page, '#videoTitle')) === 'Who I am and how I buy' && (await txt(page, '#videoLabel')) === 'About 1 minute');
  check('video: no captions track', (await page.$$('track')).length === 0);
  // Call / Text / Email + Copy
  check('contact: Call label + tel link', (await txt(page, '#callLabel')) === 'Call Ryan' && (await page.getAttribute('#callBtn', 'href')) === 'tel:+16506803671');
  check('contact: Text label + iOS sms link', (await txt(page, '#textLabel')) === 'Text Ryan' && (await page.getAttribute('#textBtn', 'href')) === 'sms:+16506803671&body=Hi%20Ryan%2C%20I%20got%20your%20letter%20about%20123%20Main%20St.');
  check('contact: number under the buttons', (await txt(page, '#ctaNum')) === '(650) 680-3671');
  check('contact: Email button + subject', (await txt(page, '#emailLabel')) === 'Email Ryan' && (await page.getAttribute('#emailBtn', 'href')) === 'mailto:ryansvj@lrghomes.com?subject=About%20123%20Main%20St');
  check('contact: address shown with Copy', (await txt(page, '#emailAddr')) === 'ryansvj@lrghomes.com' && (await txt(page, '#copyBtn')) === 'Copy');
  // Building: map + county table, blank fields hidden
  check('building: section shown, titled with the street', await visible(page, '#sBuilding') && (await txt(page, '#bldgTitle')) === '123 Main St');
  const mapSrc = await page.getAttribute('#mapBox iframe', 'src');
  check('building: map of the address, no referrer', /^https:\/\/maps\.google\.com\/maps\?q=123%20Main%20St%2C%20San%20Jose%2C%20CA%2095112/.test(mapSrc || '') && (await page.getAttribute('#mapBox iframe', 'referrerpolicy')) === 'no-referrer', mapSrc);
  const factRows = await page.$$eval('#factRows tr', (trs) => trs.map((t) => t.querySelector('th').textContent + '=' + t.querySelector('td').textContent));
  check('building: county table rows (blank Stories hidden)', JSON.stringify(factRows) === JSON.stringify(['Lot size=6,250 sq ft', 'Building size=3,480 sq ft', 'Year built=1962', 'Units=4']), factRows);
  check('building: source line', await visible(page, '#factsSrc') && (await txt(page, '#factsSrc')) === 'Source: county records');
  // How it works
  const how = await page.$$eval('#howList li', (li) => li.map((l) => l.textContent));
  check('how it works: 4 steps', how.length === 4, how);
  check('how it works: 15-day close', /We close in 15 days,/.test(how[3] || ''), how[3]);
  check('how it works: bold step leads', (await page.$$('#howList li strong')).length === 4);
  // Reviews
  const revs = await page.$$eval('#revList .review footer strong', (s) => s.map((x) => x.textContent));
  check('reviews: three, Bill D. first', JSON.stringify(revs) === JSON.stringify(['Bill D.', 'Rob & Diana Derrey', 'Cynthia Riddle']), revs);
  check('reviews: rating + link', (await txt(page, '#revRating')) === '5.0 on Google' && (await page.getAttribute('#revMore', 'href')) === '/reviews');
  check('owner: nearby shown', !(await page.evaluate(() => document.getElementById('sNearby').hidden)));
  check('owner: no privacy link', (await page.$$('#legal a')).length === 0);
  check('owner: no horizontal scroll', await noHScroll(page));
  // Options heading + chips before any tap
  check('options: heading', (await txt(page, '#optTitle')) === 'Rather not call? Just tap one.');
  check('options: offer row + curious link', (await txt(page, '#opt-number .row-btn')) === "I'd like an offer on my building" && (await txt(page, '#opt-curious .row-link')) === 'Not selling, just curious what it\'s worth?');
  check('chips: question', (await txt(page, '#laterQ')) === 'Not ready yet? Check back with me in:');
  check('chips: 3 months / 6 months / 1 year +', JSON.stringify(await page.$$eval('#chips .chip', (c) => c.map((x) => x.textContent))) === '["3 months","6 months","1 year +"]');
  check('chips: none pressed, check-back form hidden', (await page.$$('#chips .chip[aria-pressed="true"]')).length === 0 && !(await visible(page, '#laterForm')));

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
  for (const f of [0.3, 0.55, 0.8]) { await page.evaluate((ff) => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration * ff; }, f); await sleep(700); }
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration - 0.3; });
  await page.waitForFunction(() => document.querySelector('#sVideo video').ended, null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => document.querySelector('#sVideo video').play());
  await sleep(600);
  await shot(page, '03-video-playing');
  await page.evaluate(() => document.querySelector('#sVideo video').pause());

  // Call / Text / Email / Copy taps: sent at tap time.
  await page.click('#callBtn').catch(() => {});
  await sleep(400);
  ev = await events();
  check('tap_call reached the server at tap time', ev.some((e) => e.event === 'tap_call' && e.detail.number === '+16506803671'), names(ev));
  await page.click('#textBtn').catch(() => {});
  await sleep(400);
  ev = await events();
  check('tap_text reached the server at tap time', ev.some((e) => e.event === 'tap_text' && e.detail.number === '+16506803671'), names(ev));
  await page.evaluate(() => { const b = document.getElementById('emailBtn'); b.addEventListener('click', (e) => e.preventDefault(), { once: true }); b.click(); });
  await page.click('#copyBtn');
  await sleep(400);
  check('Copy: button says Copied', (await txt(page, '#copyBtn')) === 'Copied');
  check('Copy: address on the clipboard', (await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))) === 'ryansvj@lrghomes.com');
  ev = await events();
  check('tap_email + copy_email events', ev.some((e) => e.event === 'tap_email') && ev.some((e) => e.event === 'copy_email'), names(ev));

  // Offer form: name required, phone OR email required, empty can't send.
  await page.click('#opt-number .row-btn');
  check('offer form opens', await visible(page, '#form-number'));
  check('offer form: lead line', (await txt(page, '#form-number p.lead')) === "Send me the rents and anything else you think is helpful, and I'll have a cash offer to you within 24 hours.");
  check('offer form: building prefilled', (await page.inputValue('#bd-number')) === '123 Main St, San Jose');
  check('offer form: phone field is tel keyboard', (await page.getAttribute('#ph-number', 'type')) === 'tel');
  await page.click('#form-number .btn-submit');
  check('offer form empty: name error, not sent', (await visible(page, '#enm-number')) && (await txt(page, '#enm-number')) === 'Please enter your name.');
  await page.fill('#nm-number', 'Ana Test');
  await page.click('#form-number .btn-submit');
  check('offer form name only: contact error', (await txt(page, '#ect-number')) === 'Please enter a phone number or an email.');
  await page.fill('#ph-number', '408 555 12');
  await page.fill('#dt-number', 'Unit 1 $2,100, unit 2 $2,300');
  await page.click('#form-number .btn-submit');
  check('offer form bad phone: error shown', (await txt(page, '#ect-number')) === 'Please check the phone number (10 digits).');
  check('offer form bad phone: typing kept', (await page.inputValue('#ph-number')) === '408 555 12' && (await page.inputValue('#dt-number')) === 'Unit 1 $2,100, unit 2 $2,300');
  await shotEl(page, '#opt-number', '04-form-number-error');
  await sleep(200);
  check('offer form: nothing sent while invalid', !(await events()).some((e) => e.event === 'form_submit'));
  await page.fill('#ph-number', '(408) 555-1234');
  await page.fill('#pr-number', '2.1M');
  await page.click('#form-number [data-pick="timing"] .chip >> nth=1');
  await page.click('#form-number [data-pick="owner"] .chip >> nth=0');
  await page.click('#form-number .btn-submit');
  check('offer form: thank-you', (await txt(page, '#opt-number')).startsWith("Got it, Ana. Thank you. You'll have my cash offer within 24 hours. Forgot something? Just text me at (650) 680-3671."), await txt(page, '#opt-number'));
  await shotEl(page, '#opt-number', '05-form-number-sent');
  // Curious form: email only is enough; the spam trap value goes to the server (which drops it).
  await page.click('#opt-curious .row-link');
  check('curious form: trap is off-screen and hidden from screen readers', await page.evaluate(() => { const t = document.querySelector('#form-curious .trap'); const r = t.getBoundingClientRect(); return t.getAttribute('aria-hidden') === 'true' && r.right < 0 && document.getElementById('hp-curious').tabIndex === -1; }));
  await page.click('#form-curious .btn-submit');
  check('curious form empty: name error', await visible(page, '#enm-curious'));
  await page.fill('#nm-curious', 'Bo Sample');
  await page.fill('#em-curious', 'bo@example');
  await page.click('#form-curious .btn-submit');
  check('curious form bad email: error', (await txt(page, '#ect-curious')) === 'Please check the email address.');
  await page.fill('#em-curious', 'Bo@Example.com');
  await page.evaluate(() => { document.getElementById('hp-curious').value = 'http://spam.example'; });
  await page.click('#form-curious .btn-submit');
  check('curious form: thank-you with reply-to-email line', (await txt(page, '#opt-curious')) === "Got it, Bo. Thank you. Within a few days I'll send you what buildings like yours are selling for. Forgot something? Just reply to my email, or text me at (650) 680-3671.", await txt(page, '#opt-curious'));
  await sleep(300);
  ev = await events();
  const fs1 = ev.find((e) => e.event === 'form_submit' && e.detail.option === 'number');
  const fs2 = ev.find((e) => e.event === 'form_submit' && e.detail.option === 'curious');
  check('form_submit number: fields', fs1 && fs1.detail.name === 'Ana Test' && fs1.detail.phone === '+14085551234' && fs1.detail.email === '' && fs1.detail.building === '123 Main St, San Jose' && fs1.detail.details === 'Unit 1 $2,100, unit 2 $2,300' && fs1.detail.price === '2.1M' && fs1.detail.timing === '6m' && fs1.detail.owner === 'owner' && fs1.detail.hp === '' && fs1.detail.elapsed_ms > 0, fs1 && fs1.detail);
  check('form_submit curious: email lowercased, trap value sent for the server to drop', fs2 && fs2.detail.email === 'bo@example.com' && fs2.detail.phone === '' && fs2.detail.hp === 'http://spam.example' && !('price' in fs2.detail), fs2 && fs2.detail);
  check('form_open + tap_option', ev.filter((e) => e.event === 'form_open').length === 2 && ev.filter((e) => e.event === 'tap_option').length >= 2, names(ev));
  check('no backup lead when the page data loaded', (await leads()).length === leadsBefore);

  // Check-back chips + the optional contact form.
  await clear();
  await shotEl(page, '#later', '06-checkback-1-before');
  await page.click('#chips .chip >> nth=1');   // 6 months
  check('chip 6m: thank-you with month + number', (await txt(page, '#laterThanks')) === "Got it. Thank you. I'll check back with you in " + monthAhead(6) + '. If anything changes before then, my number is (650) 680-3671.', await txt(page, '#laterThanks'));
  check('chip 6m: pressed', (await page.getAttribute('#chips .chip >> nth=1', 'aria-pressed')) === 'true');
  check('check-back form: shown under the thank-you', (await visible(page, '#form-cb')) && await page.evaluate(() => { const t = document.getElementById('laterThanks').getBoundingClientRect(), f = document.getElementById('form-cb').getBoundingClientRect(); return f.top >= t.bottom; }));
  check('check-back form: lead line', (await txt(page, '#form-cb p.lead')) === "Want me to reach out when you're getting closer? Leave your name and number. Totally optional.");
  check('check-back form: fields Name / Phone / Building / Anything else', JSON.stringify(await page.$$eval('#form-cb .form-group label', (l) => l.map((x) => x.textContent))) === '["Your name","Phone","Building","Anything else"]');
  check('check-back form: building prefilled, editable', (await page.inputValue('#bd-cb')) === '123 Main St, San Jose' && await page.isEditable('#bd-cb'));
  check('check-back form: limits 80 / 120 / 500, tel keyboard', (await page.getAttribute('#nm-cb', 'maxlength')) === '80' && (await page.getAttribute('#bd-cb', 'maxlength')) === '120' && (await page.getAttribute('#nt-cb', 'maxlength')) === '500' && (await page.getAttribute('#ph-cb', 'type')) === 'tel');
  check('check-back form: spam trap present and hidden', await page.evaluate(() => { const t = document.querySelector('#form-cb .trap'); return !!t && t.getAttribute('aria-hidden') === 'true' && t.getBoundingClientRect().right < 0; }));
  check('chip tap still hides the offer rows', !(await visible(page, '#rows')) && !(await visible(page, '#optTitle')));
  await shotEl(page, '#later', '06-checkback-2-after-tap');
  // Empty send: gentle hint, nothing sent (the prefilled building alone doesn't count).
  await page.click('#form-cb .btn-submit');
  check('check-back empty send: gentle hint', (await visible(page, '#cbEmpty')) && (await txt(page, '#cbEmpty')) === "Nothing to send yet. Add your name, a number or a note, or just leave it. You're all set either way.");
  check('check-back empty hint: no exclamation, no apology', !/[!]|sorry/i.test(await txt(page, '#cbEmpty')));
  // Bad phone: phone check, nothing sent.
  await page.fill('#nm-cb', 'carla Test');
  await page.fill('#ph-cb', '555-12');
  await page.click('#form-cb .btn-submit');
  check('check-back bad phone: error, hint gone', (await txt(page, '#ect-cb')) === 'Please check the phone number (10 digits).' && !(await visible(page, '#cbEmpty')));
  await sleep(300);
  check('check-back: nothing sent while empty / invalid', !(await events()).some((e) => e.event === 'checkback_contact'));
  // Changing the chip before sending keeps what was typed.
  await page.click('#chips .chip >> nth=2');   // 1 year +
  check('chip changed to 1y: thank-you month', (await txt(page, '#laterThanks')).includes(monthAhead(12)));
  check('chip change keeps the typed name + phone', (await page.inputValue('#nm-cb')) === 'carla Test' && (await page.inputValue('#ph-cb')) === '555-12');
  await page.fill('#ph-cb', '(650) 555-0199');
  check('check-back: fixing the phone clears its error', !(await visible(page, '#ect-cb')));
  await page.fill('#bd-cb', '123 Main St (the 4-plex)');
  await page.fill('#nt-cb', 'Lease ends next fall');
  await shotEl(page, '#later', '06-checkback-3-filled');
  await page.click('#form-cb .btn-submit');
  check('check-back sent: thank-you', (await txt(page, '#cbThanks')) === "Got it, Carla. I'll reach out around " + monthAhead(12) + '.', await txt(page, '#cbThanks'));
  check('check-back sent: no exclamation, no apology', !/[!]|sorry/i.test(await txt(page, '#cbThanks')));
  check('check-back sent: form hidden', !(await visible(page, '#form-cb')));
  await shotEl(page, '#later', '06-checkback-4-sent');
  await sleep(300);
  ev = await events();
  let cbc = ev.filter((e) => e.event === 'checkback_contact');
  const d = cbc[0] && cbc[0].detail;
  check('checkback_contact sent once', cbc.length === 1, names(ev));
  check('checkback_contact detail', d && d.when === '1y' && d.name === 'carla Test' && d.phone === '+16505550199' && d.property === '123 Main St (the 4-plex)' && d.note === 'Lease ends next fall' && d.hp === '' && d.elapsed_ms > 0, d);
  check('checkback_contact: only the contract keys', d && Object.keys(d).every((k) => ['when', 'name', 'phone', 'property', 'note', 'hp', 'elapsed_ms'].includes(k)), d && Object.keys(d));
  check('checkback_contact: path + code', cbc[0] && cbc[0].path === '/q/abc1234' && cbc[0].body.code === 'abc1234');
  // After sending, changing the chip: one more checkback event, the thank-you follows the month, nothing re-sent.
  await page.click('#chips .chip >> nth=0');   // 3 months
  await sleep(300);
  check('after send, chip 3m: contact thank-you follows the month', (await txt(page, '#cbThanks')) === "Got it, Carla. I'll reach out around " + monthAhead(3) + '.');
  ev = await events();
  check('checkback events 6m, 1y, 3m', JSON.stringify(ev.filter((e) => e.event === 'checkback').map((e) => e.detail.when)) === '["6m","1y","3m"]', ev.filter((e) => e.event === 'checkback').map((e) => e.detail));
  check('checkback_contact not re-sent on chip change', ev.filter((e) => e.event === 'checkback_contact').length === 1);
  await page.click('#chips .chip >> nth=0');   // same chip again: nothing
  await sleep(200);
  check('same chip twice: no extra event', (await events()).filter((e) => e.event === 'checkback').length === 3);

  // Opt-out.
  await page.click('#optoutLink');
  check('optout confirm line', (await txt(page, '#optoutBox p')) === 'Take 123 Main St off your list?');
  await shotEl(page, '#sOptout', '07-optout-confirm');
  await page.click('#optNo');
  check('never mind restores the link', await visible(page, '#optoutLink'));
  await page.click('#optoutLink');
  await page.click('#optYes');
  const doneTxt = await txt(page, '#optoutBox');
  check('optout done text', doneTxt === "Done. You're off my list for good. You won't get any more letters from me about 123 Main St.", doneTxt);
  check('optout: no "sorry"', !/sorry/i.test(doneTxt));
  await shotEl(page, '#sOptout', '08-optout-done');
  await sleep(300);
  ev = await events();
  check('optout event', ev.some((e) => e.event === 'optout'));
  await clear();

  // Sections: scroll the page top to bottom, 2.4 s per stop.
  await page.evaluate(() => window.scrollTo(0, 0));
  const H = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= H; y += 420) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await sleep(2400); }
  await hide(page);
  await sleep(500);
  ev = await events();
  const seen = [...log, ...ev].filter((e) => e.event === 'section_view').map((e) => e.detail.section);
  check('section_view for every section, once', ['top', 'video', 'contact', 'building', 'how', 'options', 'reviews', 'nearby', 'optout'].every((s) => seen.filter((x) => x === s).length === 1), seen);
  const last = (n) => ev.filter((e) => e.event === n).pop();
  const top = last('time_on_page'), sd = last('scroll_depth'), st = last('section_time');
  check('leave: time_on_page (running total)', top && top.detail.seconds > 20, top && top.detail);
  check('leave: scroll_depth 100', sd && sd.detail.pct === 100, sd && sd.detail);
  check('leave: section_time totals for every section', st && Object.keys(st.detail.sections).length === 9, st && st.detail);
  check('owner: no console errors', page.errors.length === 0, page.errors);

  // Google: only letter_* events with the allowed params; nothing personal anywhere.
  const dl = await page.evaluate(() => JSON.stringify(Array.from(window.dataLayer, (a) => Array.from(a))));
  check('Google: no code in dataLayer', !/abc1234/i.test(dl));
  check('Google: no address / name / phone / email / note in dataLayer', !/Main St|Ana|Carla|carla|Bo@|bo@|555|680-?3671|6803671|Lease/.test(dl), dl);
  const gEvents = JSON.parse(dl).filter((a) => a[0] === 'event');
  check('Google: only letter_* events (plus the site-wide video_* events from video.js)', gEvents.every((a) => /^letter_(scan|video|tap|form|optout)$/.test(a[1]) || /^video_/.test(a[1])), gEvents.map((a) => a[1]));
  check('Google: letter params only', gEvents.filter((a) => /^letter_/.test(a[1])).every((a) => a[2].letter_campaign === 'mf-jan-2027' && a[2].letter_version === 'B' && a[2].letter_test === true && a[2].letter_warm === 'no' && Object.keys(a[2]).every((k) => ['letter_campaign', 'letter_version', 'letter_test', 'letter_warm', 'pct', 'what'].includes(k))), gEvents);
  const gForms = gEvents.filter((a) => a[1] === 'letter_form').map((a) => a[2].what);
  check('Google: letter_form number, curious, checkback_contact', JSON.stringify(gForms) === '["number","curious","checkback_contact"]', gForms);
  const gTaps = gEvents.filter((a) => a[1] === 'letter_tap').map((a) => a[2].what);
  check('Google: letter_tap checkback_6m / 1y / 3m', ['checkback_6m', 'checkback_1y', 'checkback_3m'].every((w) => gTaps.includes(w)), gTaps);
  check('Google: letter_video pcts 0/25/50/75/100', JSON.stringify(gEvents.filter((a) => a[1] === 'letter_video').map((a) => a[2].pct)) === '[0,25,50,75,100]', gEvents.filter((a) => a[1] === 'letter_video'));
  check('Google: config page_location is /letter', JSON.parse(dl).some((a) => a[0] === 'config' && a[2] && /\/letter$/.test(a[2].page_location) && a[2].page_path === '/letter'));
  check('address bar: the code is gone (/letter)', new URL(page.url()).pathname === '/letter', page.url());
  check('events to our own back end keep path /q/<code>', ev.length > 0 && ev.every((e) => e.path === '/q/abc1234'), [...new Set(ev.map((e) => e.path))]);
  await page.reload();
  await page.waitForFunction(() => /123 Main St/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
  check('reload at /letter keeps the owner\'s page', /123 Main St/.test(await page.evaluate(() => document.body.innerText)));
  await ctx.close();

  // ── 1b. Video events in a fresh page view ────────────────────────────────
  await clear();
  ({ ctx, page } = await newPhone(browser));
  await page.goto(BASE + '/q/abc1234');
  await page.waitForSelector('#photo:not([hidden])');
  await page.click('#video');
  await page.waitForSelector('#sVideo video');
  await page.waitForFunction(() => { const v = document.querySelector('#sVideo video'); return v && !v.paused && v.currentTime > 0.2; }, null, { timeout: 15000 }).catch(() => {});
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.muted = true; });
  await sleep(200);
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.muted = false; v.volume = 0.5; });
  await sleep(200);
  for (const f of [0.3, 0.55, 0.8]) { await page.evaluate((ff) => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration * ff; }, f); await sleep(700); }
  await page.evaluate(() => { const v = document.querySelector('#sVideo video'); v.currentTime = v.duration - 0.3; });
  await page.waitForFunction(() => document.querySelector('#sVideo video').ended, null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => document.querySelector('#sVideo video').play());
  await sleep(500);
  await hide(page);
  await sleep(500);
  const vids = (await events()).filter((e) => /^video_/.test(e.event));
  check('video_play once', vids.filter((e) => e.event === 'video_play').length === 1, names(vids));
  check('video_progress 25/50/75', JSON.stringify(vids.filter((e) => e.event === 'video_progress').map((e) => e.detail.pct)) === '[25,50,75]', vids.map((e) => e.detail));
  check('video_complete + video_replay', vids.some((e) => e.event === 'video_complete') && vids.some((e) => e.event === 'video_replay'));
  check('video_sound first state then real changes only', JSON.stringify(vids.filter((e) => e.event === 'video_sound').map((e) => e.detail.on)) === '[true,false,true]', vids.filter((e) => e.event === 'video_sound').map((e) => e.detail));
  check('video events carry the video id', vids.length > 0 && vids.every((e) => e.detail.video === 'letter-jan27'));
  await ctx.close();

  // ── 2. Same browser later visits other pages: track.js follows ───────────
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
  check('site: time_on_page + scroll_depth on leave', ev.some((e) => e.event === 'time_on_page' && e.path === '/reviews') && ev.some((e) => e.event === 'scroll_depth' && e.path === '/'), names(ev));
  check('site: home video play + sound with video id', ev.some((e) => e.event === 'video_play' && e.path === '/' && e.detail.video === 'got-a-letter') && JSON.stringify(ev.filter((e) => e.event === 'video_sound' && e.path === '/').map((e) => e.detail.on)) === '[true,false]', ev.filter((e) => /video/.test(e.event)));
  check('site: same visitor id, same tab session', new Set(ev.map((e) => e.body.visitor_id)).size === 1 && new Set(ev.map((e) => e.body.session_id)).size === 1);
  check('site: no section events off the letter page', !ev.some((e) => /^section_/.test(e.event) && e.path !== '/q/abc1234'));
  check('site pages: no console errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 2b. "LRG Homes" link → main page without the letter video ────────────
  await clear();
  ({ ctx, page } = await newPhone(browser));
  await page.goto(BASE + '/q/abc1234?look=daylight');
  await page.waitForSelector('#photo:not([hidden])');
  await page.click('#homeLink');
  await page.waitForURL((u) => new URL(u).pathname === '/');
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await sleep(400);
  check('from letter: param gone from the address bar', new URL(page.url()).search === '' && !/abc1234/.test(page.url()), page.url());
  check('from letter: html.from-letter set', await page.evaluate(() => document.documentElement.classList.contains('from-letter')));
  check('from letter: no letter video in the hero', !(await visible(page, '#intro')) && !(await visible(page, '.hero-std')));
  check('from letter: review + rating + call in the hero', (await visible(page, '#heroAlt .hero-review')) && (await txt(page, '#heroAlt .hero-review footer strong')) === 'Bill D.' && (await visible(page, '#heroAlt .hero-call')) && (await page.getAttribute('#heroAlt .hero-call', 'href')) === 'tel:+16506803671');
  // Ryan 12-9: letter visitors call the letter's own line on the main page (B here), every call link but the one marked "website line".
  check('from letter: call links use the letter line', await page.evaluate(() => {
    const all = [...document.querySelectorAll('a[href^="tel:"]')];
    return all.every((a) => a.hasAttribute('data-keep-line') ? a.getAttribute('href') === 'tel:+16506703914' : a.getAttribute('href') === 'tel:+16506803671' && !/670-3914/.test(a.textContent));
  }));
  check('from letter: headline unchanged', (await txt(page, '.hero h1')) === 'I buy houses in the South Bay and bring them back to life.');
  check('from letter: no horizontal scroll', await noHScroll(page));
  await shot(page, '17-home-from-letter');
  await page.reload();
  await sleep(300);
  check('from letter: survives a reload in the same tab', await page.evaluate(() => document.documentElement.classList.contains('from-letter')));
  await sleep(300);
  ev = await events();
  const hl = ev.find((e) => e.event === 'link_click' && e.path === '/q/abc1234' && /from=letter/.test(e.detail.href));
  check('from letter: link_click recorded, no code in its href', hl && !/abc1234/.test(hl.detail.href), ev.filter((e) => e.event === 'link_click'));
  check('from letter: no Google / Facebook request carries the code', !googleHits.some((h) => /abc1234/i.test(h.url + ' ' + h.post + ' ' + JSON.stringify(h.headers))));
  check('from letter: home page no console errors', page.errors.length === 0, page.errors);
  await ctx.close();
  // Normal visitor: the page exactly as before.
  ({ ctx, page } = await newPhone(browser));
  await page.goto(BASE + '/');
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await sleep(400);
  check('normal visitor: no from-letter class', !(await page.evaluate(() => document.documentElement.classList.contains('from-letter'))));
  check('normal visitor: letter video in the hero, no alternate', (await visible(page, '#intro')) && !(await visible(page, '#heroAlt')));
  check('normal visitor: video call button keeps its tracking tag', (await page.getAttribute('.hero-std .hero-call', 'data-video-call')) === 'got-a-letter');
  await shot(page, '16-home-normal');
  check('normal visitor: no console errors', page.errors.length === 0, page.errors);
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

  // ── 4. No photo, no year, no county facts (Android) ─────────────────────
  await clear();
  ({ ctx, page } = await newPhone(browser, { ua: ANDROID_UA }));
  await page.goto(BASE + '/q/nophoto?look=daylight');
  await page.waitForSelector('#addr:not([hidden])');
  await sleep(300);
  await shot(page, '09-nophoto-top');
  check('nophoto: headline with street name', (await txt(page, '#headline')) === "Hi, I'm Ryan. I'm the one who wrote to you about your building on Oak Avenue.");
  check('nophoto: address block', (await txt(page, '#addrStreet')) === '456 Oak Ave' && (await txt(page, '#addrCity')) === 'Santa Clara, CA 95050');
  check('nophoto: no photo area', await page.evaluate(() => document.getElementById('photo').hidden));
  check('nophoto: map shown, no county table, no source line', (await visible(page, '#mapBox')) && !(await visible(page, '#facts')) && !(await visible(page, '#factsSrc')));
  check('Android sms link', (await page.getAttribute('#textBtn', 'href')) === 'sms:+16506803671?body=Hi%20Ryan%2C%20I%20got%20your%20letter%20about%20456%20Oak%20Ave.');
  check('nophoto: nearby hidden', await page.evaluate(() => document.getElementById('sNearby').hidden));
  check('nophoto: no horizontal scroll', await noHScroll(page));
  // Check-back with only a note: name and phone left out of the event.
  await page.click('#chips .chip >> nth=0');
  check('nophoto: building prefilled in the check-back form', (await page.inputValue('#bd-cb')) === '456 Oak Ave, Santa Clara');
  await page.fill('#bd-cb', '');
  await page.fill('#nt-cb', 'Call after March');
  await page.click('#form-cb .btn-submit');
  check('nophoto: note-only thank-you without a name', (await txt(page, '#cbThanks')) === "Got it. I'll reach out around " + monthAhead(3) + '.', await txt(page, '#cbThanks'));
  await sleep(300);
  ev = await events();
  const cb2 = ev.find((e) => e.event === 'checkback_contact');
  check('nophoto: checkback_contact omits empty fields', cb2 && JSON.stringify(Object.keys(cb2.detail).sort()) === '["elapsed_ms","hp","note","when"]' && cb2.detail.when === '3m' && cb2.detail.note === 'Call after March', cb2 && cb2.detail);
  const dl2 = await page.evaluate(() => JSON.stringify(Array.from(window.dataLayer, (a) => Array.from(a))));
  check('nophoto: Google gets version A, test false', /"letter_scan",\{"letter_campaign":"mf-jan-2027","letter_version":"A","letter_test":false,"letter_warm":"no"\}/.test(dl2), dl2);
  check('nophoto: no console errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 5. Opted out already ─────────────────────────────────────────────────
  ({ ctx, page } = await newPhone(browser));
  await page.goto(BASE + '/q/optout1?look=daylight');
  await page.waitForSelector('#optedOut:not([hidden])');
  await sleep(300);
  await shot(page, '10-opted-out');
  const oo = await txt(page, '#optedOutBox');
  check('opted out: only the done line + number', await page.evaluate(() => document.getElementById('page').hidden) && oo.startsWith("Done. You're off my list for good. You won't get any more letters from me about 789 Elm St.") && oo.includes('(650) 680-3671') && !/sorry/i.test(oo), oo);
  check('opted out: no console errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 6. General page: no code, unknown code, API down / slow ──────────────
  for (const [url, file, why] of [['/letter', '11a-general-no-code', 'no code in URL'], ['/q/zzzzzzz', '11-unknown-code', 'unknown code'], ['/q/apidown', '12-api-down', 'api 502'], ['/q/apislow', '13-api-timeout', 'api 502 timeout']]) {
    const c = url.split('/').pop();
    await clear();
    ({ ctx, page } = await newPhone(browser));
    await page.goto(BASE + url + '?debug=1&look=daylight');
    await page.waitForFunction((w) => document.getElementById('debugLine').textContent.includes(w), why, { timeout: 9000 }).catch(() => {});
    await sleep(300);
    await shot(page, file);
    check(c + ': general headline', (await txt(page, '#headline')) === "Hi, I'm Ryan. I'm the one who wrote to you about your building.");
    check(c + ': no photo, no address, no building section', await page.evaluate(() => document.getElementById('photo').hidden && document.getElementById('addr').hidden && document.getElementById('sBuilding').hidden));
    check(c + ': default number + email', (await page.getAttribute('#callBtn', 'href')) === 'tel:+16506803671' && (await txt(page, '#ctaNum')) === '(650) 680-3671' && (await page.getAttribute('#emailBtn', 'href')) === 'mailto:ryansvj@lrghomes.com?subject=About%20my%20building');
    check(c + ': debug line', (await txt(page, '#debugLine')).includes(why), await txt(page, '#debugLine'));
    check(c + ': no horizontal scroll', await noHScroll(page));
    if (c === 'zzzzzzz') {
      await page.click('#opt-number .row-btn');
      check('general: offer form building box empty', (await page.inputValue('#bd-number')) === '');
      await page.fill('#nm-number', 'Dee Sample');
      await page.fill('#ph-number', '4085551234');
      await page.click('#form-number .btn-submit');
      await sleep(400);
      check('general: offer form backup lead posted', (await leads()).some((l) => l.phone === '+14085551234' && l.fullName === 'Dee Sample'), await leads());
      // Check-back on the general page: shown like the other forms; with a phone it goes through the backup lead.
      await page.click('#chips .chip >> nth=1');
      check('general: check-back form shown, building empty', (await visible(page, '#form-cb')) && (await page.inputValue('#bd-cb')) === '');
      await page.fill('#nm-cb', 'Eve Sample');
      await page.fill('#ph-cb', '650 555 0123');
      await page.fill('#nt-cb', 'Maybe next year');
      await sleep(300);
      await page.click('#form-cb .btn-submit');
      await sleep(400);
      const L = (await leads()).find((l) => l.phone === '+16505550123');
      check('general: check-back backup lead (name, phone, timing, note)', L && L.fullName === 'Eve Sample' && /reach out around .* \(6m\)/.test(L.message) && /Note: Maybe next year/.test(L.message) && L.smsConsent === false && Number(L._t) > 0, L);
      check('general: check-back thank-you', (await txt(page, '#cbThanks')) === "Got it, Eve. I'll reach out around " + monthAhead(6) + '.');
      await page.click('#callBtn').catch(() => {});
      await sleep(300);
      check('unknown code: taps still recorded', (await events()).some((e) => e.event === 'tap_call'));
      check('unknown code: checkback_contact still recorded against the scanned code', (await events()).some((e) => e.event === 'checkback_contact' && e.body.code === 'zzzzzzz'));
    }
    if (c === 'letter') {
      // No code at all: a check-back with only a name has nowhere to go, so nothing is sent anywhere.
      const n0 = (await leads()).length;
      await page.click('#chips .chip >> nth=2');
      await page.fill('#nm-cb', 'Fay Sample');
      await page.click('#form-cb .btn-submit');
      await sleep(400);
      check('no code: name-only check-back sends nothing (no lead, no event)', (await leads()).length === n0 && (await events()).length === 0);
      check('no code: name-only check-back still thanks them', (await txt(page, '#cbThanks')).startsWith('Got it, Fay.'));
      await page.click('#optoutLink');
      check('no code: opt-out asks about "your building"', (await txt(page, '#optoutBox p')) === 'Take your building off my list?');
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
  await page.goto(BASE + '/?from=letter');
  await sleep(300);
  check('no storage: main page still gets the alternate hero', await page.evaluate(() => document.documentElement.classList.contains('from-letter')));
  check('no storage: main page no errors', page.errors.length === 0, page.errors);
  await ctx.close();

  // ── 8. Desktop 1440 + night look ─────────────────────────────────────────
  {
    const c2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await c2.route(/googletagmanager|facebook/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    const p2 = await c2.newPage();
    const errs = []; p2.on('pageerror', (e) => errs.push(String(e)));
    await p2.goto(BASE + '/q/abc1234');
    await p2.waitForSelector('#photo:not([hidden])');
    await sleep(300);
    if (SHOTS) await p2.screenshot({ path: path.join(OUT, '14-desktop-1440.png') });
    check('desktop: no horizontal scroll', await noHScroll(p2));
    check('desktop: Android-style sms link off iOS', /^sms:\+16506803671\?body=/.test(await p2.getAttribute('#textBtn', 'href')));
    check('desktop: no page errors', errs.length === 0, errs);
    await c2.close();
  }
  {
    const { ctx: c3, page: p3 } = await newPhone(browser);
    await p3.goto(BASE + '/q/abc1234?look=night');
    await p3.waitForSelector('#photo:not([hidden])');
    await sleep(400);
    await shot(p3, '15-owner-night');
    await c3.close();
  }

  // ── Google never saw a code ──────────────────────────────────────────────
  const codeRe = /abc1234|nophoto|optout1|zzzzzzz|apidown|apislow/i;
  const leaks = googleHits.filter((h) => codeRe.test(h.url) || codeRe.test(h.post) || Object.values(h.headers).some((v) => codeRe.test(v)));
  check('no request to a Google / Facebook host carries a code (url, headers, body)', leaks.length === 0, leaks.map((h) => h.url.slice(0, 200)));
  console.log('Third-party requests seen:', googleHits.length, [...new Set(googleHits.map((h) => new URL(h.url).host))].join(', '));

  await browser.close();
  console.log(`\n${passes} PASS, ${fails} FAIL` + (fails ? '\nFailed: ' + failed.join(' | ') : ''));
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); console.log(`\n${passes} PASS, ${fails + 1} FAIL (crashed)`); process.exit(1); });
