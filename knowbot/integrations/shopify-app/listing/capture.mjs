// Captures the real KnowBot UI for the listing images, against the dev server and its fakes only (studio/test/
// dev-server.mjs with the fake Shopify, the fake model and the fake knowDrive): the app home on the fictional Lumen
// Bikes store, the questions check, the storefront chat, voice and Homepage search, Go live, and Stats & Leads after a
// chat led to orders. Writes PNGs (device scale 2) to <out>/raw. Used by make-images.mjs.
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startDevServer } from '../../../studio/test/dev-server.mjs';
import { signSessionToken } from '../../../server/test/fake-shopify.mjs';
import { productSvg } from './product-art.mjs';
import { startStorePage } from './store-page.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SHOP = 'lumen-bikes.myshopify.com';
const STORE_HOST = 'lumen-bikes.example'; // the store's own domain; the browser maps it to the local store page
const SCOPES = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[capture]', ...a);

/** Lumen Bikes in Shopify's Admin API (the same store as studio/test/shopify-home-smoke.mjs, every product with a photo). */
export function bikeContent() {
  const media = (h) => ({ alt: null, preview: { image: { url: `https://cdn.shopify.com/s/files/1/0001/files/${h}.svg?v=1`, altText: null } } });
  const v = (title, price) => ({ title, sku: `LB-${title.replace(/\W+/g, '').toUpperCase()}`, price: String(price), compareAtPrice: null, availableForSale: true, inventoryPolicy: 'DENY', inventoryQuantity: 4 });
  const p = (n, title, handle, desc, variants, extra = {}) => ({ id: `gid://shopify/Product/${n}`, title, handle, descriptionHtml: `<p>${desc}</p>`, vendor: 'Lumen', productType: 'Bikes', tags: ['bikes'],
    options: variants.length > 1 ? [{ name: 'Size', values: variants.map((x) => x.title) }] : [], featuredMedia: media(handle), onlineStoreUrl: null, variants, ...extra });
  return {
    products: [
      p(1, 'Trail Pro', 'trail-pro', 'A carbon trail bike with a lifetime frame warranty.', [v('M', 1299), v('L', 1299)]),
      p(2, 'Commuter Lite', 'commuter-lite', 'An aluminium city bike with mudguards and a rack.', [v('M', 799), v('L', 799)]),
      p(3, 'E-City', 'e-city', 'An electric city bike with a 60 km range.', [v('Default Title', 2199)]),
      p(4, 'Kids 16', 'kids-16', 'A light 16 inch bike for ages 4 to 6.', [v('Default Title', 249)]),
      p(5, 'Gravel X', 'gravel-x', 'A steel gravel bike for long days off road.', [v('Default Title', 1499)]),
    ],
    collections: [
      { id: 'gid://shopify/Collection/1', title: 'City bikes', handle: 'city', descriptionHtml: '<p>Bikes for towns.</p>', products: ['commuter-lite', 'e-city'] },
      { id: 'gid://shopify/Collection/2', title: 'Off road', handle: 'off-road', descriptionHtml: '<p>Bikes for trails.</p>', products: ['trail-pro', 'gravel-x'] },
    ],
    pages: [
      { id: 'gid://shopify/Page/1', title: 'About Lumen Bikes', handle: 'about', body: '<p>We build bikes in Portland.</p>' },
      { id: 'gid://shopify/Page/2', title: 'FAQ', handle: 'faq', body: '<h2>Do you ship to Canada?</h2><p>Yes, we ship to Canada for a flat $25 fee.</p>' },
      { id: 'gid://shopify/Page/3', title: 'Bike fitting', handle: 'fitting', body: '<p>Book a free fitting at our Portland shop.</p>' },
    ],
    articles: Array.from({ length: 4 }, (_, i) => ({ id: `gid://shopify/Article/${i + 1}`, title: `Riding tip ${i + 1}`, handle: `riding-tip-${i + 1}`, body: `<p>Tip ${i + 1}: check your tyre pressure weekly.</p>`, tags: ['tips'], blog: { title: 'Journal', handle: 'journal' } })),
    policies: [
      { type: 'REFUND_POLICY', title: 'Refund policy', body: '<p>Unridden bikes can be returned within 30 days of delivery for a full refund.</p>' },
      { type: 'SHIPPING_POLICY', title: 'Shipping policy', body: '<p>We ship in 2 business days.</p>' },
      { type: 'PRIVACY_POLICY', title: 'Privacy policy', body: '<p>We never sell your data.</p>' },
      { type: 'TERMS_OF_SERVICE', title: 'Terms of service', body: '<p>These terms apply to every order.</p>' },
    ],
  };
}

