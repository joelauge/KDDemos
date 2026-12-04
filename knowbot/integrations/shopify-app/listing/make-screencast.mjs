#!/usr/bin/env node
// KnowBot's screencast for the Shopify App Store review: 1920 x 1080, 30 fps, H.264 + AAC, MP4 with faststart.
//
//   node integrations/shopify-app/listing/make-screencast.mjs                 # record the real UI, then render it all
//   node integrations/shopify-app/listing/make-screencast.mjs --render        # render again from the last recording
//   VO=<dir> node …/make-screencast.mjs                                        # the owner's voice-over (vo.mp3, vo.json)
//
// The parts, in order (each rendered to its own MP4, then joined with ffmpeg):
//   1. intro      the owner's voice-over over a montage of the real UI (stills captured here), with its words as
//                 subtitles. The "typical AI chatbot" is a plain, unbranded mock, labelled as such.
//   2. merchant   a real recording of the app home on the dev server: plan, what KnowBot found, build, Try your bot,
//                 the questions check, Chat appearance, Go live, plan and billing
//   3. customer   a real recording of the storefront: the chat bubble, homepage search, voice mode, a product page, then
//                 the order in Stats & Leads
//   4. end card
// Recording: the dev server and its fakes only (studio/test/dev-server.mjs: fake Shopify, fake model, fake knowDrive),
// the fictional Lumen Bikes store (store-page.mjs, product-art.mjs). Frames are captured from the page at 1920 x 930
// (a 1280 x 620 page at scale 1.5) about 20 times a second; a drawn cursor shows each move and click; the step captions
// are a band under the page (1920 x 150), rendered by Playwright. Nothing on screen holds a login, a key, a token or a
// real person's e-mail; the Shopify admin and theme editor are never shown or imitated (captions say what to do there).
// Output: out/screencast/ (gitignored): knowbot-screencast.mp4, -contact.png (a frame every 15 s), -chapters.txt.
import path from 'node:path';
import { promises as fsp, readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.env.KB_VIDEO_OUT ? path.resolve(process.env.KB_VIDEO_OUT) : path.join(__dirname, 'out', 'screencast');
const REC = path.join(OUT, 'rec');
const STILLS = path.join(OUT, 'stills');
const PARTS = path.join(OUT, 'parts');
const VO_DIR = process.env.VO || path.resolve(__dirname, '../../../../../vo');
const FPS = 30;
// the recorded pages: 1920 x 930 frames. The app home is a 1080 x 523 page at scale 16/9 (its column fills the frame);
// the storefront and the Studio are 1280 x 620 at scale 1.5 (room for the chat panel). Same shape, so they cut together.
const APP = { width: 1080, height: 523, scale: 16 / 9 };
const SITE = { width: 1280, height: 620, scale: 1.5 };
const VW = SITE.width, VH = SITE.height, SCALE = SITE.scale;
const FW = 1920, FH = 1080, BAND = FH - VH * SCALE; // the caption band under the page: 150 px
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[screencast]', ...a);

// the KnowBot mark (web/app.html) and colours (web/app.css)
const MARK = (() => {
  const html = readFileSync(path.join(__dirname, '..', 'web', 'app.html'), 'utf8');
  const m = /<svg class="kb-mark"[\s\S]*?<\/svg>/.exec(html);
  if (!m) throw new Error('the KnowBot mark was not found in web/app.html');
  return m[0].replace('class="kb-mark"', 'class="mark"');
})();
const C = { ink: '#15151f', deep: '#2a2170', night: '#0b0b12', accent: '#6c5ce7', accent2: '#4b3fc4', lilac: '#b9affa', soft: '#efeefc', bg: '#fbfaff' };
const FONT_LINK = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=block">';
const FONT = "'Plus Jakarta Sans','Inter',system-ui,sans-serif";

// ------------------------------------------------------------------------------------------------ helpers
function run(cmd, args, { quiet = true } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; if (!quiet) process.stderr.write(d); });
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} ${args.slice(0, 6).join(' ')}… exited ${code}\n${err.slice(-2000)}`))));
  });
}
const ffmpeg = (args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const probeDuration = async (f) => Number((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f])).trim());
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const X264 = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 4)];
const AAC = ['-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'];

// ------------------------------------------------------------------------------------------------ the cursor
// A drawn arrow cursor and a click ring, on top of everything on the page (outside <body>, last in the document).
const CURSOR_JS = `(() => {
  if (window.__kbc) return;
  const st = { x: -60, y: -60 };
  let el = null, ring = null, raf = 0;
  const ensure = () => {
    if (!document.documentElement) return false;
    if (!el) {
      el = document.createElement('kb-cursor');
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;display:block;contain:layout';
      el.innerHTML = '<span style="position:absolute;left:-22px;top:-22px;width:44px;height:44px;border-radius:50%;border:3px solid rgba(108,92,231,.9);background:rgba(108,92,231,.18);opacity:0;transform:scale(.4);display:block"></span>'
        + '<svg width="26" height="30" viewBox="0 0 26 30" style="position:absolute;left:-3px;top:-2px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))"><path d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13.2 17 L21.5 17 Z" fill="#fff" stroke="#15151f" stroke-width="2" stroke-linejoin="round"/></svg>';
      ring = el.firstChild;
    }
    if (el.parentNode !== document.documentElement || el.nextSibling) document.documentElement.appendChild(el);
    el.style.transform = 'translate(' + st.x + 'px,' + st.y + 'px)';
    return true;
  };
  const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  window.__kbc = {
    set(x, y) { st.x = x; st.y = y; ensure(); },
    move(x, y, ms) {
      cancelAnimationFrame(raf); ensure();
      const x0 = st.x, y0 = st.y, t0 = performance.now();
      const step = (now) => { const k = Math.min(1, (now - t0) / ms), e = ease(k); st.x = x0 + (x - x0) * e; st.y = y0 + (y - y0) * e; ensure(); if (k < 1) raf = requestAnimationFrame(step); };
      raf = requestAnimationFrame(step);
    },
    press() { ensure(); ring.animate([{ opacity: 1, transform: 'scale(.4)' }, { opacity: 0.9, transform: 'scale(1)', offset: 0.5 }, { opacity: 0, transform: 'scale(1.35)' }], { duration: 520, easing: 'ease-out' }); },
    pos() { return { x: st.x, y: st.y }; },
  };
  const keep = () => { try { ensure(); } catch { /* */ } };
  document.addEventListener('DOMContentLoaded', keep); setInterval(keep, 400);
})();`;

// ------------------------------------------------------------------------------------------------ the recorder
// Captures the active page (CDP Page.captureScreenshot at scale 1.5, from the page's scroll position) in a loop; time
// runs only while recording (pause() cuts dead waits out). Captions are kept on the same clock.
class Recorder {
  constructor(name) {
    this.name = name; this.dir = path.join(REC, name, 'frames');
    this.frames = []; this.captions = []; this.chapters = [];
    this.acc = 0; this.since = 0; this.running = false; this.stopped = false;
    this.page = null; this.cdp = null; this.last = null; this.n = 0; this.writes = []; this.errs = 0;
    this.cursor = { x: 700, y: 330 };
  }
  async init() { await fsp.rm(path.join(REC, this.name), { recursive: true, force: true }); await fsp.mkdir(this.dir, { recursive: true }); this.loop = this.capture(); }
  now() { return this.acc + (this.running ? Date.now() - this.since : 0); }
  async use(page) {
    this.page = page; this.cdp = null;
    await page.bringToFront();
    this.cdp = await page.context().newCDPSession(page);
    await this.placeCursor();
  }
  async placeCursor() { await this.page.evaluate(({ x, y }) => window.__kbc?.set(x, y), this.cursor).catch(() => {}); }
  async grab() {
    const b = await this.page.screenshot({ type: 'jpeg', quality: 90, caret: 'initial', animations: 'allow', timeout: 5000 });
    return b.toString('base64');
  }
  async capture() {
    while (!this.stopped) {
      if (!this.running || !this.cdp) { await sleep(15); continue; }
      let data;
      try { data = await Promise.race([this.grab(), sleep(3000).then(() => { throw new Error('timed out'); })]); } catch (e) { if (this.errs++ < 5) log(`${this.name}: capture failed: ${e.message.split('\n')[0]}`); await sleep(30); continue; }
      if (!this.running) continue;
      this.push(data);
      await sleep(5);
    }
  }
  push(data) {
    const t = this.now();
    if (data === this.last) return;
    this.last = data;
    const f = `f${String(++this.n).padStart(6, '0')}.jpg`;
    this.frames.push({ f, t });
    this.writes.push(fsp.writeFile(path.join(this.dir, f), Buffer.from(data, 'base64')));
  }
  start() { this.since = Date.now(); this.running = true; }
  pause() { if (!this.running) return; this.acc = this.now(); this.running = false; }
  async resume() { if (this.running) return; await this.placeCursor(); try { const d = await this.grab(); this.since = Date.now(); this.running = true; this.push(d); } catch { this.since = Date.now(); this.running = true; } }
  caption(text, kicker = '') { const t = this.now(); if (/—/.test(text)) throw new Error(`em dash in a caption: ${text}`); this.captions.push({ t, text, kicker }); log(`${this.name} ${(t / 1000).toFixed(1)}s  ${text}`); }
  chapter(title) { this.chapters.push({ t: this.now(), title }); }
  async finish() {
    const end = this.now();
    this.pause(); this.stopped = true; await this.loop; await Promise.all(this.writes);
    await fsp.writeFile(path.join(REC, this.name, 'timeline.json'), JSON.stringify({ end, frames: this.frames, captions: this.captions, chapters: this.chapters }, null, 1));
    log(`${this.name}: ${(end / 1000).toFixed(1)} s, ${this.frames.length} frames`);
  }
}

// moves, clicks and typing that a viewer can follow
function actor(rec) {
  const centre = async (loc, dx = 0, dy = 0) => { const b = await loc.boundingBox(); if (!b) throw new Error('not visible'); return { x: b.x + b.width / 2 + dx, y: b.y + b.height / 2 + dy }; };
  const A = {
    async show(loc, block = 'center') {
      await loc.waitFor({ state: 'visible', timeout: 30000 });
      const b = await loc.boundingBox();
      const vh = rec.page.viewportSize().height;
      if (b && b.y >= 40 && b.y + Math.min(b.height, vh - 80) <= vh - 20) return;
      await loc.evaluate((el, bl) => el.scrollIntoView({ behavior: 'smooth', block: bl }), block);
      await sleep(900);
    },
    async scrollBy(dy, ms = 900) { await rec.page.evaluate((d) => window.scrollBy({ top: d, behavior: 'smooth' }), dy); await sleep(ms); },
    async scrollTo(y, ms = 900) { await rec.page.evaluate((d) => window.scrollTo({ top: d, behavior: 'smooth' }), y); await sleep(ms); },
    async moveTo(loc, { dx = 0, dy = 0, ms = 700, scroll = true } = {}) {
      if (scroll) await A.show(loc);
      const p = await centre(loc, dx, dy);
      const d = Math.hypot(p.x - rec.cursor.x, p.y - rec.cursor.y);
      const t = Math.round(Math.max(350, Math.min(ms, 250 + d * 0.9)));
      await rec.page.evaluate(({ x, y, t }) => window.__kbc?.move(x, y, t), { ...p, t });
      rec.cursor = p;
      await sleep(t + 80);
    },
    async click(loc, o = {}) {
      await A.moveTo(loc, o);
      await rec.page.evaluate(() => window.__kbc?.press());
      await sleep(160);
      await loc.click({ timeout: 15000 });
      await sleep(o.after ?? 350);
    },
    async type(loc, text, { delay = 55, clear = false } = {}) {
      await A.click(loc, { after: 150 });
      if (clear) { await loc.press('ControlOrMeta+a'); await loc.press('Backspace'); }
      await loc.pressSequentially(text, { delay });
      await sleep(250);
    },
    async park(xf = 0.86, yf = 0.82) { const v = rec.page.viewportSize(); const p = { x: v.width * xf, y: v.height * yf }; await rec.page.evaluate(({ x, y }) => window.__kbc?.move(x, y, 600), p); rec.cursor = p; await sleep(650); },
  };
  return A;
}

// ------------------------------------------------------------------------------------------------ recording
const SHOP = 'lumen-bikes.myshopify.com';
const STORE_HOST = 'lumen-bikes.example';
const SCOPES = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies';

async function waitFor(page, fn, arg, timeout = 60000) { try { await page.waitForFunction(fn, arg, { timeout }); return true; } catch { return false; } }

/** A square logo for the demo store (a monogram drawn here), as PNG bytes. */
async function logoPng(browser) {
  const p = await browser.newPage({ viewport: { width: 320, height: 320 } });
  await p.setContent(`<html><body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320"><rect width="320" height="320" rx="72" fill="#0f5f58"/>
    <g fill="none" stroke="#f2efe6" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"><circle cx="98" cy="196" r="46"/><circle cx="222" cy="196" r="46"/><path d="M98 196 L140 118 L196 118 L222 196 M140 118 L168 196 L98 196"/><path d="M124 98 h34 M188 104 l10 -14 h22"/></g></svg></body></html>`);
  const b = await p.screenshot({ type: 'png', omitBackground: false });
  await p.close();
  return b;
}

