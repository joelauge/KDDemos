#!/usr/bin/env node
// KnowBot's theme onboarding video: how a merchant turns the "Chat and search" app embed on and off, where it shows,
// and what its settings do (Shopify's merchant onboarding guidance for app embeds:
// https://shopify.dev/docs/apps/build/online-store/theme-app-extensions/ux#merchant-onboarding).
// 1920 x 1080, 30 fps, H.264 + a silent AAC track, MP4 with faststart. No voice-over: the captions carry it.
//
//   node integrations/shopify-app/listing/make-onboarding.mjs              # record the real UI, then render
//   node integrations/shopify-app/listing/make-onboarding.mjs --render     # render again from the last recording
//   EDITOR_CLIP=<file.mp4> node …/make-onboarding.mjs --render              # splice the owner's own theme editor recording
//                                                                           # in after the "Turn it on" steps
// The parts, in order:
//   1. title card
//   2. choose your theme: a real recording of the app home's Go live card and its "Open the theme editor" link, then a
//      card with the steps (the button opens the live theme; another theme is opened from its own Customize)
//   3. turn it on, turn it off: written steps on KnowBot cards (Shopify's theme editor is never drawn or imitated),
//      then EDITOR_CLIP when given
//   4. where it shows: a card listing the pages, then the storefront (home, a collection, a product) with the bubble
//   5. the settings: a card with the three settings and their defaults, then each one on the storefront
//   6. confirm: back in the app, Go live shows Live
//   7. end card
// Uses the screencast's recorder and renderers (make-screencast.mjs), the dev server and its fakes only, and the
// fictional Lumen Bikes store (store-page.mjs). Output: out/onboarding/ (gitignored): knowbot-theme-onboarding.mp4,
// -contact.png, -chapters.txt.
import path from 'node:path';
import { promises as fsp, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.env.KB_VIDEO_OUT = path.join(__dirname, 'out', 'onboarding');
const K = await import('./make-screencast.mjs');
const { OUT, REC, PARTS, FPS, APP, SITE, VW, VH, FW, FH, BAND, MARK, C, X264, AAC, CURSOR_JS, SHOP, STORE_HOST, SCOPES, sleep, ffmpeg, probeDuration, esc,
  Recorder, actor, waitFor, freePort, renderFrames, concatList, encodePart, bandHtml, renderRecorded, pageHead, RENDER_LIB, titleCardHtml, renderCard } = K;
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const log = (...a) => console.log('[onboarding]', ...a);
const EDITOR_CLIP = process.env.EDITOR_CLIP ? path.resolve(process.env.EDITOR_CLIP) : null;

// ------------------------------------------------------------------------------------------------ recording
async function record() {
  const { startDevServer } = await import('../../../studio/test/dev-server.mjs');
  const { signSessionToken } = await import('../../../server/test/fake-shopify.mjs');
  const { productSvg } = await import('./product-art.mjs');
  const { startStorePage } = await import('./store-page.mjs');
  const { bikeContent } = await import('./capture.mjs');
  delete process.env.KNOWDRIVE_API_KEY;
  const dev = await startDevServer({ speed: 3, shopify: true });
  const F = dev.shopify;
  F.shop(SHOP).name = 'Lumen Bikes'; F.shop(SHOP).scope = SCOPES; F.shop(SHOP).primaryDomain = STORE_HOST;
  F.shop(SHOP).content = bikeContent();
  F.shop(SHOP).subscription = F.activeSub({ trialDays: 30, name: 'KnowBot' });
  // the storefront password stays on until the bot is built (a store that has not opened yet)
  const token = () => signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret });
  const storePort = await freePort();
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${STORE_HOST} 127.0.0.1`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let store = null;
  const contexts = [];
  const ctx = async ({ viewport = { width: SITE.width, height: SITE.height }, scale = SITE.scale } = {}) => {
    const c = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: 'light', locale: 'en-US', permissions: ['microphone'] });
    await c.addInitScript(CURSOR_JS);
    await c.exposeBinding('__kbIdToken', () => token());
    await c.route('**/*', (r) => {
      const u = new URL(r.request().url());
      if (u.hostname === '127.0.0.1' || u.protocol === 'data:' || u.protocol === 'blob:') return r.continue();
      if (u.hostname === STORE_HOST && u.protocol === 'http:') return r.continue(); // the store at its own name (the embed is seen there)
      if (u.hostname === STORE_HOST) return r.fulfill({ status: 302, headers: { location: `http://127.0.0.1:${storePort}${u.pathname}${u.search}` } });
      if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') return r.continue();
      if (u.hostname === 'cdn.shopify.com' && u.pathname.startsWith('/s/files/')) {
        const h = /files\/([a-z0-9-]+)\.svg/.exec(u.pathname)?.[1] || 'trail-pro';
        return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: productSvg(h) });
      }
      if (u.hostname === 'cdn.shopify.com') return r.fulfill({ status: 200, contentType: 'text/javascript', body: 'window.shopify = { idToken: () => window.__kbIdToken() };' });
      if (u.hostname === 'admin.shopify.com' || /myshopify\.com$/.test(u.hostname)) return r.fulfill({ status: 204, body: '' }); // never shown
      return r.abort();
    });
    contexts.push(c); return c;
  };
  const appUrl = () => `${dev.url}/api/shopify/app?shop=${SHOP}&host=x&embedded=1&id_token=${token()}&kb_stay=1`;
  const settle = async (page) => {
    await page.waitForFunction(() => [...document.querySelectorAll('link[rel="stylesheet"]')].every((l) => l.media !== 'print'), null, { timeout: 15000 }).catch(() => {});
    await page.evaluate(async () => { try { await document.fonts.load('600 16px "Plus Jakarta Sans"'); await document.fonts.load('400 14px "Plus Jakarta Sans"'); } catch { /* */ } await document.fonts.ready; });
  };
  const openApp = async (page) => {
    await page.goto(appUrl(), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false', null, { timeout: 30000 });
    await settle(page);
  };

  try {
    // ---- set up, not recorded: the plan is approved and the bot is built
    const mc = await ctx({ viewport: { width: APP.width, height: APP.height }, scale: APP.scale });
    const P = await mc.newPage();
    P.on('pageerror', (e) => log('page error:', e.message));
    await openApp(P);
    await waitFor(P, () => document.querySelectorAll('#kb-scan-types .kb-type-n:not(.is-loading)').length >= 5, null, 30000);
    await P.locator('#kb-build-go').click();
    if (!(await waitFor(P, () => !document.getElementById('kb-done').hidden && document.getElementById('kb-done-chip').textContent === 'Ready', null, 180000))) throw new Error('the bot was not built');
    await openApp(P);
    await waitFor(P, () => !document.getElementById('kb-status').hidden, null, 30000);
    const embedRow = P.locator('#kb-list .kb-item', { hasText: 'Turn on in your theme' });
    const editorLink = embedRow.locator('a', { hasText: 'Open the theme editor' });
    await editorLink.waitFor({ state: 'visible', timeout: 30000 });

    // ================================================================ 1. choose your theme (the app home)
    const T = new Recorder('theme'); await T.init();
    const A = actor(T);
    await P.evaluate(() => document.getElementById('kb-status').scrollIntoView({ block: 'start' }));
    await sleep(500);
    T.cursor = { x: APP.width * 0.8, y: APP.height * 0.75 };
    await T.use(P);
    T.start();
    T.chapter('Choose your theme');
    T.caption('In KnowBot, scroll to Go live', 'Choose your theme');
    await sleep(2600);
    await A.moveTo(embedRow, { dx: 120 });
    T.caption('Find Turn on in your theme', 'Choose your theme');
    await sleep(2600);
    T.caption('Press Open the theme editor', 'Choose your theme');
    await A.moveTo(editorLink);
    await sleep(700);
    await P.evaluate(() => window.__kbc?.press());
    await sleep(1400);
    T.caption('It opens your live theme with Chat and search switched on', 'Choose your theme');
    await sleep(3800);
    await T.finish();

    // ---- the store opens (password off) and its home page publishes Homepage search (in the Studio)
    F.shop(SHOP).password = false;
    await openApp(P); // the app home reads the password again: the bot goes live
    const status = await (await fetch(`${dev.url}/api/shopify/status`, { headers: { authorization: `Bearer ${token()}` } })).json();
    const botId = status.bot.id;
    if (status.live?.private) throw new Error('the bot is still private');
    store = await startStorePage({ api: dev.url, bot: botId, port: storePort });
    const storeUrl = `http://127.0.0.1:${store.port}`;
    const { studioUrl } = await (await fetch(`${dev.url}/api/shopify/studio`, { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: '{}' })).json();
    const su = new URL(studioUrl);
    const trial = await (await fetch(`${dev.url}/api/studio/trials/${su.searchParams.get('t')}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ k: su.searchParams.get('k') }) })).json();
    const pub = await fetch(`${dev.url}/api/studio/trials/${trial.trialId}/site`, { method: 'POST', headers: { authorization: `Bearer ${trial.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ published: true, regenerate: true }) });
    log('Homepage search published:', pub.status);

    // ================================================================ 2. where it shows (the storefront)
    const W = new Recorder('pages'); await W.init();
    const B = actor(W);
    const sc = await ctx();
    const S = await sc.newPage();
    const visit = async (rec, page, url) => {
      rec.pause();
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForSelector('.kb-launcher', { timeout: 20000 }).catch(() => log('no launcher on', url));
      await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
      await sleep(700);
      await rec.resume();
    };
    await S.goto(`${storeUrl}/`, { waitUntil: 'load' });
    await S.waitForSelector('.kb-launcher', { timeout: 20000 });
    await sleep(800);
    W.cursor = { x: VW * 0.6, y: VH * 0.55 };
    await W.use(S);
    W.start();
    W.caption('The homepage', 'Every page');
    await B.moveTo(S.locator('.kb-launcher'), { dx: -40, dy: -40 });
    await sleep(2200);
    await visit(W, S, `${storeUrl}/collections/all`);
    W.caption('Collection pages', 'Every page');
    await B.moveTo(S.locator('.kb-launcher'), { dx: -40, dy: -40 });
    await sleep(2200);
    await visit(W, S, `${storeUrl}/products/trail-pro`);
    W.caption('Product pages, and the cart, pages and blog posts too', 'Every page');
    await B.moveTo(S.locator('.kb-launcher'), { dx: -40, dy: -40 });
    await sleep(3000);
    await W.finish();

    // ================================================================ 3. the settings (the storefront)
    const G = new Recorder('settings'); await G.init();
    const D = actor(G);
    const S2 = await sc.newPage();
    await S2.goto(`${storeUrl}/?voice=off`, { waitUntil: 'load' });
    await S2.waitForSelector('.kb-launcher', { timeout: 20000 });
    await sleep(800);
    G.cursor = { x: VW * 0.6, y: VH * 0.55 };
    await G.use(S2);
    G.start();
    G.chapter('Settings: Chat bubble');
    G.caption('Chat bubble: on by default', 'Settings');
    await D.click(S2.locator('.kb-launcher'), { after: 1000 });
    const ask = async (page, q) => {
      const n = await page.locator('.kb-msg.kb-bot:not(.kb-greet):not(.kb-pending)').count();
      await D.type(page.locator('.kb-input'), q, { delay: 55 });
      await page.press('.kb-input', 'Enter');
      await page.waitForFunction((k) => document.querySelectorAll('.kb-msg.kb-bot:not(.kb-greet):not(.kb-pending)').length > k, n, { timeout: 30000 }).catch(() => null);
      await page.waitForFunction(() => [...document.querySelectorAll('.kb-prod-media img')].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
      await sleep(400);
    };
    G.caption('Shoppers ask from any page and get answers from your store', 'Chat bubble');
    await ask(S2, 'How much is the Trail Pro?');
    await D.park(0.45, 0.7);
    await sleep(3000);

    G.chapter('Settings: Voice');
    const S3 = await sc.newPage();
    G.pause();
    await S3.goto(`${storeUrl}/?voice=on`, { waitUntil: 'load' });
    await S3.waitForSelector('.kb-launcher', { timeout: 20000 });
    await S3.locator('.kb-launcher').click();
    await S3.locator('.kb-mic').waitFor({ state: 'visible', timeout: 20000 });
    await sleep(700);
    await G.use(S3);
    await G.resume();
    G.caption('Voice: off by default. Visitors can talk to your bot', 'Settings');
    await D.moveTo(S3.locator('.kb-mic'));
    await sleep(1200);
    await D.click(S3.locator('.kb-mic'), { after: 1500 });
    const vin = S3.locator('.kbvm input');
    if (await vin.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)) {
      await D.type(vin, 'How much is the Commuter Lite?', { delay: 55 });
      await vin.press('Enter');
      await S3.locator('.kbvm-prods a.kb-prod').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => log('voice: no product card'));
    } else log('voice: no input');
    await D.park(0.3, 0.8);
    await sleep(3200);

    G.chapter('Settings: Homepage search');
    const S4 = await sc.newPage();
    G.pause();
    await S4.goto(`${storeUrl}/?homepage=on`, { waitUntil: 'load' });
    const box = S4.locator('knowbot-overlay #kb-q');
    await box.waitFor({ state: 'visible', timeout: 20000 });
    await sleep(900);
    await G.use(S4);
    await G.resume();
    G.caption('Homepage search: off by default. On your homepage only', 'Settings');
    await sleep(1600);
    await D.type(box, 'Bikes for kids?', { delay: 60 });
    await box.press('Enter');
    await S4.waitForFunction(() => { const r = document.querySelector('knowbot-overlay')?.shadowRoot || document; const a = r.querySelector('.answer'); return a && !a.hidden && /Sources/i.test(a.textContent || ''); }, null, { timeout: 30000 }).catch(() => log('search: no answer'));
    await sleep(800);
    await S4.evaluate(() => { const r = document.querySelector('knowbot-overlay')?.shadowRoot || document; r.querySelector('.answer')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    await D.park(0.92, 0.8);
    await sleep(3400);
    G.caption('Changed a setting? Press Save in the theme editor', 'Settings');
    await sleep(3400);
    await G.finish();

    // ================================================================ 4. confirm (the app home)
    // a shopper's visit to the store at its own address: the app home sees the embed on (a loopback address is never counted)
    {
      const pg = await sc.newPage();
      await pg.goto(`http://${STORE_HOST}:${store.port}/`, { waitUntil: 'load' });
      await pg.waitForSelector('.kb-launcher', { timeout: 20000 }).catch(() => log('no launcher at the store address'));
      await sleep(1500); await pg.close();
    }
    const L = new Recorder('live'); await L.init();
    const E = actor(L);
    await openApp(P);
    await waitFor(P, () => !document.getElementById('kb-status').hidden && /Live/.test(document.getElementById('kb-store-state')?.innerText || ''), null, 30000);
    const embedOn = await embedRow.innerText().then((t) => !/\bOff\b/.test(t));
    if (!embedOn) throw new Error('the app home does not see the embed on');
    await P.evaluate(() => document.getElementById('kb-status').scrollIntoView({ block: 'start' }));
    await sleep(500);
    L.cursor = { x: APP.width * 0.8, y: APP.height * 0.75 };
    await L.use(P);
    L.start();
    L.chapter('Check that it is live');
    L.caption('Back in KnowBot: Go live shows Live', 'Check');
    await E.moveTo(P.locator('#kb-store-state'), { dx: 140 });
    await sleep(2600);
    L.caption('The app embed is on, and your bot answers on your store', 'Check');
    await E.moveTo(embedRow, { dx: 120 });
    await sleep(3200);
    const look = P.locator('#kb-look');
    if (await look.isVisible().catch(() => false)) {
      L.caption('Name, colours and logo: set them here, in Chat appearance', 'Chat appearance');
      await E.show(look, 'start');
      await E.moveTo(P.locator('#kb-look-t'), { dx: 160 });
      await sleep(3400);
    } else log('no Chat appearance card');
    await L.finish();
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await browser.close().catch(() => {});
    await store?.close();
    await dev.close().catch(() => {});
  }
}