async function waitFor(page, fn, arg, timeout = 60000) { try { await page.waitForFunction(fn, arg, { timeout }); return true; } catch { return false; } }

/** Only the dev server, the local store page and the app's web fonts are reached; everything else is stubbed or refused. */
async function guard(context, devUrl) {
  await context.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (u.hostname === '127.0.0.1' || u.hostname === STORE_HOST || u.protocol === 'data:' || u.protocol === 'blob:') return r.continue();
    if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') return r.continue(); // the app's own font (Plus Jakarta Sans)
    if (u.hostname === 'cdn.shopify.com' && u.pathname.startsWith('/s/files/')) {
      const h = /files\/([a-z0-9-]+)\.svg/.exec(u.pathname)?.[1] || 'trail-pro';
      return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: productSvg(h) });
    }
    if (u.hostname === 'cdn.shopify.com') return r.fulfill({ status: 200, contentType: 'text/javascript', body: '/* App Bridge stand-in */' });
    if (u.hostname === 'admin.shopify.com') return r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Shopify admin</h1>' });
    return r.abort();
  });
}

export async function capture(RAW) {
  await fsp.mkdir(RAW, { recursive: true });
  const dev = await startDevServer({ speed: 8, shopify: true, studio: { shopifyQuestions: { paceMs: 10, concurrency: 8 } } });
  const F = dev.shopify;
  F.shop(SHOP).name = 'Lumen Bikes'; F.shop(SHOP).scope = SCOPES; F.shop(SHOP).primaryDomain = STORE_HOST;
  F.shop(SHOP).content = bikeContent();
  F.shop(SHOP).password = false; // the store is open
  F.shop(SHOP).subscription = F.activeSub({ name: 'Pro' }); // a plan is needed to use the app; never shown in the images
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${STORE_HOST} 127.0.0.1`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const contexts = [];
  const ctx = async ({ viewport = { width: 1100, height: 900 }, theme = 'light', mobile = false } = {}) => {
    const c = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme, locale: 'en-US', reducedMotion: 'reduce', ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
    await guard(c, dev.url); contexts.push(c); return c;
  };
  const token = () => signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret });
  const appHome = async (o = {}) => {
    const c = await ctx(o); const page = await c.newPage();
    await page.goto(`${dev.url}/api/shopify/app?shop=${SHOP}&host=x&embedded=1&id_token=${token()}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false', null, { timeout: 30000 });
    // the app's font loads without blocking the first paint (web/app.html): wait for it
    await page.waitForFunction(() => [...document.querySelectorAll('link[rel="stylesheet"]')].every((l) => l.media !== 'print'), null, { timeout: 15000 }).catch(() => log('the app font stylesheet did not load'));
    const font = await page.evaluate(async () => { try { await document.fonts.load('600 16px "Plus Jakarta Sans"'); await document.fonts.load('400 14px "Plus Jakarta Sans"'); } catch { /* reported below */ } return [...document.fonts].filter((f) => /Jakarta/.test(f.family) && f.status === 'loaded').length; });
    if (!font) log('the app font (Plus Jakarta Sans) did not load: the app home shows the system font');
    await page.evaluate(() => document.fonts.ready);
    return page;
  };
  const shot = async (page, name, opts = {}) => { const f = path.join(RAW, `${name}.png`); await page.screenshot({ path: f, ...opts }); log('wrote', name); };
  const elShot = async (page, sel, name) => { await page.locator(sel).first().screenshot({ path: path.join(RAW, `${name}.png`), animations: 'disabled' }); log('wrote', name); };
  let store = null;
  try {
    // ---- 1. the app home: what KnowBot found in the store, then Build
    const A = await appHome();
    await waitFor(A, () => document.querySelectorAll('#kb-scan-types .kb-type-n:not(.is-loading)').length >= 5, null, 30000);
    await elShot(A, '#kb-scan', 'found');
    await A.locator('#kb-build-go').click();
    if (!await waitFor(A, () => !document.getElementById('kb-done').hidden && document.getElementById('kb-done-chip').textContent === 'Ready', null, 180000)) throw new Error('the build did not finish');
    // Try your bot: a product question, then the off-topic test
    await A.locator('#kb-q').fill('Do you carry bikes?');
    await A.locator('#kb-ask-go').click();
    await waitFor(A, () => /Answered|Not in your store/.test(document.querySelector('#kb-answer .kb-chip')?.textContent || ''), null, 30000);
    await waitFor(A, () => [...document.querySelectorAll('#kb-answer .kb-prods img')].every((i) => i.complete), null, 10000);
    await elShot(A, '#kb-try', 'try-answer');
    await A.locator('#kb-sugs .kb-sug.is-off').click();
    await waitFor(A, () => /Not in your store/.test(document.querySelector('#kb-answer .kb-chip')?.textContent || '') && /weather/i.test(document.querySelector('#kb-answer .kb-a-q')?.textContent || ''), null, 30000);
    await elShot(A, '#kb-try', 'try-refused');

    // ---- 2. the questions check: run it, then open the first question to review
    const Q = await appHome({ viewport: { width: 1100, height: 1400 } });
    await waitFor(Q, () => !document.getElementById('kb-qs').hidden && !document.getElementById('kb-qs-intro').hidden, null, 30000);
    await Q.locator('#kb-qs-start').click();
    if (!await waitFor(Q, () => !document.getElementById('kb-qs-review').hidden, null, 300000)) throw new Error('the questions check did not finish');
    const first = Q.locator('#kb-qs-list .kb-qi.is-not_found').first();
    const qid = (await first.getAttribute('id')).replace('kb-qi-', '');
    await Q.locator(`#kb-qr-${qid}`).click();
    await sleep(400);
    await Q.evaluate(() => document.activeElement?.blur());
    // from the card's head to two rows under the open question
    const box = await Q.evaluate((id) => {
      const card = document.getElementById('kb-qs').getBoundingClientRect();
      const open = document.getElementById(`kb-qi-${id}`); const after = open.nextElementSibling?.nextElementSibling || open;
      return { x: card.x, y: card.y + scrollY, width: card.width, height: after.getBoundingClientRect().bottom + scrollY - (card.y + scrollY) + 1 };
    }, qid);
    await Q.screenshot({ path: path.join(RAW, 'qs.png'), clip: box, fullPage: true }); log('wrote qs');

    // ---- 3. the storefront: the chat, voice and Homepage search on the store's own domain
    const status = await (await fetch(`${dev.url}/api/shopify/status`, { headers: { authorization: `Bearer ${token()}` } })).json();
    const botId = status.bot.id;
    // KnowBot Studio for this bot (the app's "More settings in KnowBot Studio"): its link, exchanged for the owner's token
    const { studioUrl } = await (await fetch(`${dev.url}/api/shopify/studio`, { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: '{}' })).json();
    const su = new URL(studioUrl);
    const trial = await (await fetch(`${dev.url}/api/studio/trials/${su.searchParams.get('t')}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ k: su.searchParams.get('k') }) })).json();
    const TH = { authorization: `Bearer ${trial.token}`, 'content-type': 'application/json' };
    // Homepage search is published in the Studio (the theme embed's "Homepage search" box shows it on the store)
    const pub = await (await fetch(`${dev.url}/api/studio/trials/${trial.trialId}/site`, { method: 'POST', headers: TH, body: JSON.stringify({ published: true, regenerate: true }) })).json();
    log('Homepage search published:', pub.published);
    store = await startStorePage({ api: dev.url, bot: botId });
    const storeUrl = `http://${STORE_HOST}:${store.port}`;
    const cids = {};
    const storeChat = async (questions, name, { viewport = { width: 1280, height: 900 }, theme = 'light', click = false } = {}) => {
      const c = await ctx({ viewport, theme }); const page = await c.newPage();
      await page.goto(`${storeUrl}/`, { waitUntil: 'load' });
      await page.waitForSelector('.kb-launcher', { timeout: 20000 });
      await page.click('.kb-launcher');
      for (const q of questions) {
        const n = await page.locator('.kb-msg.kb-bot .kb-actions').count();
        await page.fill('.kb-input', q);
        await page.press('.kb-input', 'Enter');
        await page.waitForFunction((k) => document.querySelectorAll('.kb-msg.kb-bot .kb-actions').length > k || document.querySelector('.kb-msg.kb-bot.kb-error'), n, { timeout: 30000 }).catch(() => null);
        await sleep(400);
      }
      await page.waitForFunction(() => [...document.querySelectorAll('.kb-prod-media img')].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
      await page.evaluate(() => { document.activeElement?.blur(); });
      // the conversation from the shopper's first question (the greeting scrolled away)
      await page.evaluate(() => { const log = document.querySelector('.kb-log'); const u = log.querySelector('.kb-msg.kb-user'); if (u) log.scrollTop += u.getBoundingClientRect().top - log.getBoundingClientRect().top - 14; });
      await sleep(300);
      await shot(page, `store-${name}`);
      await elShot(page, '.kb-panel--widget', `panel-${name}`);
      if (click) {
        for (const a of await page.locator('.kb-msg a.kb-prod').all()) {
          const href = await a.getAttribute('href');
          const cid = new URL(href).searchParams.get('kb_cid'); const handle = /products\/([a-z0-9-]+)/.exec(href)?.[1];
          if (cid && handle && !cids[handle]) {
            const [pop] = await Promise.all([page.waitForEvent('popup', { timeout: 10000 }).catch(() => null), a.click()]);
            await pop?.close().catch(() => {});
            cids[handle] = cid;
          }
        }
        await page.bringToFront();
      }
      return page;
    };
    await storeChat(['How much is the Trail Pro?'], 'trail', { click: true });
    await storeChat(['Do you carry city bikes?'], 'city', { click: true });
    await storeChat(['Do you ship to Canada?', 'Do you rent bikes?'], 'honest');
    // Homepage search on a phone (the theme embed's "Homepage search"), a question answered, then voice mode from its mic.
    try {
      const c = await ctx({ viewport: { width: 390, height: 844 }, mobile: true }); const page = await c.newPage();
      await page.goto(`${storeUrl}/search`, { waitUntil: 'load' });
      const q = page.locator('knowbot-overlay #kb-q');
      await q.waitFor({ state: 'visible', timeout: 20000 });
      await sleep(800);
      await q.fill('Bikes for kids?');
      await q.press('Enter');
      // the answer: wait until it has its sources (the end of the answer), then show the question and the answer's start
      await page.waitForFunction(() => { const a = document.querySelector('knowbot-overlay')?.shadowRoot?.querySelector('.answer') || document.querySelector('knowbot-overlay .answer');
        return a && !a.hidden && /Sources/i.test(a.textContent || ''); }, null, { timeout: 30000 }).catch(() => log('phone search: no answer'));
      await sleep(1200);
      await page.evaluate(() => { document.activeElement?.blur(); const root = document.querySelector('knowbot-overlay')?.shadowRoot || document;
        // the search box at the top, the answer below it (whatever element scrolls the panel)
        const q = root.querySelector('#kb-q'); const field = q?.closest('form') || q?.parentElement; if (field) field.scrollIntoView({ block: 'start' }); });
      await sleep(400);
      await shot(page, 'phone-search');
      await page.locator('knowbot-overlay .mic').click();
      const vin = page.locator('knowbot-overlay .kbvm input');
      await vin.waitFor({ state: 'visible', timeout: 20000 });
      await sleep(1500);
      await vin.fill('How much is the Commuter Lite?');
      await vin.press('Enter');
      await page.locator('knowbot-overlay .kbvm-prods a.kb-prod').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => log('phone voice: no product card'));
      await sleep(2000);
      await page.evaluate(() => document.activeElement?.blur());
      await shot(page, 'phone-voice');
    } catch (e) { log('phone search or voice failed:', e.message.split('\n')[0]); }

    // ---- 4. orders after a chat: the store's web pixel reports them with the click id from the chat's link
    const order = async (handle, n, total, title) => {
      if (!cids[handle]) return log(`no click id for ${handle}`);
      const r = await fetch(`${dev.url}/api/v1/bots/${botId}/sale`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ cid: cids[handle], order: String(n), total, currency: 'USD', via: 'pixel', items: [{ title, quantity: 1 }] }) });
      log('order', n, r.status, (await r.text()).slice(0, 120));
    };
    await order('trail-pro', 1001, '1299.00', 'Trail Pro');
    await order('commuter-lite', 1002, '799.00', 'Commuter Lite');

    // ---- 5. Go live, once the store has seen the chat
    const G = await appHome();
    await waitFor(G, () => !document.getElementById('kb-done').hidden && /Live/.test(document.getElementById('kb-store-state')?.innerText || ''), null, 20000);
    await elShot(G, '#kb-status', 'golive');
    const gbox = await G.evaluate(() => {
      const card = document.getElementById('kb-status').getBoundingClientRect();
      const items = [...document.querySelectorAll('#kb-list .kb-item')];
      return { x: card.x, y: card.y + scrollY, width: card.width, height: items[1].getBoundingClientRect().bottom + scrollY - (card.y + scrollY) - 2 };
    });
    await G.screenshot({ path: path.join(RAW, 'golive-top.png'), clip: gbox, fullPage: true }); log('wrote golive-top');

    // ---- 6. KnowBot Studio, Stats & Leads: clicks and orders after a chat
    {
      const c = await ctx({ viewport: { width: 1440, height: 1000 } });
      await c.addInitScript((t) => { try { localStorage.setItem('kb-landing', 'skip'); localStorage.setItem('knowbot-theme', 'light'); localStorage.setItem('kb-studio:v1', JSON.stringify({ trial: { id: t.trialId, token: t.token, expiresAt: t.expiresAt }, ui: { view: 'bot' }, milestones: { firstFile: 1, firstReady: 1, firstCited: 1 } })); } catch { /* */ } }, trial);
      const page = await c.newPage();
      await page.goto(`${dev.studioUrl}#stats?range=7`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#kb-sales', { timeout: 30000 });
      await page.waitForFunction(() => !document.querySelector('.kb-stats-body[aria-busy]'), null, { timeout: 15000 }).catch(() => {});
      await page.setViewportSize({ width: 1440, height: 3400 });
      await sleep(800);
      await page.locator('#kb-sales').scrollIntoViewIfNeeded();
      await elShot(page, '#kb-sales', 'sales');
      await shot(page, 'studio-stats', { fullPage: false });
    }
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await browser.close().catch(() => {});
    await store?.close();
    await dev.close().catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await capture(process.argv[2] || path.join(__dirname, 'out', 'raw'));
}