let storePort = 0;
const freePort = async () => { const net = await import('node:net'); return new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); }); };

async function record() {
  const { startDevServer } = await import('../../../studio/test/dev-server.mjs');
  const { signSessionToken } = await import('../../../server/test/fake-shopify.mjs');
  const { productSvg } = await import('./product-art.mjs');
  const { startStorePage } = await import('./store-page.mjs');
  const { bikeContent } = await import('./capture.mjs');
  await fsp.mkdir(STILLS, { recursive: true });
  delete process.env.KNOWDRIVE_API_KEY;
  const dev = await startDevServer({ speed: 3, shopify: true, studio: { shopifyQuestions: { paceMs: 30, concurrency: 6 } } });
  const F = dev.shopify;
  F.shop(SHOP).name = 'Lumen Bikes'; F.shop(SHOP).scope = SCOPES; F.shop(SHOP).primaryDomain = STORE_HOST;
  F.shop(SHOP).content = bikeContent();
  // a new install: no plan yet, and the storefront password on (a store that has not opened yet)
  F.shop(SHOP).subscription = null;
  const token = () => signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret });
  storePort = await freePort();
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${STORE_HOST} 127.0.0.1`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let store = null;
  const contexts = [];
  const ctx = async ({ viewport = { width: SITE.width, height: SITE.height }, scale = SITE.scale, mobile = false } = {}) => {
    const c = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: 'light', locale: 'en-US', permissions: ['microphone'], ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
    await c.addInitScript(CURSOR_JS);
    await c.exposeBinding('__kbIdToken', () => token());
    await c.route('**/*', (r) => {
      const u = new URL(r.request().url());
      if (u.hostname === '127.0.0.1' || u.protocol === 'data:' || u.protocol === 'blob:') return r.continue();
      if (u.hostname === STORE_HOST && u.protocol === 'http:') return r.continue();
      // a product card's link (the store's https address): the local store page
      if (u.hostname === STORE_HOST) return r.fulfill({ status: 302, headers: { location: `http://127.0.0.1:${storePort}${u.pathname}${u.search}` } });
      if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') return r.continue();
      if (u.hostname === 'cdn.shopify.com' && u.pathname.startsWith('/s/files/')) {
        const h = /files\/([a-z0-9-]+)\.svg/.exec(u.pathname)?.[1] || 'trail-pro';
        return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: productSvg(h) });
      }
      // App Bridge stand-in: shopify.idToken() hands out a fresh session token, as App Bridge does in the admin
      if (u.hostname === 'cdn.shopify.com') return r.fulfill({ status: 200, contentType: 'text/javascript', body: 'window.shopify = { idToken: () => window.__kbIdToken() };' });
      if (u.hostname === 'admin.shopify.com' || /myshopify\.com$/.test(u.hostname)) return r.fulfill({ status: 204, body: '' }); // never shown
      return r.abort();
    });
    contexts.push(c); return c;
  };
  const appUrl = (extra = '') => `${dev.url}/api/shopify/app?shop=${SHOP}&host=x&embedded=1&id_token=${token()}${extra}`;
  const settle = async (page) => {
    await page.waitForFunction(() => [...document.querySelectorAll('link[rel="stylesheet"]')].every((l) => l.media !== 'print'), null, { timeout: 15000 }).catch(() => {});
    await page.evaluate(async () => { try { await document.fonts.load('600 16px "Plus Jakarta Sans"'); await document.fonts.load('400 14px "Plus Jakarta Sans"'); } catch { /* */ } await document.fonts.ready; });
  };
  const still = async (page, name, loc, o = {}) => {
    const pos = await page.evaluate(() => window.__kbc?.pos()).catch(() => null);
    await page.evaluate(() => window.__kbc?.set(-80, -80)).catch(() => {});
    try { await stillRaw(page, name, loc, o); } finally { if (pos) await page.evaluate(({ x, y }) => window.__kbc?.set(x, y), pos).catch(() => {}); }
  };
  const stillRaw = async (page, name, loc, { pad = 0 } = {}) => {
    const f = path.join(STILLS, `${name}.png`);
    if (!loc) { await page.screenshot({ path: f }); return; }
    if (!pad) { await loc.screenshot({ path: f, animations: 'disabled' }); return; }
    const b = await loc.boundingBox();
    await page.screenshot({ path: f, clip: { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + 2 * pad, height: b.height + 2 * pad } });
  };
  const hideCursor = (page) => page.evaluate(() => window.__kbc?.set(-80, -80)).catch(() => {});

  try {
    // ================================================================ the merchant
    const M = new Recorder('merchant'); await M.init();
    const A = actor(M);
    const mc = await ctx({ viewport: { width: APP.width, height: APP.height }, scale: APP.scale });
    const P = await mc.newPage();
    P.on('response', async (r) => { if (/\/api\/shopify\/questions\/item/.test(r.url())) log('questions/item', r.status(), (await r.text().catch(() => '')).slice(0, 200)); });
    P.on('pageerror', (e) => log('page error:', e.message));
    await P.goto(appUrl('&kb_stay=1'), { waitUntil: 'domcontentloaded' });
    await P.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false', null, { timeout: 30000 });
    await settle(P);
    await M.use(P);
    M.start();
    M.chapter('Install: open KnowBot in your Shopify admin');
    M.caption('In your Shopify admin, open KnowBot', 'Install');
    await sleep(2600);
    M.chapter('Choose the plan');
    M.caption('Choose a plan to start', 'Plan');
    await A.park(0.84, 0.72);
    await sleep(2200);
    await A.moveTo(P.locator('#kb-plan-go'));
    M.caption('Approve the plan in Shopify, then come back', 'Plan');
    await P.evaluate(() => window.__kbc?.press());
    await sleep(2600);
    // the plan page is Shopify's own: not shown. The plan is approved there; the app opens again.
    M.pause();
    F.shop(SHOP).subscription = F.activeSub({ trialDays: 14, name: 'Pro' });
    await P.goto(appUrl('&plan_handle=pro'), { waitUntil: 'domcontentloaded' });
    await P.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false', null, { timeout: 30000 });
    await settle(P);
    await waitFor(P, () => document.querySelectorAll('#kb-scan-types .kb-type-n:not(.is-loading)').length >= 5, null, 30000);
    await sleep(300);
    await M.resume();
    M.chapter('What KnowBot found in your store');
    M.caption('KnowBot finds what is in your store', 'Step 1');
    await still(P, 'found', P.locator('#kb-scan'));
    await sleep(1200);
    await A.moveTo(P.locator('#kb-scan-types .kb-type').first(), { dx: 120 });
    await sleep(1800);
    await A.moveTo(P.locator('#kb-scan-types .kb-type').nth(4), { dx: 120 });
    await sleep(1600);
    M.caption('Untick anything it should leave out', 'Step 1');
    await A.click(P.locator('label[for="kb-t-blog"]'), { after: 1400 });
    await still(P, 'build-button', P.locator('#kb-scan'));
    M.caption('Then press Build your bot', 'Step 1');
    // the Admin API answers one item at a time, slowly, so the live view can be followed
    F.shop(SHOP).pageSize = 1; F.shop(SHOP).delayMs = 380;
    await A.click(P.locator('#kb-build-go'), { after: 300 });
    M.chapter('Building your bot');
    await waitFor(P, () => !document.getElementById('kb-run').hidden, null, 30000);
    M.caption('It reads your store live, type by type', 'Building');
    await A.park(0.88, 0.85);
    await A.show(P.locator('#kb-run'), 'start');
    let stillRun = false;
    for (let i = 0; i < 400; i++) {
      const s = await P.evaluate(() => ({ run: !document.getElementById('kb-run').hidden, learn: !document.getElementById('kb-learn')?.hidden, done: !document.getElementById('kb-done').hidden }));
      if (!stillRun && s.run && await P.evaluate(() => Number(document.getElementById('kb-run-read').textContent.replace(/,/g, '')) >= 6)) { await still(P, 'building', P.locator('#kb-run')); stillRun = true; }
      if (!s.run) break;
      await sleep(100);
    }
    F.shop(SHOP).delayMs = 0;
    await waitFor(P, () => !document.getElementById('kb-done').hidden, null, 120000);
    await sleep(300);
    const learning = await P.evaluate(() => !document.getElementById('kb-learn').hidden);
    if (learning) {
      M.caption('Then it learns each item, so every answer can quote it', 'Building');
      await A.show(P.locator('#kb-done'), 'start');
      await waitFor(P, () => document.getElementById('kb-learn').hidden && document.getElementById('kb-done-chip').textContent === 'Ready', null, 120000);
    } else {
      await waitFor(P, () => document.getElementById('kb-done-chip').textContent === 'Ready', null, 120000);
    }
    await A.show(P.locator('#kb-done'), 'start');
    M.chapter('Your bot knows Lumen Bikes');
    M.caption('Your bot knows Lumen Bikes', 'Ready');
    await sleep(600);
    await still(P, 'done', P.locator('#kb-done'));
    await sleep(2600);

    // ---- Try your bot
    M.chapter('Try your bot');
    M.caption('Try your bot: ask about a product', 'Try your bot');
    await A.show(P.locator('#kb-try'), 'start');
    const ask = async (q) => {
      await A.type(P.locator('#kb-q'), q, { clear: true });
      await A.click(P.locator('#kb-ask-go'), { after: 200 });
      await waitFor(P, (qq) => (document.querySelector('#kb-answer .kb-a-q')?.textContent || '').includes(qq) && /Answered|Not in your store/.test(document.querySelector('#kb-answer .kb-chip')?.textContent || ''), q, 30000);
      await waitFor(P, () => [...document.querySelectorAll('#kb-answer .kb-prods img')].every((i) => i.complete), null, 10000);
      await sleep(300);
    };
    await ask('How much is the Trail Pro?');
    M.caption('The product card first, then the answer and its sources', 'Try your bot');
    await A.park(0.9, 0.5);
    await A.show(P.locator('#kb-answer'), 'start');
    await sleep(3000);
    await A.scrollBy(260, 1200);
    await sleep(2400);
    M.caption('Ask about a category', 'Try your bot');
    await A.show(P.locator('#kb-try'), 'start');
    await ask('Do you carry city bikes?');
    await A.park(0.9, 0.5);
    await A.show(P.locator('#kb-answer'), 'start');
    await sleep(3200);
    await A.scrollBy(240, 1100);
    await sleep(2200);
    M.caption('Off-topic? It says so instead of guessing', 'Try your bot');
    await A.show(P.locator('#kb-try'), 'start');
    await A.click(P.locator('#kb-sugs .kb-sug.is-off'), { after: 200 });
    await waitFor(P, () => /Not in your store/.test(document.querySelector('#kb-answer .kb-chip')?.textContent || ''), null, 30000);
    await sleep(400);
    await A.park(0.9, 0.5);
    await A.show(P.locator('#kb-answer'), 'center');
    await still(P, 'try-refused', P.locator('#kb-try'));
    await sleep(3200);

    // ---- the questions check
    M.chapter('Check against 100 shopper questions');
    await A.show(P.locator('#kb-qs'), 'start');
    M.caption('Check your bot against 100 common shopper questions', 'Questions check');
    await sleep(1500);
    await A.click(P.locator('#kb-qs-start'), { after: 400 });
    await waitFor(P, () => !document.getElementById('kb-qs-running').hidden, null, 20000);
    M.caption('It asks each one, the way a shopper would', 'Questions check');
    await A.park(0.9, 0.8);
    await sleep(3800);
    M.pause();
    if (!await waitFor(P, () => !document.getElementById('kb-qs-review').hidden, null, 300000)) throw new Error('the questions check did not finish');
    await A.show(P.locator('#kb-qs'), 'start');
    await sleep(500);
    await M.resume();
    M.caption('Your to-do list: the questions it could not answer', 'Questions check');
    await still(P, 'qs-review', P.locator('#kb-qs'));
    await sleep(2400);
    await A.scrollBy(300, 1400);
    await sleep(2000);
    const firstNF = P.locator('#kb-qs-list .kb-qi.is-not_found').first();
    const qid = (await firstNF.getAttribute('id')).replace('kb-qi-', '');
    M.caption('Open one: KnowBot drafts an answer for you to finish', 'Questions check');
    await A.click(P.locator(`#kb-qr-${qid}`), { after: 900 });
    await A.show(P.locator(`#kb-qi-${qid}`), 'start');
    await sleep(700);
    await still(P, 'qs-item', P.locator(`#kb-qi-${qid}`));
    await sleep(1600);
    M.caption('Fill in the blanks, then Approve', 'Questions check');
    const ta = P.locator(`#kb-qa-${qid}`);
    const draft = await ta.inputValue();
    const blanks = [...draft.matchAll(/\[[^\]\n]+\]/g)];
    await A.click(ta, { after: 200 });
    if (blanks.length) {
      // select each blank and type over it, the way the merchant would
      let text = draft;
      for (let i = 0; i < blanks.length; i++) {
        const m = /\[[^\]\n]+\]/.exec(text);
        if (!m) break;
        await ta.evaluate((el, [s, e]) => { el.focus(); el.setSelectionRange(s, e); }, [m.index, m.index + m[0].length]);
        await sleep(450);
        const fill = blankFill(m[0]);
        await P.keyboard.type(fill, { delay: 60 });
        text = text.slice(0, m.index) + fill + text.slice(m.index + m[0].length);
        await sleep(400);
      }
    } else {
      await P.keyboard.press('End');
      await P.keyboard.type(' Email us any time.', { delay: 55 });
    }
    await sleep(700);
    dev.kd.hold(/\/answers\//);
    await A.click(P.locator(`#kb-qi-${qid} button`, { hasText: 'Approve and add to your bot' }), { after: 600 });
    await waitFor(P, () => !document.getElementById('kb-qs-mine').hidden, null, 15000);
    M.caption('It is learning your answer', 'Questions check');
    if (await P.locator('#kb-qs-mine-go').isVisible()) await A.click(P.locator('#kb-qs-mine-go'), { after: 500 });
    else await A.click(P.locator('#kb-qs-tabs button', { hasText: 'Added by you' }), { after: 500 });
    await A.click(P.locator(`#kb-qr-${qid}`), { after: 500 });
    await A.show(P.locator(`#kb-qi-${qid}`), 'center');
    await A.park(0.92, 0.85);
    await sleep(3200);
    dev.kd.release();
    await waitFor(P, (id) => document.getElementById(`kb-qst-${id}`)?.textContent === 'Added by you · Ready', qid, 30000);
    M.caption('Ready: your bot now uses your answer', 'Questions check');
    await sleep(3400);

    // ---- Chat appearance
    M.chapter('Chat appearance');
    await A.show(P.locator('#kb-look'), 'start');
    await waitFor(P, () => !!document.getElementById('kb-look-title').placeholder, null, 20000);
    M.caption('Chat appearance: give your chat a name', 'Chat appearance');
    await sleep(800);
    await A.type(P.locator('#kb-look-title'), 'Trail Guide', { delay: 80 });
    await sleep(900);
    await A.type(P.locator('#kb-look-sub'), 'Bikes, sizes and shipping', { delay: 45 });
    await sleep(600);
    M.caption('Pick your colour', 'Chat appearance');
    await A.show(P.locator('#kb-look-accent'), 'center');
    await A.type(P.locator('#kb-look-accent'), '#0f766e', { delay: 110, clear: true });
    await P.locator('#kb-look-accent').press('Tab');
    await sleep(1600);
    M.caption('Add your logo. The preview follows as you go', 'Chat appearance');
    const logo = await logoPng(browser);
    await A.moveTo(P.locator('#kb-look-pick'));
    await P.evaluate(() => window.__kbc?.press());
    const [chooser] = await Promise.all([P.waitForEvent('filechooser', { timeout: 10000 }), P.locator('#kb-look-pick').click()]);
    await chooser.setFiles({ name: 'lumen-logo.png', mimeType: 'image/png', buffer: logo });
    await waitFor(P, () => /Logo ready/.test(document.getElementById('kb-look-status').textContent), null, 10000);
    await sleep(900);
    await A.click(P.locator('label[for="kb-look-launcher"]'), { after: 900 });
    await A.show(P.locator('.kb-look-prev'), 'center');
    await A.moveTo(P.locator('#kb-look-preview'), { dx: 60 });
    await sleep(2200);
    M.caption('Press Save. Your store\'s chat changes, no theme edits', 'Chat appearance');
    await A.click(P.locator('#kb-look-save'), { after: 300 });
    await waitFor(P, () => /^Saved\./.test(document.getElementById('kb-look-status').textContent), null, 15000);
    await sleep(2400);

    // ---- Go live
    M.chapter('Go live on your store');
    await A.show(P.locator('#kb-status'), 'start');
    M.caption('Go live: your bot stays private until your store opens', 'Go live');
    await A.moveTo(P.locator('#kb-store-state'), { dx: 140 });
    await sleep(3000);
    const embedRow = P.locator('#kb-list .kb-item').nth(1);
    await A.moveTo(embedRow, { dx: 120 });
    M.caption('In the theme editor, turn on the Chat and search app embed, then Save', 'Go live');
    await sleep(4200);
    // the theme editor is Shopify's own: not shown. The store opens (password off) and a shopper's visit shows the
    // embed is on; the app home sees it on its next check.
    M.pause();
    F.shop(SHOP).password = false;
    const status = await (await fetch(`${dev.url}/api/shopify/status`, { headers: { authorization: `Bearer ${token()}` } })).json();
    const botId = status.bot.id;
    store = await startStorePage({ api: dev.url, bot: botId, port: storePort });
    // the store on loopback: a secure context, like a real store on https (voice mode needs the microphone)
    const storeUrl = `http://127.0.0.1:${store.port}`;
    {
      const c = await ctx(); const pg = await c.newPage();
      await pg.goto(`${storeUrl}/`, { waitUntil: 'load' });
      await pg.waitForSelector('.kb-launcher', { timeout: 20000 }).catch(() => {});
      await sleep(1500); await c.close();
    }
    await P.reload({ waitUntil: 'domcontentloaded' });
    await P.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false', null, { timeout: 30000 });
    await settle(P);
    await waitFor(P, () => !document.getElementById('kb-done').hidden && /Live/.test(document.getElementById('kb-store-state')?.innerText || ''), null, 30000);
    await P.evaluate(() => document.getElementById('kb-status').scrollIntoView({ block: 'start' }));
    await sleep(400);
    await M.resume();
    M.caption('Once your store is open and the embed is on, your bot is live', 'Go live');
    await A.moveTo(P.locator('#kb-store-state'), { dx: 140 });
    await sleep(3200);
    M.chapter('Plan and billing, sale tracking');
    M.caption('Plan and billing: Manage plan opens Shopify\'s plan page', 'Plan and billing');
    await A.moveTo(P.locator('#kb-list a', { hasText: 'Manage plan' }));
    await sleep(3400);
    M.caption('Sale tracking is connected: orders after a chat are counted', 'Sale tracking');
    await A.moveTo(P.locator('#kb-list .kb-item').nth(3), { dx: 100 });
    await sleep(3600);
    await still(P, 'golive', P.locator('#kb-status'));
    await M.finish();

    // KnowBot Studio for this bot (the app's "More settings in KnowBot Studio"): its link, exchanged for the owner's token
    const { studioUrl } = await (await fetch(`${dev.url}/api/shopify/studio`, { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: '{}' })).json();
    const su = new URL(studioUrl);
    const trial = await (await fetch(`${dev.url}/api/studio/trials/${su.searchParams.get('t')}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ k: su.searchParams.get('k') }) })).json();
    // Homepage search is published in the Studio (the theme embed's "Homepage search" box shows it on the store)
    const pub = await fetch(`${dev.url}/api/studio/trials/${trial.trialId}/site`, { method: 'POST', headers: { authorization: `Bearer ${trial.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ published: true, regenerate: true }) });
    log('Homepage search published:', pub.status);

    // ================================================================ the customer
    const S = new Recorder('customer'); await S.init();
    const B = actor(S);
    const sc = await ctx();
    const W = await sc.newPage();
    await W.goto(`${storeUrl}/`, { waitUntil: 'load' });
    await W.waitForSelector('.kb-launcher', { timeout: 20000 });
    await W.waitForFunction(() => [...document.querySelectorAll('.kb-launcher img')].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
    await sleep(800);
    S.cursor = { x: VW * 0.55, y: VH * 0.6 };
    await S.use(W);
    S.start();
    S.chapter('The storefront chat');
    S.caption('On your storefront: your chat, in your colours', 'Storefront');
    await still(W, 'store-home', null);
    await sleep(2200);
    await B.click(W.locator('.kb-launcher'), { after: 1200 });
    const askChat = async (q) => {
      const n = await W.locator('.kb-msg.kb-bot:not(.kb-greet):not(.kb-pending)').count();
      await B.type(W.locator('.kb-input'), q, { delay: 60 });
      await sleep(250);
      await W.press('.kb-input', 'Enter');
      await W.waitForFunction((k) => document.querySelectorAll('.kb-msg.kb-bot:not(.kb-greet):not(.kb-pending)').length > k, n, { timeout: 30000 }).catch(() => null);
      await W.waitForFunction(() => [...document.querySelectorAll('.kb-prod-media img')].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
      await sleep(500);
    };
    S.caption('A shopper asks about a product', 'Storefront');
    await askChat('How much is the Trail Pro?');
    S.caption('The product card comes first, then the answer and its source', 'Storefront');
    await B.park(0.45, 0.7);
    await sleep(3800);
    await still(W, 'store-trail', null);
    await still(W, 'panel-trail', W.locator('.kb-panel--widget'));
    S.caption('Policy questions are answered from your own pages', 'Storefront');
    await askChat('What is your return policy?');
    await B.park(0.45, 0.7);
    await sleep(3800);
    await still(W, 'panel-policy', W.locator('.kb-panel--widget'));
    S.caption('Not in your store? It says so, it never guesses', 'Storefront');
    await askChat('Do you rent bikes?');
    await B.park(0.45, 0.7);
    await sleep(3800);
    await still(W, 'panel-honest', W.locator('.kb-panel--widget'));
    await still(W, 'refusal', W.locator('.kb-msg.kb-refused').last(), { pad: 14 });
    await still(W, 'store-honest', null);

    // homepage search, then voice mode from its mic
    S.chapter('Homepage search and voice');
    S.pause();
    const H = await sc.newPage();
    await H.goto(`${storeUrl}/search`, { waitUntil: 'load' });
    const box = H.locator('knowbot-overlay #kb-q');
    await box.waitFor({ state: 'visible', timeout: 20000 });
    await sleep(800);
    await S.use(H);
    await S.resume();
    S.caption('Homepage search answers too', 'Storefront');
    await sleep(1500);
    await B.type(box, 'Bikes for kids?', { delay: 70 });
    await box.press('Enter');
    await H.waitForFunction(() => { const r = document.querySelector('knowbot-overlay')?.shadowRoot || document; const a = r.querySelector('.answer'); return a && !a.hidden && /Sources/i.test(a.textContent || ''); }, null, { timeout: 30000 }).catch(() => log('search: no answer'));
    await sleep(1200);
    await H.evaluate(() => { const r = document.querySelector('knowbot-overlay')?.shadowRoot || document; r.querySelector('.answer')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    await B.park(0.92, 0.8);
    await sleep(4500);
    await still(H, 'search', null);
    S.caption('Shoppers can talk to it too', 'Voice');
    const mic = H.locator('knowbot-overlay .mic');
    await H.evaluate(() => { const r = document.querySelector('knowbot-overlay')?.shadowRoot || document; r.querySelector('#kb-q')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    await sleep(600);
    await B.click(mic, { after: 1500 });
    const vin = H.locator('knowbot-overlay .kbvm input');
    await vin.waitFor({ state: 'visible', timeout: 20000 });
    await sleep(1200);
    await B.type(vin, 'How much is the Commuter Lite?', { delay: 60 });
    await vin.press('Enter');
    await H.locator('knowbot-overlay .kbvm-prods a.kb-prod').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => log('voice: no product card'));
    await B.park(0.92, 0.8);
    await sleep(4200);
    await still(H, 'voice', null);

    // a product card opens the product page
    S.chapter('Product page and order');
    S.caption('A product card opens the product page', 'Storefront');
    const card = H.locator('knowbot-overlay .kbvm-prods a.kb-prod').first();
    await B.moveTo(card);
    await H.evaluate(() => window.__kbc?.press());
    await sleep(160);
    const [pop] = await Promise.all([sc.waitForEvent('page', { timeout: 15000 }), card.click()]);
    S.pause();
    await pop.waitForLoadState('load');
    await pop.waitForSelector('.add', { timeout: 20000 });
    await sleep(700);
    const cid = new URL(pop.url()).searchParams.get('kb_cid');
    const handle = /products\/([a-z0-9-]+)/.exec(pop.url())?.[1] || 'commuter-lite';
    await S.use(pop);
    await S.resume();
    await sleep(2000);
    S.caption('The shopper buys after the chat', 'Storefront');
    await B.click(pop.locator('.add'), { after: 1800 });
    S.pause();
    // the order: the store's web pixel reports it with the click id from the chat's link (as Shopify does at checkout)
    const order = async (c, n, total, title) => {
      if (!c) return log(`no click id for order ${n}`);
      const r = await fetch(`${dev.url}/api/v1/bots/${botId}/sale`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ cid: c, order: String(n), total, currency: 'USD', via: 'pixel', items: [{ title, quantity: 1 }] }) });
      log('order', n, r.status, (await r.text()).slice(0, 120));
    };
    await order(cid, 1001, handle === 'commuter-lite' ? '799.00' : '1299.00', handle === 'commuter-lite' ? 'Commuter Lite' : 'Trail Pro');
    // the Trail Pro card in the chat bubble, clicked too (a second order from another chat)
    const tcard = W.locator('.kb-msg a.kb-prod').first();
    const href = await tcard.getAttribute('href').catch(() => null);
    const cid2 = href ? new URL(href).searchParams.get('kb_cid') : null;
    if (cid2) { const [p2] = await Promise.all([sc.waitForEvent('page', { timeout: 10000 }).catch(() => null), tcard.click().catch(() => {})]); await p2?.close().catch(() => {}); await order(cid2, 1002, '1299.00', 'Trail Pro'); }

    // KnowBot Studio, Stats & Leads (the app's "More settings in KnowBot Studio"), signed in by its link
    const stc = await ctx();
    await stc.addInitScript((t) => { try { localStorage.setItem('kb-landing', 'skip'); localStorage.setItem('knowbot-theme', 'light'); localStorage.setItem('kb-studio:v1', JSON.stringify({ trial: { id: t.trialId, token: t.token, expiresAt: t.expiresAt }, ui: { view: 'bot' }, milestones: { firstFile: 1, firstReady: 1, firstCited: 1 } })); } catch { /* */ } }, trial);
    const T = await stc.newPage();
    await T.goto(`${dev.studioUrl}#stats?range=7`, { waitUntil: 'domcontentloaded' });
    await T.waitForSelector('#kb-sales', { timeout: 30000 });
    await T.waitForFunction(() => !document.querySelector('.kb-stats-body[aria-busy]'), null, { timeout: 15000 }).catch(() => {});
    await settle(T);
    await sleep(800);
    await S.use(T);
    await S.resume();
    S.chapter('Stats & Leads: chats that led to orders');
    S.caption('See which chats lead to orders, in Stats & Leads', 'Stats & Leads');
    await sleep(2200);
    await B.show(T.locator('#kb-sales'), 'start');
    await sleep(2400);
    // the orders table at the bottom of the frame (the CRM card under it names other services: kept out of view)
    await T.locator('#kb-sales').evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'end' }));
    await sleep(1000);
    const orders = T.locator('#kb-sales').getByText('Orders after a click', { exact: false }).last();
    await B.moveTo(orders, { dx: 60, scroll: false });
    await sleep(4500);
    await still(T, 'sales', null);
    await S.finish();

    // ---- phone stills for the intro: Homepage search and voice mode
    try {
      const c = await ctx({ viewport: { width: 390, height: 844 }, scale: 2, mobile: true }); const page = await c.newPage();
      await page.goto(`${storeUrl}/search`, { waitUntil: 'load' });
      const q = page.locator('knowbot-overlay #kb-q');
      await q.waitFor({ state: 'visible', timeout: 20000 });
      await hideCursor(page);
      await q.fill('Do you ship to Canada?'); await q.press('Enter');
      await page.waitForFunction(() => { const a = document.querySelector('knowbot-overlay')?.shadowRoot?.querySelector('.answer'); return a && !a.hidden && /Sources/i.test(a.textContent || ''); }, null, { timeout: 30000 }).catch(() => {});
      await sleep(1200);
      await page.evaluate(() => { document.activeElement?.blur(); const r = document.querySelector('knowbot-overlay')?.shadowRoot; const q = r?.querySelector('#kb-q'); (q?.closest('form') || q?.parentElement)?.scrollIntoView({ block: 'start' }); });
      await sleep(400); await hideCursor(page);
      await page.screenshot({ path: path.join(STILLS, 'phone-search.png') });
      await page.locator('knowbot-overlay .mic').click();
      const v = page.locator('knowbot-overlay .kbvm input');
      await v.waitFor({ state: 'visible', timeout: 20000 }); await sleep(1200);
      await v.fill('How much is the Trail Pro?'); await v.press('Enter');
      await page.locator('knowbot-overlay .kbvm-prods a.kb-prod').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => {});
      await sleep(2000); await page.evaluate(() => document.activeElement?.blur()); await hideCursor(page);
      await page.screenshot({ path: path.join(STILLS, 'phone-voice.png') });
    } catch (e) { log('phone stills failed:', e.message.split('\n')[0]); }
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await browser.close().catch(() => {});
    await store?.close();
    await dev.close().catch(() => {});
  }
}