// ------------------------------------------------------------------------------------------------ step cards
// KnowBot's own cards with written steps. Names the merchant will see in the theme editor are set as plain bold text in
// quotes: nothing here draws or imitates the editor.
function stepCardHtml({ kicker, title, steps, note = '', dur }) {
  const items = steps.map((s, i) => `<li class="st a" id="s${i}"><span class="n">${i + 1}</span><span class="tx">${s}</span></li>`).join('');
  return `${pageHead(`
.bg{position:absolute;inset:0;background:radial-gradient(1200px 760px at 80% 15%,#3b2fa0 0,${C.deep} 48%,${C.night} 100%)}
.brand{position:absolute;left:140px;top:90px;display:flex;align-items:center;gap:14px;font-weight:700;font-size:34px} .brand .mark{width:54px} .brand b{color:${C.lilac}}
.wrap{position:absolute;left:140px;right:140px;top:210px;bottom:90px;display:grid;grid-template-columns:640px 1fr;gap:90px;align-items:center}
.kick{font-size:28px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${C.lilac};margin:0 0 18px}
h1{font-size:84px;line-height:1.02;font-weight:800;letter-spacing:-.03em;margin:0}
ol{list-style:none;margin:0;padding:0;display:grid;gap:26px}
.st{display:flex;align-items:center;gap:28px;background:rgba(255,255,255,.07);border:2px solid rgba(255,255,255,.14);border-radius:24px;padding:26px 32px}
.n{flex:none;width:68px;height:68px;border-radius:50%;background:${C.accent};display:grid;place-items:center;font-size:36px;font-weight:800}
.tx{font-size:40px;line-height:1.2;font-weight:600;color:#fff}
.tx b{color:${C.lilac};font-weight:800}
.note{margin:34px 0 0;font-size:30px;color:#dcd8f7;font-weight:500;line-height:1.35}
.a{opacity:0}`)}
<div class="bg"></div><div class="brand a" id="b0">${MARK}<span>Know<b>Bot</b></span></div>
<div class="wrap"><div><p class="kick a" id="h0">${esc(kicker)}</p><h1 class="a" id="h1">${esc(title)}</h1>${note ? `<p class="note a" id="h2">${note}</p>` : ''}</div><ol>${items}</ol></div>
${RENDER_LIB}<script>
const N=${steps.length};
window.render=(t)=>{
  const show=(id,a,b)=>{const e=$('#'+id);if(!e)return;const k=ramp(t,a,b);e.style.opacity=k;e.style.transform='translateY('+(1-k)*22+'px)';};
  show('b0',.05,.5);show('h0',.15,.6);show('h1',.3,.8);
  const gap=Math.min(1.4,(${dur}-3)/Math.max(1,N));
  for(let i=0;i<N;i++){show('s'+i,.9+i*gap,1.4+i*gap);}
  show('h2',.9+N*gap,1.4+N*gap);
};
</script></body></html>`;
}

/** The three settings and their defaults, as a table on a KnowBot card. */
function settingsCardHtml() {
  const rows = [
    ['Chat bubble', 'On', 'A chat window on every page.'],
    ['Voice', 'Off', 'Visitors can talk to your bot.'],
    ['Homepage search', 'Off', 'A search box over your homepage.'],
  ].map(([n, d, w], i) => `<div class="row a" id="r${i}"><span class="nm">${n}</span><span class="df ${d === 'On' ? 'on' : ''}">${d} by default</span><span class="wh">${w}</span></div>`).join('');
  return `${pageHead(`
.bg{position:absolute;inset:0;background:radial-gradient(1200px 760px at 80% 15%,#3b2fa0 0,${C.deep} 48%,${C.night} 100%)}
.brand{position:absolute;left:140px;top:90px;display:flex;align-items:center;gap:14px;font-weight:700;font-size:34px} .brand .mark{width:54px} .brand b{color:${C.lilac}}
.wrap{position:absolute;left:140px;right:140px;top:220px}
.kick{font-size:28px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${C.lilac};margin:0 0 18px}
h1{font-size:80px;line-height:1.04;font-weight:800;letter-spacing:-.03em;margin:0 0 54px}
.row{display:grid;grid-template-columns:430px 300px 1fr;align-items:center;gap:30px;padding:28px 36px;border-radius:22px;background:rgba(255,255,255,.07);border:2px solid rgba(255,255,255,.14);margin:0 0 20px}
.nm{font-size:44px;font-weight:800} .wh{font-size:36px;color:#dcd8f7;font-weight:500}
.df{justify-self:start;font-size:30px;font-weight:700;border-radius:999px;padding:10px 24px;background:rgba(255,255,255,.12);color:#fff}
.df.on{background:${C.lilac};color:${C.deep}}
.note{font-size:32px;color:#dcd8f7;margin:34px 0 0;font-weight:500} .note b{color:#fff}
.a{opacity:0}`)}
<div class="bg"></div><div class="brand a" id="b0">${MARK}<span>Know<b>Bot</b></span></div>
<div class="wrap"><p class="kick a" id="h0">Settings</p><h1 class="a" id="h1">Three switches under Chat and search</h1>${rows}
<p class="note a" id="h2">Press <b>Save</b> after any change. Your chat's name, colours and logo are set in KnowBot.</p></div>
${RENDER_LIB}<script>
window.render=(t)=>{const show=(id,a,b)=>{const e=$('#'+id);if(!e)return;const k=ramp(t,a,b);e.style.opacity=k;e.style.transform='translateY('+(1-k)*22+'px)';};
show('b0',.05,.5);show('h0',.15,.6);show('h1',.3,.8);show('r0',1,1.5);show('r1',1.9,2.4);show('r2',2.8,3.3);show('h2',3.9,4.4);};
</script></body></html>`;
}

function endCardHtml() {
  return `${pageHead(`
.bg{position:absolute;inset:0;background:radial-gradient(1100px 800px at 50% 40%,#3b2fa0 0,${C.deep} 50%,${C.night} 100%)}
.c{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.c .mark{width:170px;color:#fff;margin:0 0 30px}
h1{font-size:88px;font-weight:800;letter-spacing:-.03em;margin:0} h1 b{color:${C.lilac}}
.tag{font-size:46px;font-weight:600;color:#fff;margin:40px 0 0}
.url{font-size:38px;font-weight:600;color:#fff;margin:40px 0 0;background:rgba(255,255,255,.1);border:2px solid rgba(255,255,255,.25);padding:16px 36px;border-radius:999px}
.a{opacity:0}`)}
<div class="bg"></div><div class="c"><div class="a" id="a0">${MARK}</div><h1 class="a" id="a1">Know<b>Bot</b></h1>
<p class="tag a" id="a2">Need help?</p><p class="url a" id="a3">knowbot.knowdrive.ai/support</p></div>
${RENDER_LIB}<script>window.render=(t)=>{[0,1,2,3].forEach((i)=>{const e=$('#a'+i);const k=ramp(t,.1+i*.15,.55+i*.15);e.style.opacity=k;e.style.transform='translateY('+(1-k)*20+'px)';});};</script></body></html>`;
}

/** The owner's own theme editor recording, fitted to the page area, over a caption band. */
async function renderEditorClip(browser) {
  const clipDur = Math.min(60, await probeDuration(EDITOR_CLIP));
  const bandPng = path.join(PARTS, 'editor-band.png');
  const page = await browser.newPage({ viewport: { width: FW, height: BAND } });
  await page.setContent(bandHtml({ text: 'App embeds, switch on Chat and search, then Save', kicker: 'Turn it on' }), { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: bandPng });
  await page.close();
  const out = path.join(PARTS, 'editor.mp4');
  const PH = FH - BAND;
  await ffmpeg(['-i', EDITOR_CLIP, '-loop', '1', '-i', bandPng, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-filter_complex', `[0:v]fps=${FPS},scale=${FW}:${PH}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${FW}:${PH}:(ow-iw)/2:(oh-ih)/2:color=${C.night},setsar=1[p];[1:v]fps=${FPS},scale=${FW}:${BAND},setsar=1[b];[p][b]vstack=inputs=2,fade=t=in:st=0:d=0.3,fade=t=out:st=${(clipDur - 0.4).toFixed(3)}:d=0.4,format=yuv420p[v]`,
    '-map', '[v]', '-map', '2:a', '-t', clipDur.toFixed(3), ...X264, ...AAC, out]);
  return { file: out, duration: clipDur };
}

// ------------------------------------------------------------------------------------------------ assemble
async function render() {
  await fsp.mkdir(PARTS, { recursive: true });
  const browser = await chromium.launch();
  const parts = [];
  const card = async (name, html, dur, chapter) => parts.push({ ...(await renderCard(browser, name, html, dur)), chapter });
  const rec = async (name, o) => { const r = await renderRecorded(browser, name, o); parts.push({ ...r, sub: r.chapters }); };
  try {
    await card('title', titleCardHtml({ kicker: 'Getting started', title: 'Turn on KnowBot in your theme', sub: 'One switch in your theme editor. About a minute.', demo: true }), 4.5, 'Intro');
    await rec('theme', { demo: 1 });
    await card('steps-theme', stepCardHtml({ kicker: 'Choose your theme', title: 'Your live theme, or another one', dur: 7,
      steps: ['<b>Open the theme editor</b> in KnowBot opens your live theme', 'For another theme: <b>Online Store</b>, then <b>Themes</b>', 'Press <b>Customize</b> on that theme, then open <b>App embeds</b>'] }), 7.5);
    await card('steps-on', stepCardHtml({ kicker: 'Turn it on', title: 'Switch on Chat and search', dur: 8,
      steps: ['In the theme editor, open <b>App embeds</b>', 'Switch on <b>Chat and search</b>', 'Press <b>Save</b>'] }), 7.5, 'Turn it on');
    if (EDITOR_CLIP) {
      if (!existsSync(EDITOR_CLIP)) throw new Error(`EDITOR_CLIP is missing: ${EDITOR_CLIP}`);
      parts.push({ ...(await renderEditorClip(browser)), chapter: 'In the theme editor' });
    }
    await card('steps-off', stepCardHtml({ kicker: 'Turn it off', title: 'Switch it off any time', dur: 8,
      steps: ['Open <b>App embeds</b> again', 'Switch off <b>Chat and search</b>', 'Press <b>Save</b>'],
      note: 'Uninstalling KnowBot removes it from your theme too.' }), 8, 'Turn it off');
    await card('steps-where', stepCardHtml({ kicker: 'Where it shows', title: 'On every page of your store', dur: 7,
      steps: ['Home, collection and product pages', 'Cart, pages, blog posts and the rest', 'Homepage search: the homepage only'],
      note: 'It is an app embed, so any theme works. No blocks to place.' }), 7, 'Where it shows');
    await rec('pages', { demo: 1 });
    await card('settings-card', settingsCardHtml(), 7, 'Settings');
    await rec('settings', { demo: 0 });
    await rec('live', { demo: 0 });
    await card('end', endCardHtml(), 4.5, 'End card');
  } finally { await browser.close(); }

  const list = path.join(PARTS, 'parts.ffconcat');
  await fsp.writeFile(list, `ffconcat version 1.0\n${parts.map((p) => `file '${path.basename(p.file)}'`).join('\n')}\n`);
  const joined = path.join(PARTS, 'joined.mp4');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined]);
  const final = path.join(OUT, 'knowbot-theme-onboarding.mp4');
  await ffmpeg(['-i', joined, '-c', 'copy', '-movflags', '+faststart', '-metadata', 'title=KnowBot: turn it on in your theme', final]);
  const total = await probeDuration(final);

  let t = 0; const chapters = [];
  for (const p of parts) {
    if (p.chapter) chapters.push({ t, title: p.chapter });
    for (const s of p.sub || []) chapters.push({ t: t + s.t, title: s.title });
    t += p.duration;
  }
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const chap = chapters.map((c) => `${mmss(c.t)} ${c.title}`).join('\n');
  if (/—/.test(chap)) throw new Error('em dash in the chapters');
  await fsp.writeFile(path.join(OUT, 'knowbot-theme-onboarding-chapters.txt'), `KnowBot: turn it on in your theme (${mmss(total)})\n\n${chap}\n`);

  // contact sheet: a frame every 5 s
  const sheetDir = path.join(OUT, 'sheet'); await fsp.rm(sheetDir, { recursive: true, force: true }); await fsp.mkdir(sheetDir, { recursive: true });
  const times = []; for (let s = 0; s < total; s += 5) times.push(s);
  for (const [i, s] of times.entries()) await ffmpeg(['-ss', String(s + 0.5), '-i', final, '-frames:v', '1', '-vf', 'scale=480:-1', path.join(sheetDir, `s${String(i).padStart(3, '0')}.png`)]);
  const b2 = await chromium.launch();
  try {
    const cols = 4, rows = Math.ceil(times.length / cols);
    const pg = await b2.newPage({ viewport: { width: cols * 500 + 20, height: rows * 310 + 20 } });
    const cells = times.map((s, i) => `<figure><img src="${pathToFileURL(path.join(sheetDir, `s${String(i).padStart(3, '0')}.png`)).href}"><figcaption>${mmss(s)}</figcaption></figure>`).join('');
    const sheetHtml = path.join(sheetDir, 'sheet.html');
    await fsp.writeFile(sheetHtml, `<html><body style="margin:0;padding:10px;background:#15151f;font:600 18px system-ui;color:#fff;display:grid;grid-template-columns:repeat(${cols},500px)">
      <style>figure{margin:0 10px 14px;width:480px} img{width:480px;display:block;border-radius:6px} figcaption{margin-top:6px}</style>${cells}</body></html>`);
    await pg.goto(pathToFileURL(sheetHtml).href, { waitUntil: 'load' });
    await pg.screenshot({ path: path.join(OUT, 'knowbot-theme-onboarding-contact.png'), fullPage: true });
  } finally { await b2.close(); }
  const size = (await fsp.stat(final)).size;
  log(`done: ${final} · ${mmss(total)} (${total.toFixed(1)} s) · ${(size / 1e6).toFixed(1)} MB`);
  console.log(chap);
}

if (!process.argv.includes('--render')) await record();
await render();