/** What the merchant types into a draft's blank: a plain, believable answer for the demo store. */
function blankFill(blank) {
  const b = blank.toLowerCase();
  if (/track/.test(b)) return 'with the tracking link in your shipping confirmation email';
  if (/day|time|week|hour/.test(b)) return '2 business days';
  if (/phone|number/.test(b)) return 'our shop phone line';
  if (/email|e-mail/.test(b)) return 'our contact form';
  if (/price|cost|fee|amount|\$/.test(b)) return '$25';
  if (/country|countries|where|region/.test(b)) return 'the US and Canada';
  if (/address|location/.test(b)) return 'our Portland workshop';
  if (/yes|no/.test(b)) return 'Yes';
  return 'our Portland workshop team';
}

// ------------------------------------------------------------------------------------------------ rendering pages
// Each rendered page has window.render(t) (seconds) and is captured frame by frame at 1920 x 1080: deterministic timing.
async function renderFrames(browser, html, file, { duration, dir }) {
  await fsp.rm(dir, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true });
  const htmlFile = path.join(OUT, 'html', `${file}.html`);
  await fsp.mkdir(path.dirname(htmlFile), { recursive: true });
  await fsp.writeFile(htmlFile, html);
  const ctx = await browser.newContext({ viewport: { width: FW, height: FH }, deviceScaleFactor: 1 });
  await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); return u.protocol === 'file:' || u.protocol === 'data:' || /^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname) ? r.continue() : r.abort(); });
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load' });
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = r; i.onerror = r; })))); });
  const fontOk = await page.evaluate(() => [...document.fonts].some((f) => /Jakarta/.test(f.family) && f.status === 'loaded'));
  if (!fontOk) log(`${file}: Plus Jakarta Sans did not load (Inter is used)`);
  const cdp = await ctx.newCDPSession(page);
  const n = Math.round(duration * FPS);
  let prev = null, written = 0;
  const list = [];
  for (let i = 0; i < n; i++) {
    await page.evaluate((t) => window.render(t), i / FPS);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92 });
    if (data !== prev) { const f = `r${String(i).padStart(5, '0')}.jpg`; await fsp.writeFile(path.join(dir, f), Buffer.from(data, 'base64')); list.push({ f, t: i / FPS }); prev = data; written++; }
  }
  await ctx.close();
  return { frames: list, end: duration };
}

/** A frame list ({f, t} seconds, end) → an ffconcat file. */
async function concatList(dir, frames, end, name = 'list.ffconcat') {
  const lines = ['ffconcat version 1.0'];
  frames.forEach((fr, i) => { const next = i + 1 < frames.length ? frames[i + 1].t : end; lines.push(`file '${fr.f}'`, `duration ${Math.max(0.001, next - fr.t).toFixed(4)}`); });
  lines.push(`file '${frames[frames.length - 1].f}'`);
  const f = path.join(dir, name);
  await fsp.writeFile(f, `${lines.join('\n')}\n`);
  return f;
}

/** Frames + an audio file (or silence) → an MP4 part, with a short fade in and out. */
async function encodePart(listFile, out, duration, { audio = null, fadeIn = 0.4, fadeOut = 0.4, vf = '' } = {}) {
  const fades = [fadeIn ? `fade=t=in:st=0:d=${fadeIn}` : '', fadeOut ? `fade=t=out:st=${(duration - fadeOut).toFixed(3)}:d=${fadeOut}` : ''].filter(Boolean).join(',');
  const chain = [vf, `fps=${FPS}`, `scale=${FW}:${FH}:flags=lanczos`, 'setsar=1', fades, 'format=yuv420p'].filter(Boolean).join(',');
  const aIn = audio ? ['-i', audio] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, ...aIn, '-filter_complex', `[0:v]${chain}[v];[1:a]apad,atrim=0:${duration.toFixed(3)},aresample=48000[a]`, '-map', '[v]', '-map', '[a]', '-t', duration.toFixed(3), ...X264, ...AAC, out]);
}

// ------------------------------------------------------------------------------------------------ caption bands
function bandHtml({ text, kicker, demo }) {
  return `<!doctype html><html><head><meta charset="utf-8">${FONT_LINK}<style>
*{box-sizing:border-box} html,body{margin:0;width:${FW}px;height:${BAND}px;overflow:hidden}
body{background:${C.deep};font-family:${FONT};-webkit-font-smoothing:antialiased;display:flex;align-items:center;gap:30px;padding:0 56px 0 0;color:#fff;position:relative}
.edge{width:14px;align-self:stretch;background:${C.accent};flex:none}
.brand{display:flex;align-items:center;gap:12px;flex:none;color:#fff;font-weight:700;font-size:30px;letter-spacing:-.01em;padding-left:22px}
.brand .mark{width:46px;height:auto} .brand b{color:${C.lilac}}
.sep{width:2px;height:74px;background:rgba(255,255,255,.22);flex:none}
.txt{flex:1;min-width:0}
.kick{font-size:22px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:${C.lilac};margin:0 0 6px}
.cap{font-size:${text.length > 58 ? 40 : 46}px;font-weight:700;line-height:1.12;letter-spacing:-.01em;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.demo{flex:none;font-size:22px;font-weight:600;color:${C.deep};background:${C.lilac};border-radius:999px;padding:10px 20px}
</style></head><body><span class="edge"></span><span class="brand">${MARK}<span>Know<b>Bot</b></span></span><span class="sep"></span>
<div class="txt">${kicker ? `<p class="kick">${esc(kicker)}</p>` : ''}<p class="cap">${esc(text)}</p></div>${demo ? '<span class="demo">Demo store: Lumen Bikes</span>' : ''}</body></html>`;
}

async function renderBands(browser, name, captions, { demo = name === 'merchant' ? 3 : 0 } = {}) {
  const dir = path.join(REC, name, 'bands');
  await fsp.rm(dir, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: FW, height: BAND }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const out = [];
  for (const [i, c] of captions.entries()) {
    await page.setContent(bandHtml({ ...c, demo: i < demo }), { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const over = await page.evaluate(() => { const e = document.querySelector('.cap'); return e.scrollWidth > e.clientWidth + 1; });
    if (over) throw new Error(`caption too long for the band: ${c.text}`);
    const f = `b${String(i).padStart(3, '0')}.png`;
    await page.screenshot({ path: path.join(dir, f) });
    out.push({ ...c, f });
  }
  await ctx.close();
  return { dir, bands: out };
}

/** A recorded part: page frames (1920 x 930) over the caption band (1920 x 150). */
async function renderRecorded(browser, name, { demo } = {}) {
  const tl = JSON.parse(await fsp.readFile(path.join(REC, name, 'timeline.json'), 'utf8'));
  const end = tl.end / 1000;
  const frames = tl.frames.map((x) => ({ f: x.f, t: x.t / 1000 }));
  frames[0].t = 0;
  const pageList = await concatList(path.join(REC, name, 'frames'), frames, end);
  const { dir, bands } = await renderBands(browser, name, tl.captions, demo == null ? {} : { demo });
  const bandFrames = bands.map((b) => ({ f: b.f, t: b.t / 1000 })); bandFrames[0].t = 0;
  const bandList = await concatList(dir, bandFrames, end);
  const out = path.join(PARTS, `${name}.mp4`);
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', pageList, '-f', 'concat', '-safe', '0', '-i', bandList, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-filter_complex', `[0:v]fps=${FPS},scale=${FW}:${VH * SCALE}:flags=lanczos,setsar=1[p];[1:v]fps=${FPS},scale=${FW}:${BAND},setsar=1[b];[p][b]vstack=inputs=2,fade=t=in:st=0:d=0.4,fade=t=out:st=${(end - 0.4).toFixed(3)}:d=0.4,format=yuv420p[v]`,
    '-map', '[v]', '-map', '2:a', '-t', end.toFixed(3), ...X264, ...AAC, out]);
  return { file: out, duration: end, chapters: tl.chapters.map((c) => ({ t: c.t / 1000, title: c.title })), captions: tl.captions };
}

// ------------------------------------------------------------------------------------------------ title and end cards
const stillUrl = (n) => pathToFileURL(path.join(STILLS, `${n}.png`)).href;
const pageHead = (extra = '') => `<!doctype html><html><head><meta charset="utf-8">${FONT_LINK}<style>
*{box-sizing:border-box} html,body{margin:0;width:${FW}px;height:${FH}px;overflow:hidden}
body{font-family:${FONT};-webkit-font-smoothing:antialiased;color:#fff;background:${C.night};position:relative}
.mark{color:currentColor;height:auto} ${extra}</style></head><body>`;
// smooth helpers shared by every rendered page
const RENDER_LIB = `<script>
const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
const ease=(k)=>{k=clamp(k);return k<.5?4*k*k*k:1-Math.pow(-2*k+2,3)/2};
const ramp=(t,a,b)=>ease((t-a)/(b-a));
const win=(t,a,b,f=.35)=>Math.min(ramp(t,a,a+f),1-ramp(t,b-f,b));
const $=(s)=>document.querySelector(s);
</script>`;

function titleCardHtml({ kicker, title, sub, demo = false }) {
  return `${pageHead(`
.bg{position:absolute;inset:0;background:radial-gradient(1200px 700px at 75% 20%,#3b2fa0 0,${C.deep} 45%,${C.night} 100%)}
.wrap{position:absolute;left:160px;top:0;bottom:0;display:flex;flex-direction:column;justify-content:center;width:1500px}
.brand{display:flex;align-items:center;gap:18px;font-weight:700;font-size:44px;margin:0 0 70px} .brand .mark{width:74px} .brand b{color:${C.lilac}}
.kick{font-size:30px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${C.lilac};margin:0 0 18px}
h1{font-size:104px;line-height:1.02;font-weight:800;letter-spacing:-.03em;margin:0}
p{font-size:40px;color:#dcd8f7;margin:30px 0 0;font-weight:500}
.demo{display:inline-block;margin-top:56px;font-size:30px;font-weight:600;color:${C.deep};background:${C.lilac};border-radius:999px;padding:14px 28px}
.a{opacity:0}`)}
<div class="bg"></div><div class="wrap"><div class="brand a" id="a0">${MARK}<span>Know<b>Bot</b></span></div>
<div class="kick a" id="a1">${esc(kicker)}</div><h1 class="a" id="a2">${esc(title)}</h1>${sub ? `<p class="a" id="a3">${esc(sub)}</p>` : ''}${demo ? '<div><span class="demo a" id="a4">Demo store: Lumen Bikes</span></div>' : ''}</div>
${RENDER_LIB}<script>window.render=(t)=>{[0,1,2,3,4].forEach((i)=>{const e=$('#a'+i);if(!e)return;const k=ramp(t,.1+i*.18,.7+i*.18);e.style.opacity=k;e.style.transform='translateY('+(1-k)*24+'px)';});};</script></body></html>`;
}

function endCardHtml() {
  return `${pageHead(`
.bg{position:absolute;inset:0;background:radial-gradient(1100px 800px at 50% 40%,#3b2fa0 0,${C.deep} 50%,${C.night} 100%)}
.c{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.c .mark{width:190px;color:#fff;margin:0 0 34px}
h1{font-size:96px;font-weight:800;letter-spacing:-.03em;margin:0} h1 b{color:${C.lilac}}
.by{font-size:40px;font-weight:600;color:#fff;margin:22px 0 0} .by span{color:${C.lilac}}
.tag{font-size:44px;font-weight:500;color:#dcd8f7;margin:46px 0 0}
.url{font-size:36px;font-weight:600;color:#fff;margin:56px 0 0;background:rgba(255,255,255,.1);border:2px solid rgba(255,255,255,.25);padding:16px 34px;border-radius:999px}
.a{opacity:0}`)}
<div class="bg"></div><div class="c"><div class="a" id="a0">${MARK}</div><h1 class="a" id="a1">Know<b>Bot</b></h1>
<p class="by a" id="a2">KnowBot: by <span>KnowDrive.ai</span></p><p class="tag a" id="a3">AI product answers you can trust and control</p><p class="url a" id="a4">knowbot.knowdrive.ai/support/</p></div>
${RENDER_LIB}<script>window.render=(t)=>{[0,1,2,3,4].forEach((i)=>{const e=$('#a'+i);const k=ramp(t,.1+i*.15,.55+i*.15);e.style.opacity=k;e.style.transform='translateY('+(1-k)*20+'px)';});};</script></body></html>`;
}

// ------------------------------------------------------------------------------------------------ the intro
// The owner's lines (vo.json gives the timing; the words are as spoken). The montage follows them.
const VO_LINES = [
  [0, 3, 'Your chatbot just lied to a customer.'],
  [3, 7, 'Confidently, politely, and wrongly.'],
  [7, 9, 'AI that guesses is a liability.'],
  [9, 12, 'Meet the one that can\'t. KnowBot.'],
  [12, 16, 'Add the app and it\'ll automatically ingest your Shopify store.'],
  [16, 22, 'Moments later, you get a bot that answers only from your products or information in your actual store.'],
  [22, 24, 'It won\'t bluff or make things up.'],
  [24, 27, 'It\'ll just tell you if it doesn\'t know.'],
  [27, 29, 'Then you can put it anywhere.'],
  [29, 32, 'Voice, text, email, website agent.'],
  [32, 34, 'One source of truth.'],
  [34, 36, 'And every question it couldn\'t answer?'],
  [36, 38, 'Well, that\'s your to-do list.'],
  [38, 41, 'Build it free for your Shopify store with no account and no credit card.'],
  [41, 44.3, 'KnowBot. Answers you can prove.'],
];

function introHtml(dur) {
  const img = (n, cls = '', style = '') => `<img class="${cls}" src="${stillUrl(n)}" style="${style}" alt="">`;
  const ICON_MAIL = '<svg viewBox="0 0 24 24" width="120" height="120" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="m3.8 7 8.2 6 8.2-6"/></svg>';
  return `${pageHead(`
.scene{position:absolute;inset:0;opacity:0;overflow:hidden}
.dark{background:radial-gradient(1200px 800px at 70% 20%,#3b2fa0 0,${C.deep} 45%,${C.night} 100%)}
.light{background:#f4f2ff}
.label{position:absolute;font-size:30px;font-weight:700;letter-spacing:.02em;border-radius:999px;padding:12px 26px}
.shot{position:absolute;border-radius:22px;box-shadow:0 4px 10px rgba(21,21,31,.12),0 40px 90px rgba(43,32,120,.28);background:#fff;overflow:hidden}
.shot img{display:block;width:100%;height:auto}
/* the generic chat mock: plain greys, no brand */
.mock{position:absolute;left:330px;top:170px;width:760px;height:600px;border-radius:26px;background:#fff;box-shadow:0 30px 80px rgba(0,0,0,.35);overflow:hidden;font-family:Inter,system-ui,sans-serif}
.mock .hd{height:96px;background:#e6e7eb;display:flex;align-items:center;gap:18px;padding:0 28px;color:#3a3d45;font-size:28px;font-weight:600}
.mock .av{width:54px;height:54px;border-radius:50%;background:#b8bcc6}
.mock .body{padding:36px 32px;display:flex;flex-direction:column;gap:26px}
.mb{max-width:78%;font-size:30px;line-height:1.38;padding:20px 26px;border-radius:24px}
.mu{align-self:flex-end;background:#8b8f99;color:#fff;border-bottom-right-radius:6px}
.mbot{align-self:flex-start;background:#eef0f3;color:#22252b;border-bottom-left-radius:6px;position:relative}
.dots span{display:inline-block;width:14px;height:14px;border-radius:50%;background:#9aa0aa;margin:0 5px}
.tag{position:absolute;font-size:34px;font-weight:800;padding:12px 26px;border-radius:14px;transform:rotate(-4deg)}
.policy{position:absolute;left:1180px;top:330px;width:560px;background:#fff;border-radius:22px;padding:34px 36px;color:#15151f;box-shadow:0 30px 80px rgba(0,0,0,.35)}
.policy small{display:block;font-size:22px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#6b6f7a;margin:0 0 12px}
.policy p{font-size:32px;line-height:1.35;margin:0;font-weight:600}
.big{position:absolute;left:0;right:0;top:0;bottom:120px;display:flex;align-items:center;justify-content:center;text-align:center;font-size:112px;font-weight:800;letter-spacing:-.03em;line-height:1.05;padding:0 140px}
.big b{color:${C.lilac}}
.word{display:inline-block;opacity:0}
.logo{position:absolute;left:0;right:0;top:330px;display:flex;align-items:center;justify-content:center;gap:40px;font-size:150px;font-weight:800;letter-spacing:-.03em}
.logo .mark{width:220px;color:#fff} .logo b{color:${C.lilac}}
.chip{position:absolute;font-size:34px;font-weight:700;color:#fff;background:${C.accent};border-radius:999px;padding:14px 30px;box-shadow:0 14px 34px rgba(76,63,196,.35)}
.hl{position:absolute;border:6px solid ${C.accent};border-radius:22px;box-shadow:0 0 0 9999px rgba(11,11,18,.35)}
.tiles{position:absolute;left:110px;right:110px;top:110px;display:flex;gap:40px;justify-content:center}
.tile{width:390px;height:720px;border-radius:28px;background:#fff;overflow:hidden;position:relative;box-shadow:0 30px 70px rgba(0,0,0,.35);opacity:0}
.tile img{position:absolute;left:0;top:0;width:100%;height:auto}
.tile .lab{position:absolute;left:0;right:0;bottom:0;height:96px;background:${C.deep};color:#fff;font-size:38px;font-weight:800;display:flex;align-items:center;justify-content:center}
.mailtile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;color:${C.accent};background:${C.soft} !important}
.mailtile p{color:#15151f;font-size:30px;font-weight:600;text-align:center;margin:0 40px;line-height:1.35}
.sub{position:absolute;left:0;right:0;bottom:34px;display:flex;justify-content:center;z-index:50}
.sub span{max-width:1500px;text-align:center;font-size:42px;line-height:1.25;font-weight:600;color:#fff;background:rgba(11,11,18,.78);padding:14px 30px;border-radius:16px}
`)}
<!-- 1. A typical AI chatbot, confidently wrong (a plain mock, no brand) -->
<div class="scene dark" id="s1">
  <span class="label" style="left:330px;top:70px;background:#e6e7eb;color:#3a3d45">A typical AI chatbot</span>
  <div class="mock"><div class="hd"><span class="av"></span>Chat assistant</div><div class="body">
    <div class="mb mu" id="m1">Can I return my bike after 60 days? I've ridden it a few times.</div>
    <div class="mb mbot dots" id="m2"><span></span><span></span><span></span></div>
    <div class="mb mbot" id="m3"><span id="m3t"></span></div>
  </div></div>
  <span class="tag" id="t1" style="left:1150px;top:180px;background:#fde68a;color:#3b2f00">Confident</span>
  <span class="tag" id="t2" style="left:1400px;top:180px;background:#bbf7d0;color:#053b1e">Polite</span>
  <div class="policy" id="pol"><small>The store's refund policy</small><p>Unridden bikes can be returned within 30 days of delivery.</p></div>
  <span class="tag" id="t3" style="left:1290px;top:610px;background:#ef4444;color:#fff;font-size:52px">Wrong</span>
</div>
<!-- 2. AI that guesses is a liability -->
<div class="scene dark" id="s2"><div class="big"><div>${'AI that guesses is a liability.'.split(' ').map((w, i) => `<span class="word" data-i="${i}">${w === 'liability.' ? `<b>${w}</b>` : w}</span>`).join(' ')}</div></div></div>
<!-- 3. Meet the one that can't. KnowBot. -->
<div class="scene dark" id="s3"><div class="big" id="s3a" style="bottom:380px">Meet the one that can't.</div>
  <div class="logo" id="s3b" style="top:520px">${MARK}<span>Know<b>Bot</b></span></div></div>
<!-- 4. It imports your Shopify store -->
<div class="scene light" id="s4">
  <div class="shot" id="s4a" style="left:90px;top:140px;width:1000px">${img('found')}</div>
  <div class="shot" id="s4b" style="left:840px;top:210px;width:990px">${img('building')}</div>
  <span class="chip" id="s4c" style="left:90px;top:44px">Imports your Shopify store</span>
</div>
<!-- 5. Answers only from your store, with sources -->
<div class="scene light" id="s5">
  <div class="shot" id="s5a" style="left:80px;top:140px;width:1240px">${img('store-trail')}</div>
  <div class="shot" id="s5b" style="left:1190px;top:60px;width:560px">${img('panel-policy')}</div>
  <span class="chip" id="s5c" style="left:80px;top:44px">Answers from your products and pages, with sources</span>
</div>
<!-- 6. It won't bluff: it says so -->
<div class="scene light" id="s6">
  <div class="shot" id="s6a" style="left:560px;top:40px;width:800px">${img('panel-honest')}</div>
  <div class="shot" id="s6h" style="left:360px;top:400px;width:1200px;border:6px solid ${C.accent}">${img('refusal')}</div>
</div>
<!-- 7. Put it anywhere -->
<div class="scene light" id="s7">
  <div class="shot" id="s7a" style="left:160px;top:70px;width:1600px">${img('store-home')}</div>
</div>
<div class="scene dark" id="s8"><div class="tiles">
  <div class="tile" id="v0">${img('phone-voice')}<div class="lab">Voice</div></div>
  <div class="tile" id="v1">${img('panel-trail')}<div class="lab">Text</div></div>
  <div class="tile mailtile" id="v2">${ICON_MAIL}<p>An email in, a cited answer out</p><div class="lab">Email</div></div>
  <div class="tile" id="v3">${img('phone-search')}<div class="lab">Website agent</div></div>
</div></div>
<!-- 8. One source of truth -->
<div class="scene light" id="s9">
  <div class="shot" id="s9a" style="left:330px;top:170px;width:1260px">${img('done')}</div>
  <span class="chip" id="s9c" style="left:330px;top:60px">One source of truth: your store</span>
</div>
<!-- 9. The questions it couldn't answer: your to-do list -->
<div class="scene light" id="s10">
  <div class="shot" id="s10a" style="left:80px;top:60px;width:940px">${img('qs-review')}</div>
  <div class="shot" id="s10b" style="left:820px;top:250px;width:1020px">${img('qs-item')}</div>
  <span class="chip" id="s10c" style="left:1300px;top:120px">Your to-do list</span>
</div>
<!-- 10. Build it for your Shopify store -->
<div class="scene light" id="s11">
  <div class="shot" id="s11a" style="left:380px;top:60px;width:1160px">${img('build-button')}</div>
</div>
<!-- 11. KnowBot. Answers you can prove. -->
<div class="scene dark" id="s12"><div class="logo" id="s12a" style="top:300px">${MARK}<span>Know<b>Bot</b></span></div>
  <div class="big" id="s12b" style="top:560px;bottom:200px;font-size:84px">Answers you can prove.</div></div>
<div class="sub"><span id="sub"></span></div>
${RENDER_LIB}<script>
const LINES=${JSON.stringify(VO_LINES)};
const ANSWER="Absolutely! You can return any bike within 90 days, ridden or not, and return shipping is free.";
const SC=[['s1',0,7.05],['s2',7,9.05],['s3',9,12.05],['s4',12,16.05],['s5',16,22.05],['s6',22,27.05],['s7',27,29.05],['s8',29,32.05],['s9',32,34.05],['s10',34,38.05],['s11',38,41.05],['s12',41,${dur.toFixed(2)}]];
const op=(id,v)=>{$('#'+id).style.opacity=v};
const tf=(id,s)=>{$('#'+id).style.transform=s};
window.render=(t)=>{
  for(const [id,a,b] of SC){ const fi=a===0?1:ramp(t,a,a+.3); const fo=b>=${(dur - 0.01).toFixed(2)}?1:1-ramp(t,b-.05,b+.25); $('#'+id).style.opacity=(t>=a-.01&&t<b+.3)?Math.min(fi,fo):0; }
  // 1: the mock
  op('m1',ramp(t,.2,.6)); tf('m1','translateY('+(1-ramp(t,.2,.6))*20+'px)');
  const typing=t>=.8&&t<1.7; $('#m2').style.display=typing?'':'none';
  const k=clamp((t-1.7)/1.4); $('#m3').style.display=t>=1.7?'':'none'; $('#m3t').textContent=ANSWER.slice(0,Math.round(ANSWER.length*k));
  op('t1',ramp(t,3.2,3.5)); tf('t1','rotate(-4deg) scale('+(0.6+0.4*ramp(t,3.2,3.5))+')');
  op('t2',ramp(t,4.2,4.5)); tf('t2','rotate(3deg) scale('+(0.6+0.4*ramp(t,4.2,4.5))+')');
  op('pol',ramp(t,5.0,5.5)); tf('pol','translateX('+(1-ramp(t,5,5.5))*40+'px)');
  op('t3',ramp(t,5.6,5.85)); tf('t3','rotate(-6deg) scale('+(1.6-0.6*ramp(t,5.6,5.85))+')');
  $('#m3').style.outline=t>5.6?'5px solid #ef4444':'none';
  // 2: the words
  document.querySelectorAll('#s2 .word').forEach((w)=>{const i=+w.dataset.i;const kk=ramp(t,7.1+i*.18,7.45+i*.18);w.style.opacity=kk;w.style.transform='translateY('+(1-kk)*30+'px)';});
  // 3: the reveal
  op('s3a',ramp(t,9.1,9.5)); op('s3b',ramp(t,10.5,11)); tf('s3b','scale('+(0.85+0.15*ramp(t,10.5,11.2))+')');
  // 4: import
  tf('s4a','translateY('+(1-ramp(t,12,12.6))*40+'px)'); op('s4b',ramp(t,13.8,14.3)); tf('s4b','translateY('+(1-ramp(t,13.8,14.4))*60+'px)'); op('s4c',ramp(t,12.4,12.8));
  // 5: answers with sources: the store, then the policy answer
  tf('s5a','scale('+(1+0.04*ramp(t,16,22))+')'); op('s5b',ramp(t,18.6,19.1)); tf('s5b','translateY('+(1-ramp(t,18.6,19.2))*60+'px)'); op('s5c',ramp(t,16.6,17));
  // 6: the honest refusal, then the line highlighted
  tf('s6a','scale('+(1+0.05*ramp(t,22,27))+')'); $('#s6a').style.filter='brightness('+(1-0.35*ramp(t,24,24.5))+')';
  op('s6h',ramp(t,24,24.5)); tf('s6h','scale('+(0.8+0.2*ramp(t,24,24.6))+')');
  // 7: the store, then the four ways
  tf('s7a','scale('+(1+0.03*ramp(t,27,29))+')');
  [0,1,2,3].forEach((i)=>{const kk=ramp(t,29.05+i*.7,29.4+i*.7);op('v'+i,kk);tf('v'+i,'translateY('+(1-kk)*50+'px)');});
  // 8, 9, 10
  tf('s9a','scale('+(0.96+0.04*ramp(t,32,34))+')'); op('s9c',ramp(t,32.4,32.8));
  op('s10b',ramp(t,36,36.4)); tf('s10b','translateY('+(1-ramp(t,36,36.5))*60+'px)'); op('s10c',ramp(t,36.2,36.6));
  tf('s11a','scale('+(0.96+0.06*ramp(t,38,41))+')');
  op('s12a',ramp(t,41.1,41.6)); op('s12b',ramp(t,42,42.5)); tf('s12b','translateY('+(1-ramp(t,42,42.5))*20+'px)');
  // subtitles
  const L=LINES.find(([a,b])=>t>=a&&t<b); $('#sub').textContent=L?L[2]:''; $('#sub').style.display=L?'':'none';
};
</script></body></html>`;
}

async function renderIntro(browser) {
  const vo = path.join(VO_DIR, 'vo.mp3');
  if (!existsSync(vo)) throw new Error(`the voice-over is missing: ${vo}`);
  const voDur = await probeDuration(vo);
  const dur = Math.round((voDur + 0.5) * FPS) / FPS;
  const dir = path.join(OUT, 'intro-frames');
  const html = introHtml(dur);
  const r = await renderFrames(browser, html, 'intro', { duration: dur, dir, before: true });
  const list = await concatList(dir, r.frames, dur);
  const out = path.join(PARTS, 'intro.mp4');
  await encodePart(list, out, dur, { audio: vo, fadeIn: 0, fadeOut: 0.3 });
  return { file: out, duration: dur };
}

async function renderCard(browser, name, html, duration, fadeOut = 0.4) {
  const dir = path.join(OUT, `${name}-frames`);
  const r = await renderFrames(browser, html, name, { duration, dir });
  const list = await concatList(dir, r.frames, duration);
  const out = path.join(PARTS, `${name}.mp4`);
  await encodePart(list, out, duration, { fadeIn: 0.3, fadeOut });
  return { file: out, duration };
}

// ------------------------------------------------------------------------------------------------ assemble
async function render() {
  await fsp.mkdir(PARTS, { recursive: true });
  const browser = await chromium.launch();
  const parts = [];
  try {
    log('intro');
    parts.push({ ...(await renderIntro(browser)), chapter: 'Intro: why KnowBot' });
    parts.push({ ...(await renderCard(browser, 'title-merchant', titleCardHtml({ kicker: 'Merchant flow', title: 'Set up KnowBot on your store', sub: 'Install, build your bot, check it, make it yours, go live.', demo: true }), 4)), chapter: 'Merchant flow' });
    log('merchant');
    const m = await renderRecorded(browser, 'merchant');
    parts.push({ ...m, sub: m.chapters });
    parts.push({ ...(await renderCard(browser, 'title-customer', titleCardHtml({ kicker: 'Customer flow', title: 'What your shoppers see', sub: 'The chat bubble, homepage search and voice, on the storefront.' }), 3.5)), chapter: 'Customer flow' });
    log('customer');
    const c = await renderRecorded(browser, 'customer');
    parts.push({ ...c, sub: c.chapters });
    parts.push({ ...(await renderCard(browser, 'end', endCardHtml(), 5, 0.6)), chapter: 'End card' });
  } finally { await browser.close(); }

  // join (all parts: the same codec settings), then move the index to the front (faststart)
  const list = path.join(PARTS, 'parts.ffconcat');
  await fsp.writeFile(list, `ffconcat version 1.0\n${parts.map((p) => `file '${path.basename(p.file)}'`).join('\n')}\n`);
  const joined = path.join(PARTS, 'joined.mp4');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined]);
  const final = path.join(OUT, 'knowbot-screencast.mp4');
  await ffmpeg(['-i', joined, '-c', 'copy', '-movflags', '+faststart', '-metadata', 'title=KnowBot for Shopify: screencast', final]);
  const total = await probeDuration(final);

  // chapters
  let t = 0; const chapters = [];
  for (const p of parts) {
    if (p.chapter) chapters.push({ t, title: p.chapter });
    for (const s of p.sub || []) chapters.push({ t: t + s.t, title: s.title });
    t += p.duration;
  }
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const chap = chapters.map((c) => `${mmss(c.t)} ${c.title}`).join('\n');
  await fsp.writeFile(path.join(OUT, 'knowbot-screencast-chapters.txt'), `KnowBot for Shopify: screencast (${mmss(total)})\n\n${chap}\n`);
  if (/—/.test(chap)) throw new Error('em dash in the chapters');

  // contact sheet: a frame every 15 s, 4 across, each with its time
  const sheetDir = path.join(OUT, 'sheet'); await fsp.rm(sheetDir, { recursive: true, force: true }); await fsp.mkdir(sheetDir, { recursive: true });
  const times = []; for (let s = 0; s < total; s += 15) times.push(s);
  for (const [i, s] of times.entries()) await ffmpeg(['-ss', String(s + 0.5), '-i', final, '-frames:v', '1', '-vf', 'scale=480:-1', path.join(sheetDir, `s${String(i).padStart(3, '0')}.png`)]);
  const b2 = await chromium.launch();
  try {
    const cols = 4, rows = Math.ceil(times.length / cols);
    const pg = await b2.newPage({ viewport: { width: cols * 500 + 20, height: rows * 310 + 20 } });
    const cells = times.map((s, i) => `<figure><img src="${pathToFileURL(path.join(sheetDir, `s${String(i).padStart(3, '0')}.png`)).href}"><figcaption>${mmss(s)}</figcaption></figure>`).join('');
    const sheetHtml = path.join(sheetDir, 'sheet.html'); // a file page, so the frames (local files) load
    await fsp.writeFile(sheetHtml, `<html><body style="margin:0;padding:10px;background:#15151f;font:600 18px system-ui;color:#fff;display:grid;grid-template-columns:repeat(${cols},500px)">
      <style>figure{margin:0 10px 14px;width:480px} img{width:480px;display:block;border-radius:6px} figcaption{margin-top:6px}</style>${cells}</body></html>`);
    await pg.goto(pathToFileURL(sheetHtml).href, { waitUntil: 'load' });
    await pg.screenshot({ path: path.join(OUT, 'knowbot-screencast-contact.png'), fullPage: true });
  } finally { await b2.close(); }
  const size = (await fsp.stat(final)).size;
  log(`done: ${final} · ${mmss(total)} (${total.toFixed(1)} s) · ${(size / 1e6).toFixed(1)} MB`);
  console.log(chap);
}

// make-onboarding.mjs imports the helpers below; run directly, this file makes the screencast
export { OUT, REC, STILLS, PARTS, FPS, APP, SITE, VW, VH, SCALE, FW, FH, BAND, MARK, C, FONT, FONT_LINK, X264, AAC, CURSOR_JS, SHOP, STORE_HOST, SCOPES,
  sleep, log, run, ffmpeg, probeDuration, esc, Recorder, actor, waitFor, freePort, renderFrames, concatList, encodePart, bandHtml, renderBands,
  renderRecorded, pageHead, RENDER_LIB, titleCardHtml, renderCard };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes('--render')) await record();
  await render();
}
