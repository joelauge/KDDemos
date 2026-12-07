#!/usr/bin/env node
// The Shopify app home (/api/shopify/app, integrations/shopify-app/web/) in a real browser (Playwright) against
// studio/test/dev-server.mjs with the fake Shopify (server/test/fake-shopify.mjs) and the fake Shopify-shaped store.
// App Bridge is stood in for (the smoke has no Shopify admin): the page falls back to the id_token Shopify puts in the
// URL on first load, signed here like Shopify does. Never a real service.
//
//   1. No plan: the app opens Shopify's plan page; with kb_stay the plan card shows
//   2. Step 1, What KnowBot found in your store: the shop named, Admin API counts per type, ticks, "Build your bot
//      from N items" follows the ticks
//   3. Step 2, building: live per-type progress, items read, atoms, product cards, "Just read", "You can leave this
//      page"; a reload mid-build picks the import up
//   The store is a development store: its storefront password is on. The import reads Shopify's Admin API, so the
//   password never stops it and no password banner shows on the normal path.
//   4. Done: the summary, the knowledge map, Try your bot while the store is private (an answer with its sources, then
//      an off-topic refusal), Go live on your store: "Waiting for your store to open" (Private) above the theme
//      editor's app embed, plan and billing, sale tracking; the store's chat bubble says only "Chat opens when the store
//      opens."; then the password goes off: "Live", and the chat bubble answers
//   5. An install without the read access (the storefront fallback) and a storefront password: Step 1 says so; a
//      Build's import fails and says how to fix it; Check again after it is off imports the store
//   4c. Chat appearance: the card after the summary, near Go live; edit the title, subtitle, greeting and accent, and
//      the preview follows as they type (a weak accent is warned about); "Use my store's brand" fills the colours and logo
//      from Shopify's brand settings; a logo upload; Save; then the store's chat bubble shows the new title, colours and
//      logo (header avatar and the chat button); Reset to defaults
//   Each state: desktop 1280 and phone 390 (no horizontal scroll), light and dark, axe (WCAG A/AA), no em dashes, no
//   generic Studio steps (no website address, no embed code, no checkout).
//
//   npm run shopify:home:smoke            # SHOTS=<dir> keeps the screenshots somewhere else (default: a temp dir)
//                                          # LOOK_SHOTS=<dir> also copies the Chat appearance screenshots there
import path from 'node:path';
import http from 'node:http';
import { promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import { startDevServer } from './dev-server.mjs';
import { outDir, injectAxe, watchErrors } from './smoke-util.mjs';
import { signSessionToken, pngBytes } from '../../server/test/fake-shopify.mjs';

delete process.env.KNOWDRIVE_API_KEY;
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = outDir('shopify-home', process.env.SHOTS);

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`  [${ok ? 'ok  ' : 'FAIL'}] ${name}${detail ? ` · ${String(detail).slice(0, 240)}` : ''}`); if (!ok) failures++; return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DESKTOP = { width: 1280, height: 900 }, PHONE = { width: 390, height: 844 };
const SCOPES = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies';
const OLD_SCOPES = 'write_pixels,read_customer_events'; // an install from before the read scopes: the storefront fallback
/** Lumen Bikes in Shopify's Admin API: 5 products (7 variants), 2 collections, 3 pages, 4 blog posts, 4 policies. */
function bikeContent() {
  const media = (h) => ({ alt: null, preview: { image: { url: `https://cdn.shopify.com/s/files/1/0001/files/${h}.svg?v=1`, altText: null } } });
  const v = (title, price, extra = {}) => ({ title, sku: `LB-${title.replace(/\W+/g, '').toUpperCase()}`, price: String(price), compareAtPrice: null, availableForSale: true, inventoryPolicy: 'DENY', inventoryQuantity: 4, ...extra });
  const p = (n, title, handle, desc, variants, extra = {}) => ({ id: `gid://shopify/Product/${n}`, title, handle, descriptionHtml: `<p>${desc}</p>`, vendor: 'Lumen', productType: 'Bikes', tags: ['bikes'],
    options: variants.length > 1 ? [{ name: 'Size', values: variants.map((x) => x.title) }] : [], featuredMedia: null, onlineStoreUrl: null, variants, ...extra });
  return {
    products: [
      p(1, 'Trail Pro', 'trail-pro', 'A carbon trail bike with a lifetime frame warranty.', [v('M', 1299), v('L', 1299)],
        { featuredMedia: { alt: 'Trail Pro in teal', preview: { image: { url: 'https://cdn.shopify.com/s/files/1/0001/files/trail-pro.svg?v=1', altText: null } } } }),
      p(2, 'Commuter Lite', 'commuter-lite', 'An aluminium city bike with mudguards and a rack.', [v('M', 799), v('L', 799)], { featuredMedia: media('commuter-lite') }),
      p(3, 'E-City', 'e-city', 'An electric city bike with a 60 km range.', [v('Default Title', 2199)], { featuredMedia: media('e-city') }),
      p(4, 'Kids 16', 'kids-16', 'A light 16 inch bike for ages 4 to 6.', [v('Default Title', 249)]),
      p(5, 'Gravel X', 'gravel-x', 'A steel gravel bike for long days off road.', [v('Default Title', 1499)]),
      // in the City bikes collection but not sold: a draft and an unpublished product (never imported, named or carded)
      p(6, 'Night Rider', 'night-rider', 'A city bike with built-in lights.', [v('Default Title', 999)], { status: 'DRAFT' }),
      p(7, 'Prototype Cargo', 'prototype-cargo', 'A cargo bike we are still testing.', [v('Default Title', 3499)], { published: false }),
    ],
    collections: [
      { id: 'gid://shopify/Collection/1', title: 'City bikes', handle: 'city', descriptionHtml: '<p>Bikes for towns.</p>', products: ['commuter-lite', 'night-rider', 'e-city', 'prototype-cargo'] },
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

/** A product photo from the store's CDN (a stand-in drawing). */
const photo = (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml',
  body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="#e8f1ee"/><g fill="none" stroke="#0f766e" stroke-width="5"><circle cx="48" cy="80" r="22"/><circle cx="112" cy="80" r="22"/><path d="M48 80l22-34h28l14 34M70 46l12 34"/></g></svg>' });
let browser, dev;
const contexts = [];
// The app home folds each section to its heading (app.js FOLDS) and remembers each one per browser. The checks read
// every section's content, so they open as a merchant who opened them all once; `folded: true` is a first visit.
const FOLDS = ['kb-done', 'kb-try', 'kb-qs', 'kb-look', 'kb-phone-home', 'kb-stats-home', 'kb-kd', 'kb-status'];
async function open(shop, { theme = 'light', viewport = DESKTOP, stay = false, wait = true, folded = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme });
  if (!folded) await context.addInitScript((ids) => { try { for (const id of ids) localStorage.setItem(`kb-fold:${id}`, '1'); } catch { /* */ } }, FOLDS);
  contexts.push(context);
  const page = await context.newPage();
  const errors = watchErrors(page, { allow: [/admin\.shopify\.com|myshopify\.com|cdn\.shopify\.com|lumen-bikes\.example/] });
  await page.route('https://cdn.shopify.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '/* App Bridge stand-in */' }));
  await page.route('https://cdn.shopify.com/s/files/**', photo); // product photos (Shopify's CDN)
  await page.route('https://admin.shopify.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Shopify admin</h1>' }));
  const go = async () => {
    const tok = signSessionToken({ shop, clientId: dev.shopify.clientId, secret: dev.shopify.clientSecret });
    await page.goto(`${dev.url}/api/shopify/app?shop=${shop}&host=x&embedded=1&id_token=${tok}${stay ? '&kb_stay=1' : ''}`, { waitUntil: 'domcontentloaded' });
    if (wait) await page.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false' || document.querySelector('#kb-msg.is-error'), null, { timeout: 30000 });
  };
  await go();
  return { context, page, errors, reload: go };
}
const visible = (page, sel) => page.locator(sel).isVisible();
const text = (page, sel) => page.locator(sel).innerText();
async function axe(page, label) {
  try {
    await injectAxe(page);
    const v = await page.evaluate(async () => (await window.axe.run(document.body, { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((x) => `${x.id}: ${x.nodes.length} (${x.nodes[0]?.target})`));
    check(`axe: no WCAG A/AA violations (${label})`, !v.length, v.join(', '));
  } catch (e) { check(`axe ran (${label})`, false, e.message); }
}
async function hygiene(page, label) {
  const body = await page.evaluate(() => document.body.innerText);
  check(`no em dashes (${label})`, !/—/.test(body));
  // the setup steps only: Stats & Leads (#kb-stats-home) is the Studio's shared report, whose "Checkout links sent"
  // counts are a report, not a step
  const steps = await page.evaluate(() => { const c = document.body.cloneNode(true); c.querySelector('#kb-stats-home')?.remove(); document.body.append(c); c.hidden = false; const t = c.innerText; c.remove(); return t; });
  check(`no generic Studio steps: no website address, embed code, checkout (${label})`, !/paste|your website address|embed code|checkout|Stripe|enter a (store|site) url/i.test(steps), (steps.match(/[^\n]{0,60}(paste|website address|embed code|checkout|Stripe)[^\n]{0,60}/i) || [])[0]);
  const vendors = (body.match(/\b(Polaris|Google|Anthropic|Claude|OpenAI|Stripe|Twilio)\b/g) || []);
  check(`no vendor names beyond Shopify (${label})`, !vendors.length, vendors.join(', '));
}
async function noScroll(page, label) {
  check(`phone: no horizontal scroll (${label})`, !(await page.evaluate(() => document.scrollingElement.scrollWidth > innerWidth + 1)));
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
/** The product card row sits above the answer's text (bounding boxes). */
const cardsAbove = (page, rowSel, textSel) => page.evaluate(([r, t]) => {
  const a = document.querySelector(r)?.getBoundingClientRect(), b = document.querySelector(t)?.getBoundingClientRect();
  return !!a && !!b && a.height > 0 && a.bottom <= b.top + 1;
}, [rowSel, textSel]);
/** A copy of a Chat appearance screenshot (LOOK_SHOTS=<dir>), when asked for. */
async function keepLook(file) {
  if (!process.env.LOOK_SHOTS) return;
  await fsp.mkdir(process.env.LOOK_SHOTS, { recursive: true });
  await fsp.copyFile(path.join(SHOTS, file), path.join(process.env.LOOK_SHOTS, file));
}
/** A copy of a screenshot for the owner (CARDS_SHOTS=<dir>), when asked for. */
async function keep(file, as) {
  if (!process.env.CARDS_SHOTS) return;
  await fsp.mkdir(process.env.CARDS_SHOTS, { recursive: true });
  await fsp.copyFile(path.join(SHOTS, file), path.join(process.env.CARDS_SHOTS, as));
}
const BIKES = ['trail-pro', 'commuter-lite', 'e-city', 'kids-16', 'gravel-x'];
/** Try your bot: "Do you carry bikes?" answers with a card per bike (each a link to its page) above a short list. */
async function tryCategory(X, { name, phone = false }) {
  await X.page.locator('#kb-q').fill('Do you carry bikes?');
  await X.page.locator('#kb-ask-go').click();
  await waitFor(X.page, () => /Do you carry bikes/.test(document.querySelector('#kb-answer .kb-a-q')?.textContent || '') && /Answered|Not in your store/.test(document.querySelector('#kb-answer .kb-chip')?.textContent || ''), null, 30000);
  await waitFor(X.page, () => [...document.querySelectorAll('#kb-answer .kb-prods img')].every((i) => i.complete), null, 10000);
  const r = await X.page.evaluate(() => ({ text: document.querySelector('#kb-answer .kb-a-text')?.textContent || '',
    cards: [...document.querySelectorAll('#kb-answer .kb-prods > li > a.kb-prod')].map((a) => ({ href: a.href, title: a.querySelector('.kb-prod-t')?.textContent || '', label: a.getAttribute('aria-label') || '', tab: a.tabIndex, price: a.querySelector('.kb-prod-p b')?.textContent || '' })),
    links: [...document.querySelectorAll('#kb-answer .kb-a-text a')].map((a) => a.href) }));
  check(`Try your bot: a card per bike the store sells, each a link to its page (${name})`, r.cards.length === BIKES.length && BIKES.every((b, i) => new RegExp(`/products/${b}$`).test(r.cards[i]?.href || '')), JSON.stringify(r.cards.map((c) => c.href)));
  check(`Try your bot: each card named by its title, keyboard reachable, priced in the store's currency (${name})`, r.cards.every((c) => c.title && c.label.startsWith(c.title) && c.tab === 0 && /\$/.test(c.price)), JSON.stringify(r.cards));
  check(`Try your bot: the cards come first, above the answer's text (${name})`, await cardsAbove(X.page, '#kb-answer .kb-prods', '#kb-answer .kb-a-text'));
  check(`Try your bot: "Yes, we carry bikes:" then one line per bike, the link on its title (${name})`, /^Yes, we carry bikes:/.test(r.text) && r.links.length === BIKES.length && /\$1,?299/.test(r.text), r.text.slice(0, 300));
  check(`Try your bot: no quote dump, no draft or unpublished bike, no Markdown (${name})`, !/From |price:|brand:|type:|Night Rider|Prototype Cargo|\]\(http|\*\*|\b(?:my|your) files\b/i.test(r.text), r.text.slice(0, 300));
  if (phone) await noScroll(X.page, `try your bot, ${name}`);
  await X.page.locator('#kb-answer .kb-prods a.kb-prod').first().focus();
  await X.page.keyboard.press('Shift+Tab'); await X.page.keyboard.press('Tab'); // focus by keyboard (:focus-visible)
  check(`Try your bot: a focused card shows its focus ring (${name})`, await X.page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return document.activeElement.classList.contains('kb-prod') && (cs.boxShadow !== 'none' || cs.outlineStyle !== 'none'); }));
  await X.page.evaluate(() => document.activeElement.blur());
  await X.page.locator('#kb-try').screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await keep(`${name}.png`, `${name}.png`);
}
async function waitFor(page, fn, arg, timeout = 60000) { try { await page.waitForFunction(fn, arg, { timeout }); return true; } catch { return false; } }

try {
  await fsp.mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch({ headless: !process.env.HEADED });
  dev = await startDevServer({ speed: 8, shopify: true, studio: { shopifyQuestions: { paceMs: 40, concurrency: 4 } } });
  const F = dev.shopify;
  const SHOP = 'lumen-bikes.myshopify.com', LOCK = 'lumen-dev.myshopify.com', NOPLAN = 'no-plan.myshopify.com';
  for (const [s, name] of [[SHOP, 'Lumen Bikes'], [LOCK, 'Lumen Bikes (dev)'], [NOPLAN, 'No Plan Shop']]) { F.shop(s).name = name; F.shop(s).scope = SCOPES; F.shop(s).primaryDomain = s.replace('.myshopify.com', '.example'); }
  F.shop(SHOP).primaryDomain = 'lumen-bikes.example';
  F.shop(SHOP).scope = `${SCOPES},read_brand`; // "Use my store's brand" reads Shop.brand (the other shops: no read_brand, no button)
  F.shop(SHOP).content = bikeContent();
  F.shop(LOCK).scope = OLD_SCOPES;
  check('the store has its storefront password on (a development store)', F.shop(SHOP).password === true);
  F.shop(SHOP).subscription = F.activeSub({ trialDays: 14, name: 'Pro' });
  F.shop(LOCK).subscription = F.activeSub({ trialDays: 14, name: 'Pro' });

  console.log('1. No plan: the plan page');
  {
    const A = await open(NOPLAN, { wait: false });
    const went = await waitFor(A.page, () => location.host.includes('admin.shopify.com'), null, 15000);
    check('no plan: the app opens Shopify\'s plan page', went && /\/store\/no-plan\/charges\/knowbot\/pricing_plans/.test(A.page.url()), A.page.url());
    const B = await open(NOPLAN, { stay: true });
    check('kb_stay: the plan card', await visible(B.page, '#kb-plan'));
    const offer = await text(B.page, '#kb-plan-offer');
    check('the plan card shows the plan, its prices and its free trial', /^KnowBot: \$649 per month or \$6,490 per year, with a 30-day free trial\.$/.test(offer), offer);
    check('the shop is named in the header', /No Plan Shop/.test(await text(B.page, '#kb-shop')));
    await shot(B.page, '0-no-plan-desktop');
  }

  console.log('2. Step 1: what KnowBot found in your store');
  const scan = async (page) => { await waitFor(page, () => document.querySelectorAll('#kb-scan-types .kb-type-n:not(.is-loading)').length >= 5, null, 30000); };
  const A = await open(SHOP);
  await scan(A.page);
  {
    check('Step 1 shows', await visible(A.page, '#kb-scan'));
    const head = await text(A.page, '#kb-shop');
    check('the shop is named: name and myshopify domain', /Lumen Bikes/.test(head) && /lumen-bikes\.myshopify\.com/.test(head), head);
    const rows = await A.page.$$eval('#kb-scan-types .kb-type', (els) => els.map((e) => [e.querySelector('b').textContent, e.querySelector('.kb-type-n').textContent, e.querySelector('input').checked, e.querySelector('small').textContent]));
    check('counts per type from the store (Admin API)', JSON.stringify(rows.map((r) => [r[0], r[1]])) === JSON.stringify([['Products', '5'], ['Collections', '2'], ['Pages', '3'], ['Blog posts', '4'], ['Policies', '4']]), JSON.stringify(rows));
    check('details: variants, policy names', rows[0][3] === '7 variants' && rows[4][3] === 'Returns, Shipping, Privacy, Terms', JSON.stringify(rows.map((r) => r[3])));
    check('every type is ticked', rows.every((r) => r[2]));
    check('"Build your bot from 18 items"', (await text(A.page, '#kb-build-go')) === 'Build your bot from 18 items', await text(A.page, '#kb-build-go'));
    check('the storefront password does not stop it: no password banner, Build is on', !(await visible(A.page, '#kb-locked')) && !(await A.page.locator('#kb-build-go').isDisabled()));
    check('it learns what the store publishes, through Shopify', /learns only what Lumen Bikes publishes/.test(await text(A.page, '#kb-scan-sub')), await text(A.page, '#kb-scan-sub'));
    check('no website address is asked for', !(await A.page.locator('input[type="url"], input[name*="url" i]').count()));
    await hygiene(A.page, 'step 1');
    await axe(A.page, 'step 1, light');
    await shot(A.page, '1-found-desktop');
    await A.page.locator('label[for="kb-t-blog"]').click();
    check('untick Blog posts: "from 14 items"', (await text(A.page, '#kb-build-go')) === 'Build your bot from 14 items', await text(A.page, '#kb-build-go'));
    await A.page.keyboard.press('Space'); // focus stays on the checkbox: Space ticks it again
    check('keyboard: Space ticks it again', (await text(A.page, '#kb-build-go')) === 'Build your bot from 18 items', await text(A.page, '#kb-build-go'));
    for (const [theme, viewport, name] of [['light', PHONE, '1-found-phone'], ['dark', DESKTOP, '1-found-desktop-dark'], ['dark', PHONE, '1-found-phone-dark']]) {
      const P = await open(SHOP, { theme, viewport });
      await scan(P.page);
      if (viewport === PHONE) await noScroll(P.page, name);
      if (theme === 'dark' && viewport === DESKTOP) await axe(P.page, 'step 1, dark');
      await shot(P.page, name);
      await P.context.close();
    }
  }

  console.log('3. Step 2: building, live');
  {
    F.shop(SHOP).pageSize = 1; F.shop(SHOP).delayMs = 500; // one item per Admin API read, slowly, so the live view can be watched
    await A.page.locator('#kb-build-go').click();
    check('the live view shows', await waitFor(A.page, () => !document.getElementById('kb-run').hidden, null, 30000));
    // a reload (here: the page opened again, at phone width) picks the running import up
    const P = await open(SHOP, { viewport: PHONE });
    check('a reload mid-build picks the import up', await waitFor(P.page, () => !document.getElementById('kb-run').hidden, null, 10000));
    const D = await open(SHOP, { theme: 'dark' });
    if (check('dark: the live view', await waitFor(D.page, () => !document.getElementById('kb-run').hidden && document.querySelectorAll('#kb-run-recent .kb-r-t').length > 0, null, 15000))) { await axe(D.page, 'building, dark'); await shot(D.page, '2-building-desktop-dark'); }
    await D.context.close();
    await waitFor(A.page, () => (document.querySelectorAll('#kb-run-recent .kb-r-t').length > 0 && Number(document.getElementById('kb-run-read').textContent.replace(/,/g, '')) > 0) || document.getElementById('kb-run').hidden, null, 40000);
    const run = await A.page.evaluate(() => ({ title: document.getElementById('kb-run-t').textContent, read: document.getElementById('kb-run-read').textContent, of: document.getElementById('kb-run-of').textContent,
      kinds: [...document.querySelectorAll('#kb-run-kinds li')].map((l) => l.innerText.replace(/\s+/g, ' ')), recent: document.querySelectorAll('#kb-run-recent .kb-r-t').length, hidden: document.getElementById('kb-run').hidden,
      leave: document.querySelector('.kb-leave').textContent, time: document.getElementById('kb-run-time').textContent }));
    check('still building (Shopify answers slowly here)', !run.hidden, JSON.stringify(run));
    check('the shop is named in the title', /Lumen Bikes/.test(run.title), run.title);
    check('items read of the total', Number(run.read) > 0 && /of \d+/.test(run.of), `${run.read}${run.of}`);
    check('per-type rows with done / total (the types the storefront has)', run.kinds.length >= 3 && run.kinds.every((k) => /\d+ \/ [1-9]\d*/.test(k)), run.kinds.join(' | '));
    check('"Just read" lists items', run.recent > 0);
    check('"You can leave this page. It keeps going"', /You can leave this page\. It keeps going/.test(run.leave));
    check('a running clock', /^\d+:\d\d$/.test(run.time), run.time);
    await hygiene(A.page, 'building');
    await axe(A.page, 'building, light');
    await shot(A.page, '2-building-desktop');
    await waitFor(P.page, () => document.querySelectorAll('#kb-run-recent .kb-r-t').length > 0, null, 10000);
    await noScroll(P.page, 'building');
    await shot(P.page, '2-building-phone');
    await P.context.close();
    F.shop(SHOP).delayMs = 0;
  }

  console.log('4. Done: the summary, Try your bot, Go live on your store');
  {
    check('the summary shows', await waitFor(A.page, () => !document.getElementById('kb-done').hidden, null, 120000));
    check('every item learnt (Ready)', await waitFor(A.page, () => document.getElementById('kb-done-chip').textContent === 'Ready', null, 60000), await text(A.page, '#kb-done-chip'));
    const d = await A.page.evaluate(() => ({ title: document.getElementById('kb-done-t').textContent, read: document.getElementById('kb-done-read').textContent, atoms: document.getElementById('kb-done-atoms').textContent,
      cards: document.getElementById('kb-done-cards').textContent, fail: document.getElementById('kb-done-fail').textContent, map: document.querySelectorAll('#kb-map i').length,
      legend: [...document.querySelectorAll('#kb-legend li')].map((l) => l.textContent), sugs: [...document.querySelectorAll('#kb-sugs .kb-sug')].map((b) => b.textContent),
      steps: [...document.querySelectorAll('#kb-list .kb-item')].map((l) => l.innerText.replace(/\s+/g, ' ')), links: [...document.querySelectorAll('#kb-list a')].map((a) => a.href) }));
    check('"Your bot knows Lumen Bikes"', d.title === 'Your bot knows Lumen Bikes', d.title);
    check('items, atoms and product cards counted', Number(d.read) >= 5 && Number(d.atoms.replace(/,/g, '')) > 0 && Number(d.cards) >= 5, JSON.stringify(d));
    check('the knowledge map: one square per item', d.map >= Number(d.read), `${d.map} squares`);
    check('the legend: ingested items per type', d.legend.length >= 3 && d.legend.some((l) => /^Products\d+$/.test(l)) && !d.legend.some((l) => /\D0$/.test(l)), d.legend.join(' | '));
    check('Try your bot: questions about the store\'s own products and policies, and an off-topic test', d.sugs.some((s) => /Trail Pro|Commuter|E-City|Kids|Gravel/.test(s)) && d.sugs.some((s) => /return policy/.test(s)) && d.sugs.some((s) => /^Off-topic test/.test(s)), d.sugs.join(' | '));
    check('every item imported: as many as step 1 counted', Number(d.read) === 18, d.read);
    check('Go live: the store\'s state, theme, plan and billing, phone number, sale tracking, your bot', d.steps.length === 6 && /Turn on in your theme/.test(d.steps[1]) && /Chat and search/.test(d.steps[1]) && /Plan and billing.*Pro, \$649 per month, free trial until .*Billed through Shopify/.test(d.steps[2]) && /^Phone number .*Optional$/.test(d.steps[3]) && /Sale tracking.*Done/.test(d.steps[4]) && /^Your bot /.test(d.steps[5]), d.steps.map((x) => x.slice(0, 40)).join(' | '));
    check('"Waiting for your store to open", Private', /^Waiting for your store to open Your bot goes live when you remove the password\. Private$/.test(d.steps[0]), d.steps[0]);
    check('no password banner and no Check again on the normal path', !(await visible(A.page, '#kb-locked')));
    check('the theme editor deep link (app embed on)', d.links.some((h) => /lumen-bikes\.myshopify\.com\/admin\/themes\/current\/editor\?context=apps.*activateAppId=/.test(h)), d.links.join(' '));
    {
      const how = await A.page.evaluate(async () => { const d = document.querySelector('#kb-list .kb-howto'); if (!d) return null; const before = !!d.querySelector('video'); d.open = true; await new Promise((r) => setTimeout(r, 50)); const v = d.querySelector('video'); return { before, src: v?.getAttribute('src'), controls: v?.hasAttribute('controls') }; });
      check('Turn on in your theme: "Watch how" opens the onboarding video (loaded only when opened)', how && !how.before && /\/media\/knowbot-theme-onboarding\.mp4$/.test(how.src || '') && how.controls, JSON.stringify(how));
      await A.page.evaluate(() => { const d = document.querySelector('#kb-list .kb-howto'); if (d) d.open = false; });
    }
    check('Manage plan: Shopify\'s plan page', d.links.some((h) => /admin\.shopify\.com\/store\/lumen-bikes\/charges\/knowbot\/pricing_plans/.test(h)));
    {
      // a first visit: done sections show their heading and Show more; Go live opens by itself while there is still
      // something to do there (here: the store is private and the embed is off)
      const F1 = await open(SHOP, { folded: true });
      const f = await F1.page.evaluate((ids) => ids.filter((id) => !document.getElementById(id).hidden).map((id) => ({ id, open: !document.getElementById(`${id}-body`)?.hidden, btn: document.getElementById(`${id}-fold`)?.getAttribute('aria-expanded') })), FOLDS);
      const opened = f.filter((x) => x.open).map((x) => x.id).sort().join(',');
      check('a first visit: finished sections folded (Show more), Go live open', f.length >= 5 && f.every((x) => x.open === (x.btn === 'true')) && /kb-status/.test(opened) && ['kb-done', 'kb-try', 'kb-look'].every((id) => f.some((x) => x.id === id && !x.open)), `open: ${opened}`);
      await F1.context.close();
    }
    await hygiene(A.page, 'done');
    await axe(A.page, 'done, light');
    await shot(A.page, '3-done-desktop');
    // Try your bot: a product question, then the off-topic test
    await A.page.locator('#kb-sugs .kb-sug').first().click();
    await waitFor(A.page, () => !/Looking in your store/.test(document.querySelector('#kb-answer .kb-a-text')?.textContent || 'Looking in your store'), null, 30000);
    const a1 = await A.page.evaluate(() => ({ chip: document.querySelector('#kb-answer .kb-chip')?.textContent, text: document.querySelector('#kb-answer .kb-a-text')?.textContent, srcs: [...document.querySelectorAll('#kb-answer .kb-srcs li')].map((l) => l.textContent) }));
    check('an answer from the store, with its sources', /Answered from \d+ source/.test(a1.chip || '') && a1.srcs.length > 0 && a1.text.length > 10, JSON.stringify(a1));
    check('the answer\'s links are links (no Markdown shown)', !/\]\(http/.test(a1.text) && !/\*\*/.test(a1.text), a1.text.slice(0, 160));
    await waitFor(A.page, () => [...document.querySelectorAll('#kb-answer .kb-prods img')].some((i) => i.complete && i.naturalWidth > 0), null, 10000);
    const p1 = await A.page.evaluate(() => { const c = document.querySelector('#kb-answer .kb-prods a.kb-prod'); return c ? { href: c.href, label: c.getAttribute('aria-label'), img: !!c.querySelector('img')?.naturalWidth, price: c.querySelector('.kb-prod-p b')?.textContent } : null; });
    check('Try your bot: the product\'s card above the answer, with its photo and price', !!p1?.img && /\/products\/trail-pro$/.test(p1.href) && /1,?299/.test(p1.price || ''), JSON.stringify(p1));
    check('Try your bot: the card comes first, above the answer\'s text', await cardsAbove(A.page, '#kb-answer .kb-prods', '#kb-answer .kb-a-text'));
    // a category ask: a card for every bike the store sells, each one a link to its page, then a short list
    await tryCategory(A, { name: 'try-your-bot-desktop' });
    await axe(A.page, 'try your bot');
    await A.page.locator('#kb-try').screenshot({ path: path.join(SHOTS, '3-try-answer-desktop.png') });
    await A.page.locator('#kb-sugs .kb-sug.is-off').click();
    await waitFor(A.page, () => /Not in your store|Answered/.test(document.querySelector('#kb-answer .kb-chip')?.textContent || '') && /weather/i.test(document.querySelector('#kb-answer .kb-a-q')?.textContent || ''), null, 30000);
    const a2 = await A.page.evaluate(() => ({ chip: document.querySelector('#kb-answer .kb-chip')?.textContent, text: document.querySelector('#kb-answer .kb-a-text')?.textContent, refused: document.getElementById('kb-answer').classList.contains('is-refused') }));
    check('the off-topic test is refused, and says so', a2.refused && /Not in your store/.test(a2.chip), JSON.stringify(a2));
    const whole = await A.page.evaluate(() => [...document.getElementById('kb-answer').childNodes].map((n) => n.textContent).join(' | '));
    check('a refused answer shows no stray "null" or "undefined"', !/\b(null|undefined)\b/.test(whole), whole);
    await A.page.locator('#kb-try').screenshot({ path: path.join(SHOTS, '3-try-refused-desktop.png') });
    for (const [theme, viewport, name] of [['light', PHONE, '3-done-phone'], ['dark', DESKTOP, '3-done-desktop-dark'], ['dark', PHONE, '3-done-phone-dark']]) {
      const P = await open(SHOP, { theme, viewport });
      await waitFor(P.page, () => !document.getElementById('kb-done').hidden, null, 15000);
      if (viewport === PHONE) await noScroll(P.page, name);
      if (theme === 'dark' && viewport === DESKTOP) await axe(P.page, 'done, dark');
      if (name === '3-done-phone' || name === '3-done-phone-dark') await tryCategory(P, { name: `try-your-bot-${name === '3-done-phone' ? 'phone' : 'phone-dark'}`, phone: true });
      if (name === '3-done-phone') {
        await P.page.locator('#kb-q').fill('What is your return policy?');
        await P.page.locator('#kb-ask-go').click();
        await waitFor(P.page, () => /Answered|Not in your store/.test(document.querySelector('#kb-answer .kb-chip')?.textContent || ''), null, 30000);
        await noScroll(P.page, 'try your bot');
        await P.page.locator('#kb-try').screenshot({ path: path.join(SHOTS, '3-try-answer-phone.png') });
      }
      await shot(P.page, name);
      await P.page.locator('#kb-status').screenshot({ path: path.join(SHOTS, name.replace('3-done', '3-golive-private') + '.png') });
      await P.context.close();
    }
    check('no unexpected errors on the page', !A.errors.length, A.errors.join(' | '));
    check('no "Loading" line left once loaded', !(await visible(A.page, '#kb-msg')));
    await A.page.locator('#kb-status').screenshot({ path: path.join(SHOTS, '3-golive-private-desktop.png') });
  }

  console.log('3b. Still learning: a live panel, the items being learned, and a note on Try your bot');
  {
    // the real status, with most files turned back to "learning" (the import finished; the bot is still learning)
    const L = await open(SHOP, { wait: false });
    let n = 0;
    await L.page.route('**/api/shopify/status*', async (r) => {
      const res = await r.fetch(); const j = await res.json();
      const f = j.import.files; const tot = f.ready; n++;
      const ready = Math.min(tot, 4 + n * 2);
      j.import.files = { ...f, ready, reading: Math.min(3, tot - ready), waiting: Math.max(0, tot - ready - 3) };
      j.import.recent = (j.import.recent || []).map((x, i) => ({ ...x, stage: i < 2 ? 'reading' : i < 4 ? 'waiting' : 'ready' }));
      await r.fulfill({ response: res, json: j });
    });
    await L.page.reload({ waitUntil: 'domcontentloaded' });
    check('learning: the live panel shows', await waitFor(L.page, () => !document.getElementById('kb-learn').hidden, null, 30000));
    const a = await L.page.evaluate(() => ({ t: document.getElementById('kb-learn-t').textContent, n: document.getElementById('kb-learn-n').textContent, rows: [...document.querySelectorAll('#kb-learn-recent li')].map((l) => l.innerText.replace(/\s+/g, ' ')), note: !document.getElementById('kb-try-learning').hidden, chip: document.getElementById('kb-done-chip').textContent }));
    check('learning: what it is learning now, counted', /^Learning \d+ items? now$/.test(a.t) && /^\d+ \/ \d+$/.test(a.n), `${a.t} | ${a.n}`);
    check('learning: the items being learned come first', a.rows.length > 0 && /Learning/.test(a.rows[0]), a.rows.join(' | '));
    check('learning: Try your bot says answers fill in', a.note);
    const before = a.n;
    check('learning: the numbers move on their own', await waitFor(L.page, (b) => document.getElementById('kb-learn-n').textContent !== b, before, 15000), before);
    await hygiene(L.page, 'learning');
    await axe(L.page, 'learning');
    await shot(L.page, '3-learning-desktop');
    await L.page.unroute('**/api/shopify/status*');
    check('learning ends: the panel goes and the chip says Ready', await waitFor(L.page, () => document.getElementById('kb-learn').hidden && document.getElementById('kb-done-chip').textContent === 'Ready', null, 20000));
    check('no unexpected errors on the page (learning)', !L.errors.length, L.errors.join(' | '));
  }

  console.log('4a. Check your bot against the questions shoppers ask most');
  {
    const Q = await open(SHOP);
    const qsIntro = await waitFor(Q.page, () => !document.getElementById('kb-qs').hidden && !document.getElementById('kb-qs-intro').hidden && document.querySelectorAll('#kb-qs-cats input[data-q]').length === 100, null, 30000);
    check('the check is a step after the summary, before Go live', qsIntro && await Q.page.evaluate(() => { const ids = [...document.querySelectorAll('main > section:not([hidden])')].map((x) => x.id); return ids.indexOf('kb-done') < ids.indexOf('kb-qs') && ids.indexOf('kb-qs') < ids.indexOf('kb-status'); }));
    check('"Check your bot against the questions shoppers ask most", Start with 100 questions', /questions shoppers ask most/.test(await text(Q.page, '#kb-qs-t')) && (await text(Q.page, '#kb-qs-start')) === 'Start with 100 questions', await text(Q.page, '#kb-qs-start'));
    await hygiene(Q.page, 'check intro');
    await axe(Q.page, 'check intro, light');
    await Q.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, '7-check-intro-desktop.png') });
    await Q.page.locator('#kb-qs-pick > summary').click();
    await Q.page.locator('label[for="kb-qc-account"]').click();
    await Q.page.locator('#kb-qs-custom').fill('Do you engrave bikes?\nCan I rent a bike before I buy one?');
    check('untick a category, add two of your own: 95 chosen', (await text(Q.page, '#kb-qs-start')) === 'Start with 95 questions', await text(Q.page, '#kb-qs-start'));
    await axe(Q.page, 'check choose, light');
    await Q.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, '7-check-choose-desktop.png') });
    await Q.page.locator('#kb-qs-start').click();
    check('running: live progress, n of total, answered and not found so far', await waitFor(Q.page, () => !document.getElementById('kb-qs-running').hidden && /So far: \d+ answered, \d+ not found/.test(document.getElementById('kb-qs-run-sub').textContent), null, 20000), await text(Q.page, '#kb-qs-run-sub').catch(() => ''));
    await hygiene(Q.page, 'check running');
    await Q.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, '7-check-running-desktop.png') });
    const P = await open(SHOP, { viewport: PHONE, theme: 'dark' });
    if (await waitFor(P.page, () => !document.getElementById('kb-qs-running').hidden, null, 10000)) {
      check('a reload mid-check picks it up', true);
      await noScroll(P.page, 'check running');
      await P.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, '7-check-running-phone-dark.png') });
    }
    await P.context.close();
    check('the review shows when the check is done', await waitFor(Q.page, () => !document.getElementById('kb-qs-review').hidden, null, 240000));
    const sum = await text(Q.page, '#kb-qs-stopped');
    check('a summary: "N answered · N to review"', /^\d+ answered · \d+ to review/.test(sum), sum);
    // a compact list: one row per question, nothing open at first; the review fits in a few screens
    const lay = await Q.page.evaluate(() => ({ h: document.getElementById('kb-qs').getBoundingClientRect().height, rows: document.querySelectorAll('#kb-qs-list .kb-qrow').length,
      open: document.querySelectorAll('#kb-qs-list .kb-qrow[aria-expanded="true"]').length, ta: document.querySelectorAll('#kb-qs-list textarea').length,
      most: Math.max(...[...document.querySelectorAll('#kb-qs-list .kb-qrows')].map((u) => u.children.length)) }));
    check('the review is a compact list: rows, none open, no editors', lay.rows > 0 && lay.open === 0 && lay.ta === 0, JSON.stringify(lay));
    check('at most 10 rows per category', lay.most <= 10, JSON.stringify(lay));
    check('grouped by category with counts, collapsed but the first', (await Q.page.locator('#kb-qs-list .kb-qcat[aria-expanded="true"]').count()) === 1 && (await Q.page.locator('#kb-qs-list .kb-qcat[aria-expanded="false"]').count()) >= 3);
    check('the review section fits in a few screens at desktop', lay.h < 3 * 900, `${Math.round(lay.h)} px`);
    const cat2id = await Q.page.locator('#kb-qs-list .kb-qcat[aria-expanded="false"]').first().getAttribute('id');
    const cat2 = Q.page.locator(`#${cat2id}`);
    await cat2.focus(); await Q.page.keyboard.press('Enter');
    check('keyboard: a category opens with Enter', (await cat2.getAttribute('aria-expanded')) === 'true');
    const more = Q.page.locator('#kb-qs-list .kb-qmore').first();
    if (await more.count()) { const n0 = await Q.page.locator('#kb-qs-list .kb-qrow').count(); await more.click(); check('"Show N more" shows more rows', (await Q.page.locator('#kb-qs-list .kb-qrow').count()) > n0); }
    await shot(Q.page, '7-check-review-category-desktop');
    await cat2.click();
    const rowPrev = await Q.page.locator('#kb-qs-list .kb-qi.is-not_found .kb-qrow').first().innerText();
    check('a row: the question, a one-line preview, "N blanks" for a draft, the status', /Not found/.test(rowPrev) && /\d blanks?/.test(rowPrev), rowPrev.replace(/\s+/g, ' '));
    await hygiene(Q.page, 'check review');
    await axe(Q.page, 'check review, light');
    await shot(Q.page, '7-check-review-desktop');
    // keyboard: Enter on a row opens it (aria-expanded), and only one is open at a time
    const firstRow = Q.page.locator('#kb-qs-list .kb-qi.is-not_found .kb-qrow').first();
    await firstRow.focus();
    await Q.page.keyboard.press('Enter');
    check('keyboard: Enter opens the row', (await firstRow.getAttribute('aria-expanded')) === 'true');
    const secondRow = Q.page.locator('#kb-qs-list .kb-qi.is-not_found .kb-qrow').nth(1);
    await secondRow.click();
    check('opening another closes the first (one open at a time)', (await Q.page.locator('#kb-qs-list .kb-qrow[aria-expanded="true"]').count()) === 1 && (await secondRow.getAttribute('aria-expanded')) === 'true');
    await secondRow.click();
    // a not-found question: the draft's blanks hold Approve back until they are filled
    const first = Q.page.locator('#kb-qs-list .kb-qi.is-not_found').first();
    const qid = (await first.getAttribute('id')).replace('kb-qi-', '');
    await Q.page.locator(`#kb-qr-${qid}`).click();
    const ta = Q.page.locator(`#kb-qa-${qid}`);
    const draft = await ta.inputValue();
    const approveBtn = Q.page.locator(`#kb-qi-${qid} button`, { hasText: 'Approve and add to your bot' });
    const blanks = (draft.match(/\[[^\]\n]+\]/g) || []).length;
    check('a draft is marked as a draft, with its blanks highlighted', (await Q.page.locator(`#kb-qd-${qid} .kb-chip.is-draft`).count()) === 1 && (!blanks || (await Q.page.locator(`#kb-qi-${qid} .kb-ta-back mark`).count()) === blanks), draft);
    check('Approve waits for every blank to be filled', !blanks || await approveBtn.isDisabled());
    await axe(Q.page, 'check item open, light');
    await Q.page.locator(`#kb-qi-${qid}`).screenshot({ path: path.join(SHOTS, '7-check-item-blanks-desktop.png') });
    await shot(Q.page, '7-check-review-open-desktop');
    await ta.fill(draft.replace(/\[[^\]\n]+\]/g, '2').replace(/^\s*$/, 'We can help with that. Email us any time.'));
    check('filled: Approve is on', !(await approveBtn.isDisabled()));
    // the merchant's answers live in the review list itself: under "Added by you", and under Answered with a tag
    const tabN = (label) => Q.page.evaluate((l) => { const b = [...document.querySelectorAll('#kb-qs-tabs .kb-tab')].find((x) => x.firstChild.textContent === l); return b ? Number(b.querySelector('.kb-tab-n').textContent.replace(/,/g, '')) : -1; }, label);
    const pressed = () => Q.page.evaluate(() => [...document.querySelectorAll('#kb-qs-tabs .kb-tab')].find((b) => b.getAttribute('aria-pressed') === 'true')?.firstChild.textContent);
    const qText = await Q.page.locator(`#kb-qr-${qid} .kb-qi-q`).innerText();
    const ans0 = await tabN('Answered');
    // KnowDrive holds the answer's file in its queue for now: the app home shows it as learning until it is learned
    dev.kd.hold(/\/answers\//);
    await approveBtn.click();
    check('approved: Undo, and a pointer "1 answer added by you · 1 learning · Show them"', await waitFor(Q.page, () => !document.getElementById('kb-qs-undo').hidden && !document.getElementById('kb-qs-mine').hidden && document.getElementById('kb-qs-mine-t').textContent === '1 answer added by you · 1 learning', null, 15000), await text(Q.page, '#kb-qs-mine').catch(() => ''));
    check('the "Added by you" tab shows how many are learning', (await text(Q.page, '#kb-qs-tab-learn').catch(() => '')) === '1 learning');
    check('no separate full list of added answers', await Q.page.locator('#kb-added, .kb-added').count() === 0);
    check('the filters: Not found, Answered, Added by you, Skipped', JSON.stringify(await Q.page.evaluate(() => [...document.querySelectorAll('#kb-qs-tabs .kb-tab')].map((b) => b.firstChild.textContent))) === JSON.stringify(['Not found', 'Answered', 'Added by you', 'Skipped']));
    const n1 = [await tabN('Added by you'), await tabN('Answered')];
    check('counts: "Added by you" 1, and Answered counts it too', n1[0] === 1 && n1[1] === ans0 + 1, `${n1.join(' / ')} (Answered was ${ans0})`);
    check('after Approve the next question to review opens', await waitFor(Q.page, (id) => { const o = document.querySelector('#kb-qs-list .kb-qrow[aria-expanded="true"]'); return !!o && o.id !== `kb-qr-${id}` && !!o.closest('.kb-qi.is-not_found'); }, qid, 5000));
    await axe(Q.page, 'check approved, light');
    await shot(Q.page, '7-check-approved-desktop');
    await Q.page.locator('#kb-qs-undo-go').click();
    check('Undo takes it back out of the bot', await waitFor(Q.page, () => document.getElementById('kb-qs-mine').hidden && document.querySelector('#kb-qs-tabs .kb-tab:nth-child(3) .kb-tab-n')?.textContent === '0', null, 15000));
    // approve it again, then "Show them", and edit it from its opened row
    if ((await Q.page.locator(`#kb-qr-${qid}`).getAttribute('aria-expanded')) !== 'true') await Q.page.locator(`#kb-qr-${qid}`).click();
    await Q.page.locator(`#kb-qa-${qid}`).fill('We can help with that. Email us any time and we reply within 2 days.');
    await Q.page.locator(`#kb-qi-${qid} button`, { hasText: 'Approve and add to your bot' }).click();
    await waitFor(Q.page, () => !document.getElementById('kb-qs-mine').hidden, null, 15000);
    await Q.page.locator('#kb-qs-mine-go').click();
    const briefs = [];
    Q.page.on('request', (r) => { if (/\/questions\?brief=1$/.test(r.url())) briefs.push(Date.now()); });
    check('"Show them" switches to "Added by you" and focuses the list', await waitFor(Q.page, () => [...document.querySelectorAll('#kb-qs-tabs .kb-tab')].find((b) => b.getAttribute('aria-pressed') === 'true')?.firstChild.textContent === 'Added by you' && !!document.activeElement?.closest('#kb-qs-list'), null, 5000), await pressed());
    check('"Added by you" lists only the merchant\'s answers, each tagged "Added by you · Learning" with a live dot', await Q.page.evaluate((id) => { const rows = [...document.querySelectorAll('#kb-qs-list .kb-qi')]; const c = rows[0]?.querySelector(`#kb-qst-${id}`); return rows.length === 1 && rows[0].id === `kb-qi-${id}` && c?.textContent === 'Added by you · Learning' && c.classList.contains('is-live') && !!c.querySelector('.kb-pulse-dot'); }, qid));
    check('the pointer hides while its filter is on', await Q.page.locator('#kb-qs-mine').isHidden());
    const addedRow = Q.page.locator(`#kb-qr-${qid}`);
    // learning: the row open, what it means, then Ready without a reload
    await addedRow.click();
    const learnNote = await text(Q.page, `#kb-qin-${qid}`).catch(() => '');
    check('learning: "Your bot can use this answer once it\'s learned (usually in a moment)."', learnNote === 'Your bot can use this answer once it\'s learned (usually in a moment).', learnNote);
    check('learning: no "did not use this answer yet" guess', !/did not use this answer/.test(await text(Q.page, `#kb-qi-${qid}`)));
    await axe(Q.page, 'added answer learning, light');
    await hygiene(Q.page, 'added answer learning');
    await Q.page.locator(`#kb-qi-${qid}`).screenshot({ path: path.join(SHOTS, '7-check-added-learning-desktop.png') });
    await Q.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, '7-check-added-learning-list-desktop.png') });
    await sleep(7000);
    check('polling every ~3 s while an answer is learning', briefs.length >= 2, String(briefs.length));
    dev.kd.release();
    check('ready without a reload: "Added by you · Ready", the tab\'s learning count goes', await waitFor(Q.page, (id) => document.getElementById(`kb-qst-${id}`)?.textContent === 'Added by you · Ready' && !document.getElementById('kb-qs-tab-learn'), qid, 20000), await text(Q.page, `#kb-qst-${qid}`).catch(() => ''));
    check('ready: "Ready. Your bot uses this answer."', (await text(Q.page, `#kb-qin-${qid}`).catch(() => '')) === 'Ready. Your bot uses this answer.');
    check('ready: announced to screen readers', /^Ready: your bot can use your answer to /.test(await Q.page.evaluate(() => document.getElementById('kb-live').textContent)), await Q.page.evaluate(() => document.getElementById('kb-live').textContent));
    await axe(Q.page, 'added answer ready, light');
    await Q.page.locator(`#kb-qi-${qid}`).screenshot({ path: path.join(SHOTS, '7-check-added-ready-desktop.png') });
    const nBriefs = briefs.length;
    await sleep(7000);
    check('polling stops once every answer is ready', briefs.length === nBriefs, `${briefs.length - nBriefs} more`);
    await addedRow.click(); // closed again: the keyboard check below opens it
    await addedRow.focus();
    await Q.page.keyboard.press('Enter');
    const addedOpen = Q.page.locator(`#kb-qi-${qid}`);
    check('keyboard: an added row opens with Enter (aria-expanded), with Edit and Remove from your bot', (await addedRow.getAttribute('aria-expanded')) === 'true' && await addedOpen.locator('button', { hasText: /^Edit$/ }).count() === 1 && await addedOpen.locator('button', { hasText: 'Remove from your bot' }).count() === 1);
    await addedOpen.locator('button', { hasText: /^Edit$/ }).click();
    await addedOpen.locator('textarea').fill('We can help with that. Email us any time and we reply within 1 day.');
    await addedOpen.locator('button', { hasText: /^Save$/ }).click();
    check('edit an added answer: saved in place', await waitFor(Q.page, (id) => /within 1 day/.test(document.querySelector(`#kb-qi-${id} .kb-qa-text`)?.textContent || '') && !document.querySelector(`#kb-qi-${id} textarea`) && document.querySelector('#kb-qs-tabs .kb-tab:nth-child(3) .kb-tab-n')?.textContent === '1', qid, 15000));
    await axe(Q.page, 'check added open, light');
    await hygiene(Q.page, 'check added open');
    await addedOpen.screenshot({ path: path.join(SHOTS, '7-check-added-open-desktop.png') });
    // under Answered too, with the "Added by you" chip (a search finds it in its category)
    await Q.page.locator('#kb-qs-tabs button', { hasText: 'Answered' }).click();
    await Q.page.locator('#kb-qs-search').fill(qText);
    check('Answered lists the added answer too, tagged "Added by you"', await waitFor(Q.page, (id) => /^Added by you/.test(document.getElementById(`kb-qst-${id}`)?.textContent || ''), qid, 5000));
    await Q.page.locator('#kb-qs-search').fill('');
    // the Answered tab: the bot's answer with its sources, Looks right and Write a better answer
    await Q.page.locator('#kb-qs-tabs button', { hasText: 'Answered' }).click();
    const ansRow = Q.page.locator('#kb-qs-list .kb-qi.is-answered .kb-qrow').first();
    if (await ansRow.count()) {
      await ansRow.click();
      const said = await Q.page.locator('#kb-qs-list .kb-qi.is-open .kb-qa-bot').innerText();
      check('an answered question shows the bot\'s answer, never "my files" or "your files"', said.length > 10 && !/\b(my|your) files\b/i.test(said), said.slice(0, 200));
      await Q.page.locator('#kb-qs-list .kb-qi.is-open button', { hasText: 'Write a better answer' }).click();
      check('Write a better answer opens the editor', await Q.page.locator('#kb-qs-list .kb-qi.is-answered textarea').count() === 1);
      await axe(Q.page, 'check answered, light');
      await shot(Q.page, '7-check-answered-desktop');
      await Q.page.locator('#kb-qs-list .kb-qi.is-open button', { hasText: 'Cancel' }).click();
      await Q.page.locator('#kb-qs-list .kb-qi.is-open button', { hasText: 'Looks right' }).first().click();
      await waitFor(Q.page, () => [...document.querySelectorAll('#kb-qs-list .kb-chip')].some((c) => c.textContent === 'Looks right'), null, 10000);
    }
    // skip one (the next opens), see it under Skipped, and the bulk approve's confirmation (cancelled)
    await Q.page.locator('#kb-qs-tabs button', { hasText: 'Not found' }).click();
    const skipRow = Q.page.locator('#kb-qs-list .kb-qi.is-not_found .kb-qrow').first();
    const skipQ = await skipRow.locator('.kb-qi-q').innerText();
    await skipRow.click();
    await Q.page.locator('#kb-qs-list .kb-qi.is-open button', { hasText: /^Skip$/ }).first().click();
    check('after Skip the next question to review opens', await waitFor(Q.page, (q) => { const o = document.querySelector('#kb-qs-list .kb-qrow[aria-expanded="true"]'); return !!o && o.querySelector('.kb-qi-q').textContent !== q; }, skipQ, 5000));
    await Q.page.locator('#kb-qs-tabs button', { hasText: 'Skipped' }).click();
    check('a skipped question is under Skipped', await waitFor(Q.page, (q) => [...document.querySelectorAll('#kb-qs-list .kb-qi-q')].some((h) => h.textContent === q), skipQ, 10000), skipQ);
    await Q.page.locator('#kb-qs-tabs button', { hasText: 'Not found' }).click();
    if (await Q.page.locator('#kb-qs-approve-all').isVisible()) {
      await Q.page.locator('#kb-qs-approve-all').click();
      const ct = await text(Q.page, '#kb-qs-confirm-t');
      check('bulk approve asks first, with the count', /^Add \d+ answers? to your bot\?$/.test(ct), ct);
      await axe(Q.page, 'bulk confirm');
      await Q.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, '7-check-bulk-confirm-desktop.png') });
      await Q.page.locator('#kb-qs-confirm-no').click();
    }
    // remove the added answer from its opened row (and Undo is offered)
    await Q.page.locator('#kb-qs-tabs button', { hasText: 'Added by you' }).click();
    await Q.page.locator(`#kb-qr-${qid}`).click();
    await Q.page.locator(`#kb-qi-${qid} button`, { hasText: 'Remove from your bot' }).click();
    check('remove: gone from "Added by you", the count is 0, Undo offered', await waitFor(Q.page, (id) => !document.getElementById(`kb-qi-${id}`) && document.querySelector('#kb-qs-tabs .kb-tab:nth-child(3) .kb-tab-n')?.textContent === '0' && /^Removed from your bot/.test(document.getElementById('kb-qs-undo-t').textContent) && !document.getElementById('kb-qs-undo').hidden, qid, 15000));
    check('no unexpected errors on the page (check)', !Q.errors.length, Q.errors.join(' | '));
    // learning and ready on a phone (light and dark), the summary's counts, and an answer that couldn't be learned (Retry)
    {
      const tok = () => signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret });
      const qapi = async (p, body) => {
        const r = await fetch(`${dev.url}/api/shopify/${p}`, body ? { method: 'POST', headers: { authorization: `Bearer ${tok()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: { authorization: `Bearer ${tok()}` } });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(`${p}: ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
        return j;
      };
      const v = await qapi('questions');
      const [p1, p2, p3] = v.items.filter((it) => it.status === 'not_found');
      await qapi('questions/item', { id: p3.id, action: 'approve', text: 'Yes. Our shop is open every weekday from 9 to 5.' });
      await (async () => { for (let i = 0; i < 80; i++) { if ((await qapi('questions?brief=1')).summary.added.learning === 0) return; await sleep(250); } })();
      dev.kd.hold(/\/answers\//);
      await qapi('questions/item', { id: p1.id, action: 'approve', text: 'Yes. Every bike comes with a free first service within 3 months.' });
      dev.kd.failNext.process = { n: 1, match: /\/answers\// }; // the next answer's file ends in an error while it is read
      await qapi('questions/item', { id: p2.id, action: 'approve', text: 'Yes. You can pick up your order from our workshop.' });
      for (const [theme, name] of [['light', '7-check-added-learning-phone'], ['dark', '7-check-added-learning-phone-dark']]) {
        const R = await open(SHOP, { theme, viewport: PHONE });
        await waitFor(R.page, () => !document.getElementById('kb-qs-review').hidden, null, 15000);
        const ptr = (await R.page.locator('#kb-qs-mine').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
        if (theme === 'light') check('the summary: "3 answers added by you · 1 ready, 2 learning · Show them"', ptr === '3 answers added by you · 1 ready, 2 learning · Show them', ptr);
        await R.page.locator('#kb-qs-tabs button', { hasText: 'Added by you' }).click();
        await R.page.locator(`#kb-qr-${p1.id}`).click();
        check(`learning on a phone (${name})`, (await text(R.page, `#kb-qst-${p1.id}`).catch(() => '')) === 'Added by you · Learning');
        await noScroll(R.page, name);
        if (theme === 'dark') await axe(R.page, `added learning, ${name}`);
        await R.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, `${name}.png`) });
        await R.context.close();
      }
      dev.kd.release();
      const R = await open(SHOP, { viewport: PHONE });
      await waitFor(R.page, () => !document.getElementById('kb-qs-review').hidden, null, 15000);
      await R.page.locator('#kb-qs-tabs button', { hasText: 'Added by you' }).click();
      check('failed: "Couldn\'t be learned", without a reload', await waitFor(R.page, (id) => document.getElementById(`kb-qst-${id}`)?.textContent === 'Couldn\'t be learned', p2.id, 20000), await text(R.page, `#kb-qst-${p2.id}`).catch(() => ''));
      check('ready meanwhile (the other one)', await waitFor(R.page, (id) => document.getElementById(`kb-qst-${id}`)?.textContent === 'Added by you · Ready', p1.id, 20000));
      await R.page.locator(`#kb-qr-${p2.id}`).click();
      const why = await text(R.page, `#kb-qin-${p2.id}`).catch(() => '');
      check('failed: the reason, and Retry', /^Couldn't be learned\. Something went wrong while learning it\. Retry to learn it again\.$/.test(why) && await R.page.locator(`#kb-qretry-${p2.id}`).isVisible(), why);
      await noScroll(R.page, 'added failed, phone');
      await axe(R.page, 'added failed, phone');
      await R.page.evaluate((id) => document.getElementById(`kb-qi-${id}`).scrollIntoView({ block: 'start' }), p2.id); // above the sticky Undo bar
      await R.page.locator(`#kb-qi-${p2.id}`).screenshot({ path: path.join(SHOTS, '7-check-added-failed-phone.png') });
      await R.page.locator(`#kb-qretry-${p2.id}`).click();
      check('Retry: learning again, then ready', await waitFor(R.page, (id) => document.getElementById(`kb-qst-${id}`)?.textContent === 'Added by you · Learning', p2.id, 10000)
        && await waitFor(R.page, (id) => document.getElementById(`kb-qst-${id}`)?.textContent === 'Added by you · Ready', p2.id, 20000));
      const ptr = (await qapi('questions?brief=1')).summary.added;
      check('the summary counts: 3 ready', ptr.total === 3 && ptr.ready === 3 && ptr.learning === 0 && ptr.failed === 0, JSON.stringify(ptr));
      await R.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, '7-check-added-ready-phone.png') });
      check('no unexpected errors on the page (learning)', !R.errors.length, R.errors.join(' | '));
      await R.context.close();
      for (const it of [p1, p2, p3]) await qapi('questions/item', { id: it.id, action: 'remove' });
    }
    for (const [theme, viewport, name] of [['light', PHONE, '7-check-review-phone'], ['dark', DESKTOP, '7-check-review-desktop-dark'], ['dark', PHONE, '7-check-review-phone-dark']]) {
      const R = await open(SHOP, { theme, viewport });
      await waitFor(R.page, () => !document.getElementById('kb-qs-review').hidden && document.querySelectorAll('#kb-qs-list .kb-qrow').length > 0, null, 15000);
      if (viewport === PHONE) await noScroll(R.page, name);
      if (theme === 'dark') await axe(R.page, `check review, ${name}`);
      await R.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, `${name}.png`) });
      await R.page.locator('#kb-qs-list .kb-qrow').first().click();
      await waitFor(R.page, () => !!document.querySelector('#kb-qs-list .kb-qd'), null, 5000);
      if (viewport === PHONE) await noScroll(R.page, `${name} open`);
      if (theme === 'dark') await axe(R.page, `check item open, ${name}`);
      await R.page.locator('#kb-qs-list .kb-qi.is-open').screenshot({ path: path.join(SHOTS, `${name.replace('review', 'item-open')}.png`) });
      await R.context.close();
    }
    // 30 answers added by the merchant: they stay in the compact list (Answered and Added by you), never one long list
    {
      const tok = () => signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret });
      // (changes are limited to 60 a minute per shop: wait and try again)
      const api = async (p, body, tries = 15) => {
        const r = await fetch(`${dev.url}/api/shopify/${p}`, body ? { method: 'POST', headers: { authorization: `Bearer ${tok()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: { authorization: `Bearer ${tok()}` } });
        const j = await r.json().catch(() => ({}));
        if (r.status === 429 && tries > 0) { await new Promise((ok) => setTimeout(ok, 5000)); return api(p, body, tries - 1); }
        if (!r.ok) throw new Error(`${p}: ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
        return j;
      };
      const v = await api('questions');
      const order = new Map((v.categories || []).map((c, i) => [c.id, i]));
      const pick = v.items.filter((it) => it.status === 'not_found' || it.status === 'answered').sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99)).slice(0, 30);
      for (const [i, it] of pick.entries()) await api('questions/item', { id: it.id, action: 'approve', text: `Yes. Email us at help@lumen-bikes.example and we answer within a day. (${i + 1})` });
      check('30 answers added for the long-list check', pick.length === 30, String(pick.length));
      for (const [theme, viewport, name] of [['light', DESKTOP, '8-added-answered-desktop'], ['light', PHONE, '8-added-answered-phone'], ['dark', DESKTOP, '8-added-answered-desktop-dark'], ['dark', PHONE, '8-added-answered-phone-dark']]) {
        const R = await open(SHOP, { theme, viewport });
        await waitFor(R.page, () => !document.getElementById('kb-qs-review').hidden && document.querySelectorAll('#kb-qs-list .kb-qrow').length > 0, null, 15000);
        const ptr = await R.page.locator('#kb-qs-mine').innerText().catch(() => '');
        if (theme === 'light' && viewport === DESKTOP) check('the pointer: "30 answers added by you · N ready, M learning · Show them"', /^30 answers added by you · \d+ (?:ready|learning)(?:, \d+ learning)? · Show them$/.test(ptr.trim().replace(/\s+/g, ' ')), ptr);
        await R.page.locator('#kb-qs-tabs button', { hasText: 'Answered' }).click();
        const h = await R.page.evaluate(() => ({ h: document.getElementById('kb-qs').getBoundingClientRect().height, mine: document.querySelectorAll('#kb-qs-list .kb-qi.is-approved').length, bot: document.querySelectorAll('#kb-qs-list .kb-qi.is-answered').length, most: Math.max(...[...document.querySelectorAll('#kb-qs-list .kb-qrows')].map((u) => u.children.length)) }));
        if (viewport === DESKTOP && theme === 'light') {
          check('with 30 added: Answered shows the bot\'s answers and the merchant\'s together', h.mine > 0 && h.bot >= 0 && h.most <= 10, JSON.stringify(h));
          check('with 30 added: the check still fits in a few screens at desktop (Answered)', h.h < 3 * 900, `${Math.round(h.h)} px`);
          await R.page.locator('#kb-qs-tabs button', { hasText: 'Added by you' }).click();
          const h2 = await R.page.evaluate(() => ({ h: document.getElementById('kb-qs').getBoundingClientRect().height, rows: document.querySelectorAll('#kb-qs-list .kb-qi').length, other: document.querySelectorAll('#kb-qs-list .kb-qi:not(.is-approved)').length }));
          check('with 30 added: "Added by you" is grouped and collapsed, and fits too', h2.h < 3 * 900 && h2.rows > 0 && h2.rows <= 10 && h2.other === 0, JSON.stringify({ ...h2, h: Math.round(h2.h) }));
          check(`"Added by you" counts 30, Answered counts them too`, (await R.page.evaluate(() => document.querySelector('#kb-qs-tabs .kb-tab:nth-child(3) .kb-tab-n').textContent)) === '30');
          await R.page.locator('#kb-qs-tabs button', { hasText: 'Answered' }).click();
        }
        if (viewport === PHONE) await noScroll(R.page, name);
        if (theme === 'dark') await axe(R.page, `added, ${name}`);
        await R.page.locator('#kb-qs').screenshot({ path: path.join(SHOTS, `${name}.png`) });
        await R.page.locator('#kb-qs-list .kb-qi.is-approved .kb-qrow').first().click();
        await waitFor(R.page, () => !!document.querySelector('#kb-qs-list .kb-qi.is-approved.is-open .kb-qd'), null, 5000);
        if (viewport === PHONE) await noScroll(R.page, `${name} open`);
        if (theme === 'dark') await axe(R.page, `added open, ${name}`);
        await R.page.locator('#kb-qs-list .kb-qi.is-open').screenshot({ path: path.join(SHOTS, `${name.replace('answered', 'open')}.png`) });
        check(`no unexpected errors on the page (${name})`, !R.errors.length, R.errors.join(' | '));
        await R.context.close();
      }
      for (const it of pick) await api('questions/item', { id: it.id, action: 'remove' });
    }
    await Q.context.close();
  }

  console.log('4b. The store\'s chat bubble while the store is private, then the store opens');
  {
    const botId = (await (await fetch(`${dev.url}/api/shopify/status`, { headers: { authorization: `Bearer ${signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret })}` } })).json()).bot.id;
    // the store's home page with the theme app embed's one line (a local page: the browser's private-network rules)
    // ?voice=on: the embed's "Voice" box ticked (data-voice="on"); ?search=on: "Homepage search" on, the chat bubble off
    const home = http.createServer((req, res) => {
      const q = new URL(req.url, 'http://x').searchParams, voice = q.get('voice') === 'on' ? 'on' : 'off', search = q.get('search') === 'on';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Trail Pro – Lumen Bikes</title><meta property="og:site_name" content="Lumen Bikes"></head><body style="font-family:system-ui;margin:0;padding:24px"><h1>Lumen Bikes</h1><p>Bikes for trails and towns.</p>
        <script type="module" src="${dev.url}/lib/embed.js" data-bot="${botId}" data-api="${dev.url}" data-chat="${search ? 'off' : 'on'}" data-voice="${voice}" data-homepage="${search ? 'on' : 'off'}" data-via="shopify-app"></script></body></html>`);
    });
    await new Promise((r) => home.listen(0, '127.0.0.1', r));
    const homeUrl = `http://127.0.0.1:${home.address().port}/`;
    const storePage = async (theme, viewport, question = 'How much is the Trail Pro?', { voice = false } = {}) => {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme, permissions: ['microphone'] });
      contexts.push(context);
      const page = await context.newPage();
      await page.route('https://cdn.shopify.com/s/files/**', photo);
      await page.goto(voice ? `${homeUrl}?voice=on` : homeUrl, { waitUntil: 'load' });
      await page.waitForSelector('.kb-launcher', { timeout: 15000 });
      await page.click('.kb-launcher');
      await page.fill('.kb-input', question);
      await page.press('.kb-input', 'Enter');
      await page.waitForSelector('.kb-msg.kb-bot.kb-private, .kb-msg.kb-bot.kb-error, .kb-msg.kb-bot:not(.kb-pending):not(.kb-greet) .kb-actions', { timeout: 30000 }).catch(() => null);
      await page.waitForTimeout(700); // the panel's opening transition
      return { context, page };
    };
    for (const [theme, viewport, name] of [['light', DESKTOP, '5-widget-private-desktop'], ['dark', PHONE, '5-widget-private-phone-dark']]) {
      const W = await storePage(theme, viewport);
      const said = await W.page.evaluate(() => [...document.querySelectorAll('.kb-msg.kb-bot:not(.kb-greet)')].pop()?.innerText || '');
      check(`the chat bubble says only "Chat opens when the store opens." (${name})`, said.trim() === 'Chat opens when the store opens.', said);
      check(`a neutral line, not an error (${name})`, await W.page.locator('.kb-msg.kb-private').count() === 1 && await W.page.locator('.kb-msg.kb-error').count() === 0);
      check(`nothing about the store's products leaks (${name})`, !/Trail Pro.*(\$|USD|1,?299)|carbon/i.test(said));
      if (viewport === PHONE) await noScroll(W.page, name);
      await W.page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
      await W.context.close();
    }
    // the theme embed's "Voice" box controls the bubble's mic; while the store is private voice mode says the same line
    {
      const V = await storePage('light', DESKTOP, 'Hello', { voice: true });
      check('the embed\'s Voice box ticked (data-voice="on"): the chat bubble has a mic', await V.page.locator('.kb-panel .kb-mic').count() === 1);
      await V.page.click('.kb-mic');
      await waitFor(V.page, () => /Chat opens when the store opens|Couldn't|trial key/i.test(document.querySelector('.kb-voice')?.innerText || ''), null, 15000);
      const vt = await V.page.evaluate(() => document.querySelector('.kb-voice')?.innerText || '');
      check('voice while the store is private: only "Chat opens when the store opens."', /Chat opens when the store opens\./.test(vt) && !/trial key|kb_trial|Trail Pro|Lumen/i.test(vt), vt.replace(/\s+/g, ' ').slice(0, 200));
      await V.page.screenshot({ path: path.join(SHOTS, '5-widget-voice-private-desktop.png') });
      await V.context.close();
      const N = await storePage('light', DESKTOP, 'Hello');
      check('the Voice box not ticked (data-voice="off"): no mic in the chat bubble', await N.page.locator('.kb-panel .kb-mic').count() === 0);
      await N.context.close();
    }
    // the merchant removes the password: within the next check the bot is live, with no action in the app
    F.shop(SHOP).password = false;
    const O = await open(SHOP);
    await waitFor(O.page, () => !document.getElementById('kb-done').hidden, null, 15000);
    const row = await O.page.locator('#kb-store-state').innerText();
    check('"Live" once the store opens (no action in the app)', /Your store is open/.test(row) && /Live$/.test(row.trim()), row);
    await hygiene(O.page, 'live');
    await axe(O.page, 'live, light');
    await O.page.locator('#kb-status').screenshot({ path: path.join(SHOTS, '3-golive-live-desktop.png') });
    for (const [theme, viewport, name] of [['dark', DESKTOP, '3-golive-live-desktop-dark'], ['light', PHONE, '3-golive-live-phone'], ['dark', PHONE, '3-golive-live-phone-dark']]) {
      const P = await open(SHOP, { theme, viewport });
      await waitFor(P.page, () => !document.getElementById('kb-done').hidden, null, 15000);
      if (viewport === PHONE) await noScroll(P.page, name);
      if (theme === 'dark' && viewport === DESKTOP) await axe(P.page, 'live, dark');
      await P.page.locator('#kb-status').screenshot({ path: path.join(SHOTS, `${name}.png`) });
      await P.context.close();
    }
    const W = await storePage('light', DESKTOP);
    const said = await W.page.evaluate(() => [...document.querySelectorAll('.kb-msg.kb-bot:not(.kb-greet)')].pop()?.innerText || '');
    check('the chat bubble answers once the store is open', !/Chat opens when the store opens/.test(said) && said.length > 10, said.slice(0, 160));
    await W.page.waitForFunction(() => [...document.querySelectorAll('.kb-prod-media img')].some((i) => i.complete && i.naturalWidth > 0), null, { timeout: 10000 }).catch(() => {});
    const card = await W.page.evaluate(() => { const c = [...document.querySelectorAll('.kb-msg.kb-bot a.kb-prod')].pop(); return c ? { href: c.href, img: !!c.querySelector('img')?.naturalWidth } : null; });
    check('the store\'s chat bubble: the product card with its photo', !!card?.img && /\/products\/trail-pro(?:\?|$)/.test(card.href), JSON.stringify(card));
    check('the store\'s chat bubble: no Markdown shown', !/\]\(http/.test(said) && !/\*\*/.test(said), said.slice(0, 160));
    check('the store\'s chat bubble: the card comes first, above the answer\'s text', await cardsAbove(W.page, '.kb-msg.kb-bot:last-of-type .kb-products', '.kb-msg.kb-bot:last-of-type .kb-bubble'));
    // what a shopper reads in the bubble: plain words, the store's name (og:site_name, not the page title), no em
    // dashes, no store or engine internals, no timings, no file names; a refusal is its own words with no badge
    await W.page.fill('.kb-input', 'Do you rent bikes?');
    await W.page.press('.kb-input', 'Enter');
    await waitFor(W.page, () => document.querySelectorAll('.kb-msg.kb-bot:not(.kb-pending):not(.kb-greet)').length >= 2, null, 30000);
    const sv = await W.page.evaluate(() => ({ panel: document.querySelector('.kb-panel')?.innerText || '', sub: document.querySelector('.kb-sub')?.textContent || '',
      greet: document.querySelector('.kb-greet')?.innerText || '', refused: document.querySelector('.kb-msg.kb-refused')?.innerText || '', badge: document.querySelectorAll('.kb-msg.kb-refused .kb-badge').length,
      foot: document.querySelector('.kb-foot')?.innerText ?? null, meta: [...document.querySelectorAll('.kb-meta')].map((m) => m.textContent), files: document.querySelectorAll('.kb-src-file').length }));
    check('shopper view: "Answers from Lumen Bikes" (the store\'s name, grammatical)', sv.sub === 'Answers from Lumen Bikes', sv.sub);
    check('shopper view: the greeting, plain', sv.greet.trim() === 'Hi! Ask me anything about Lumen Bikes. Every answer shows where it came from.', sv.greet);
    check('shopper view: no em dash, no knowDrive, no engine, no timing, no file names', !/—|knowDrive|engine:|\b\d+\.\ds\b|\.md\b/i.test(sv.panel) && sv.foot === null && sv.files === 0 && sv.meta.every((m) => /^\d+ sources?$/.test(m)), JSON.stringify({ foot: sv.foot, meta: sv.meta, files: sv.files, hit: (sv.panel.match(/—|knowDrive|engine:|\b\d+\.\ds\b|\.md\b/i) || [])[0] }));
    check('shopper view: a refusal says "Looks like we don\'t have that in our files." with no badge', sv.refused.trim() === "Looks like we don't have that in our files." && sv.badge === 0, sv.refused);
    await W.page.screenshot({ path: path.join(SHOTS, '5-widget-live-desktop.png') });
    await W.context.close();
    // voice mode from the bubble's mic: a Shopify app bot needs no key on the page; a spoken (typed) question gets its card
    for (const [viewport, name] of [[DESKTOP, 'desktop'], [PHONE, 'phone']]) {
      const V = await storePage('light', viewport, 'Hello', { voice: true });
      await V.page.click('.kb-mic');
      const ok = await waitFor(V.page, () => !!document.querySelector('.kb-voice .kbvm[data-engine]') || /trial key|couldn't/i.test(document.querySelector('.kb-voice')?.innerText || ''), null, 15000);
      const vt = await V.page.evaluate(() => document.querySelector('.kb-voice')?.innerText || '');
      check(`voice from the chat bubble starts with no key on the page (${name})`, ok && !/trial key|kb_trial|Couldn't reach|Chat opens/i.test(vt), vt.replace(/\s+/g, ' ').slice(0, 200));
      await V.page.locator('.kb-voice .kbvm input').fill('How much is the Trail Pro?');
      await V.page.locator('.kb-voice .kbvm input').press('Enter');
      check(`voice from the chat bubble answers, with the product's card (${name})`, await waitFor(V.page, () => !!document.querySelector('.kb-voice .kbvm-prods a.kb-prod'), null, 30000));
      if (viewport === PHONE) await noScroll(V.page, `voice ${name}`);
      await V.page.screenshot({ path: path.join(SHOTS, `5-widget-voice-${name}.png`) });
      await V.context.close();
    }
    // Homepage search (the embed's "Homepage search" box), published in the Studio: links in an answer are links that
    // open in a new tab, never Markdown; a product answer shows its card first
    {
      const { studioUrl } = await (await fetch(`${dev.url}/api/shopify/studio`, { method: 'POST', headers: { authorization: `Bearer ${signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret })}`, 'content-type': 'application/json' }, body: '{}' })).json();
      const su = new URL(studioUrl);
      const tr = await (await fetch(`${dev.url}/api/studio/trials/${su.searchParams.get('t')}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ k: su.searchParams.get('k') }) })).json();
      const pub = await fetch(`${dev.url}/api/studio/trials/${tr.trialId}/site`, { method: 'POST', headers: { authorization: `Bearer ${tr.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ published: true }) });
      check('Homepage search published', pub.ok, pub.status);
      for (const [viewport, name] of [[DESKTOP, 'desktop'], [PHONE, 'phone']]) {
        const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
        contexts.push(context);
        const page = await context.newPage();
        await page.route('https://cdn.shopify.com/s/files/**', photo);
        await page.goto(`${homeUrl}?search=on`, { waitUntil: 'load' });
        const box = page.locator('knowbot-overlay #kb-q');
        await box.waitFor({ state: 'visible', timeout: 20000 });
        const askOverlay = async (q) => {
          await box.fill(q); await box.press('Enter');
          await page.locator('knowbot-overlay .again').waitFor({ state: 'visible', timeout: 30000 }).catch(() => null);
          return page.evaluate(() => { const r = document.querySelector('knowbot-overlay').shadowRoot; const ab = r.querySelector('.answer .ab');
            return { text: ab?.innerText || '', links: [...(ab?.querySelectorAll('a.lk') || [])].map((a) => ({ href: a.getAttribute('href'), target: a.target, rel: a.rel, text: a.textContent })),
              first: ab?.firstElementChild?.className || '', head: r.querySelector('.quiet')?.textContent || '' }; });
        };
        const a = await askOverlay('Do you ship to Canada?');
        check(`Homepage search: no Markdown in the answer (${name})`, a.text.length > 10 && !/\]\(http|\*\*/.test(a.text), a.text.slice(0, 200));
        check(`Homepage search: the answer's page link is a link, new tab (${name})`, a.links.some((l) => /^https:\/\/lumen-bikes\.example\/pages\/faq/.test(l.href) && l.target === '_blank' && /noopener/.test(l.rel)), JSON.stringify(a.links));
        check(`Homepage search: "Lumen Bikes' own pages" (no "Bikes's") (${name})`, /Lumen Bikes' own pages/.test(a.head), a.head);
        if (name === 'desktop') {
          await page.screenshot({ path: path.join(SHOTS, '7-search-answer-desktop.png') });
          await page.locator('knowbot-overlay .again').click();
          const p = await askOverlay('How much is the Trail Pro?');
          check('Homepage search: a product answer shows its card first', p.first === 'prods', p.first);
        } else {
          await noScroll(page, 'homepage search phone');
          await page.screenshot({ path: path.join(SHOTS, '7-search-answer-phone.png') });
        }
        await context.close();
      }
    }
    // "Do you carry city bikes?" on the storefront: the city bikes the store sells (never the draft or unpublished ones)
    for (const [theme, viewport, name] of [['light', DESKTOP, 'widget-desktop'], ['light', PHONE, 'widget-phone'], ['dark', PHONE, 'widget-phone-dark']]) {
      const S = await storePage(theme, viewport, 'Do you carry city bikes?');
      await S.page.waitForFunction(() => [...document.querySelectorAll('.kb-msg.kb-bot:last-of-type .kb-prod-media img')].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
      const w = await S.page.evaluate(() => {
        const m = [...document.querySelectorAll('.kb-msg.kb-bot:not(.kb-greet)')].pop();
        const cards = [...(m?.querySelectorAll('.kb-products > li > a.kb-prod') || [])].map((a) => ({ href: a.href, title: a.querySelector('.kb-prod-t')?.textContent || '', label: a.getAttribute('aria-label') || '', tab: a.tabIndex, price: a.querySelector('.kb-prod-p b')?.textContent || '' }));
        return { cards, text: m?.querySelector('.kb-bubble')?.innerText || '', first: m?.firstElementChild?.className || '' };
      });
      check(`storefront: a card per city bike the store sells, each a link to its page (${name})`, w.cards.length === 2 && /\/products\/commuter-lite(?:\?|$)/.test(w.cards[0].href) && /\/products\/e-city(?:\?|$)/.test(w.cards[1].href), JSON.stringify(w.cards));
      check(`storefront: each card named by its title, keyboard reachable, priced in the store's currency (${name})`, w.cards.every((c) => c.title && c.label.startsWith(c.title) && c.tab === 0 && /\$/.test(c.price)), JSON.stringify(w.cards));
      check(`storefront: the cards come first, then the text (${name})`, w.first === 'kb-products' && await cardsAbove(S.page, '.kb-msg.kb-bot:last-of-type .kb-products', '.kb-msg.kb-bot:last-of-type .kb-bubble'), w.first);
      check(`storefront: "Yes, we carry city bikes:" and one line per bike (${name})`, /^Yes, we carry city bikes:/.test(w.text) && /Commuter Lite/.test(w.text) && /E-City/.test(w.text), w.text.slice(0, 300));
      check(`storefront: no draft or unpublished bike, no Markdown (${name})`, !/Night Rider|Prototype Cargo|\]\(http|\*\*|\b(?:my|your) files\b/i.test(w.text) && !w.cards.some((c) => /Night Rider|Prototype Cargo/.test(c.title)), w.text.slice(0, 300));
      if (viewport === PHONE) await noScroll(S.page, `storefront ${name}`);
      await S.page.locator('.kb-msg.kb-bot:last-of-type a.kb-prod').first().focus();
      await S.page.keyboard.press('Shift+Tab'); await S.page.keyboard.press('Tab'); // focus by keyboard (:focus-visible)
      check(`storefront: a focused card shows its focus ring (${name})`, await S.page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return document.activeElement.classList.contains('kb-prod') && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0; }));
      await S.page.evaluate(() => document.activeElement.blur());
      await S.page.screenshot({ path: path.join(SHOTS, `6-${name}.png`) });
      await keep(`6-${name}.png`, `storefront-${name}.png`);
      await S.context.close();
    }
    console.log('4c. Chat appearance: edit, preview, save, then the store\'s chat bubble');
    {
      // the store's bubble before: the default title and colours
      const B0 = await storePage('light', DESKTOP, 'How much is the Trail Pro?');
      const before = await B0.page.evaluate(() => ({ title: document.querySelector('.kb-title')?.textContent, look: document.querySelector('.kb-root')?.classList.contains('kb-look') }));
      check('before: the bubble has its default title and colours', before.title === 'KnowBot' && !before.look, JSON.stringify(before));
      await B0.page.screenshot({ path: path.join(SHOTS, 'look-storefront-before-desktop.png') });
      await keepLook('look-storefront-before-desktop.png');
      await B0.context.close();

      const L = await open(SHOP);
      const ready = await waitFor(L.page, () => !document.getElementById('kb-look').hidden && !!document.getElementById('kb-look-title').placeholder, null, 20000);
      check('Chat appearance: a card after the summary, before Go live', ready && await L.page.evaluate(() => { const ids = [...document.querySelectorAll('main > section:not([hidden])')].map((x) => x.id); return ids.indexOf('kb-done') < ids.indexOf('kb-look') && ids.indexOf('kb-look') < ids.indexOf('kb-status'); }));
      const d0 = await L.page.evaluate(() => ({ t: document.getElementById('kb-look-title').placeholder, s: document.getElementById('kb-look-sub').placeholder, pt: document.getElementById('kb-lk-title').textContent, ps: document.getElementById('kb-lk-sub').textContent, brand: !document.getElementById('kb-look-brand').hidden }));
      check('the defaults: "KnowBot", "Answers from Lumen Bikes", in the fields and the preview', d0.t === 'KnowBot' && d0.s === 'Answers from Lumen Bikes' && d0.pt === 'KnowBot' && d0.ps === 'Answers from Lumen Bikes', JSON.stringify(d0));
      check('"Use my store\'s brand" shows (the store granted read_brand)', d0.brand);
      const prev = () => L.page.evaluate(() => { const cs = (sel) => getComputedStyle(document.querySelector(sel)); return { title: document.getElementById('kb-lk-title').textContent, sub: document.getElementById('kb-lk-sub').textContent,
        greet: document.getElementById('kb-lk-greet').textContent, launch: cs('#kb-lk-launch').backgroundColor, launchFg: cs('#kb-lk-launch').color, send: cs('.lk-send').backgroundColor, head: cs('.lk-head').backgroundColor,
        av: !!document.querySelector('#kb-lk-av img'), launchLogo: !!document.querySelector('#kb-lk-launch img'), warn: [...document.querySelectorAll('#kb-look-warn .is-weak')].map((p) => p.textContent) }; });
      await L.page.locator('#kb-look-title').pressSequentially('Trail Guide', { delay: 10 });
      check('typing the title: the preview follows', (await prev()).title === 'Trail Guide');
      await L.page.fill('#kb-look-sub', 'Bikes, sizes and shipping');
      await L.page.fill('#kb-look-greet', 'Hi! Ask me about our bikes, sizes and shipping.');
      await L.page.fill('#kb-look-accent', '#facc15');
      let p = await prev();
      check('a weak accent: dark text on it, and a warning', p.launch === 'rgb(250, 204, 21)' && p.launchFg === 'rgb(17, 24, 39)' && p.warn.some((w) => /hard to see on a white page/.test(w)), JSON.stringify(p));
      await L.page.fill('#kb-look-accent', '#0f766e');
      p = await prev();
      check('the accent: launcher, Send and the preview follow; the warning goes', p.launch === 'rgb(15, 118, 110)' && p.send === 'rgb(15, 118, 110)' && p.launchFg === 'rgb(255, 255, 255)' && !p.warn.length && p.sub === 'Bikes, sizes and shipping' && /our bikes/.test(p.greet), JSON.stringify(p));
      await L.page.click('#kb-look-brand');
      await waitFor(L.page, () => /Filled from your store's brand/.test(document.getElementById('kb-look-status').textContent), null, 15000);
      p = await prev();
      check('"Use my store\'s brand": the header colour and the logo from Shopify\'s brand settings', (await L.page.inputValue('#kb-look-header')) === '#134e4a' && p.head === 'rgb(19, 78, 74)' && p.av, JSON.stringify(p));
      // a logo of their own, dropped in with the file picker (a PNG; it is fitted and saved as an image of 150 KB or less)
      await L.page.setInputFiles('#kb-look-file', { name: 'lumen-logo.png', mimeType: 'image/png', buffer: pngBytes(320, 320, [255, 255, 255], [15, 118, 110]) });
      await waitFor(L.page, () => /Logo ready/.test(document.getElementById('kb-look-status').textContent), null, 10000);
      await L.page.check('#kb-look-launcher');
      p = await prev();
      check('the logo: in the header and, when asked, on the chat button', p.av && p.launchLogo, JSON.stringify(p));
      await hygiene(L.page, 'chat appearance');
      await axe(L.page, 'chat appearance, light');
      await L.page.locator('#kb-look').screenshot({ path: path.join(SHOTS, 'look-card-desktop.png') });
      await keepLook('look-card-desktop.png');
      await L.page.click('#kb-look-save');
      check('Save: "Saved."', await waitFor(L.page, () => /^Saved\./.test(document.getElementById('kb-look-status').textContent), null, 15000), await text(L.page, '#kb-look-status'));
      check('no unexpected errors on the page (chat appearance)', !L.errors.length, L.errors.join(' | '));
      for (const [theme, viewport, name] of [['light', PHONE, 'look-card-phone'], ['dark', DESKTOP, 'look-card-desktop-dark'], ['dark', PHONE, 'look-card-phone-dark']]) {
        const P = await open(SHOP, { theme, viewport });
        const ok = await waitFor(P.page, () => !document.getElementById('kb-look').hidden && document.getElementById('kb-look-title').value === 'Trail Guide' && !!document.querySelector('#kb-lk-av img'), null, 20000);
        check(`the saved look comes back (${name})`, ok);
        if (viewport === PHONE) await noScroll(P.page, name);
        if (theme === 'dark' && viewport === DESKTOP) await axe(P.page, 'chat appearance, dark');
        await P.page.locator('#kb-look').screenshot({ path: path.join(SHOTS, `${name}.png`) });
        await keepLook(`${name}.png`);
        await P.context.close();
      }
      // the store's chat bubble, with no theme change: the new title, words, colours and logo
      for (const [theme, viewport, name] of [['light', DESKTOP, 'look-storefront-after-desktop'], ['dark', PHONE, 'look-storefront-after-phone']]) {
        const W2 = await storePage(theme, viewport, 'How much is the Trail Pro?');
        await W2.page.waitForFunction(() => [...document.querySelectorAll('.kb-avatar img')].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
        const a = await W2.page.evaluate(() => { const cs = (sel) => { const n = document.querySelector(sel); return n ? getComputedStyle(n) : null; }; const root = document.querySelector('.kb-root');
          return { title: document.querySelector('.kb-title')?.textContent, sub: document.querySelector('.kb-sub')?.textContent, greet: document.querySelector('.kb-greet')?.innerText?.trim(),
            accent: getComputedStyle(root).getPropertyValue('--kb-accent').trim(), look: root.classList.contains('kb-look'), send: cs('.kb-send')?.backgroundColor, user: cs('.kb-user .kb-bubble')?.backgroundColor,
            head: cs('.kb-head')?.backgroundColor, headFg: cs('.kb-title')?.color, logo: (() => { const i = document.querySelector('.kb-avatar--logo img'); return i ? { ok: i.naturalWidth > 0, src: i.getAttribute('src') } : null; })(),
            launchLogo: !!document.querySelector('.kb-launcher .kb-launcher-logo img'), inline: [...root.style].filter((k) => !k.startsWith('--')) }; });
        check(`storefront: the new title, subtitle and greeting (${name})`, a.title === 'Trail Guide' && a.sub === 'Bikes, sizes and shipping' && a.greet === 'Hi! Ask me about our bikes, sizes and shipping.', JSON.stringify(a));
        check(`storefront: the accent on Send and the shopper's message, the header colour, readable title (${name})`, a.look && a.accent === '#0f766e' && a.send === 'rgb(15, 118, 110)' && a.user === 'rgb(15, 118, 110)' && a.head === 'rgb(19, 78, 74)' && a.headFg === 'rgb(255, 255, 255)', JSON.stringify(a));
        check(`storefront: the logo from our own server in the header (${name})`, !!a.logo?.ok && new RegExp(`^${dev.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/site/tr_[a-z2-7]+/look-logo\\?v=[0-9a-f]{12}$`).test(a.logo.src), JSON.stringify(a.logo));
        check(`storefront: only custom properties set on the chat, never other inline styles (${name})`, !a.inline.length, a.inline.join(','));
        if (viewport === PHONE) await noScroll(W2.page, name);
        else await axe(W2.page, 'storefront with the new look');
        await W2.page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
        await keepLook(`${name}.png`);
        // closed: the chat button carries the logo
        await W2.page.keyboard.press('Escape');
        await W2.page.waitForTimeout(300);
        check(`storefront: the logo on the chat button (${name})`, a.launchLogo && await W2.page.locator('.kb-launcher .kb-launcher-logo img').isVisible());
        if (viewport === DESKTOP) { await W2.page.screenshot({ path: path.join(SHOTS, 'look-storefront-after-closed-desktop.png') }); await keepLook('look-storefront-after-closed-desktop.png'); }
        await W2.context.close();
      }
      // Reset to defaults: the store's chat goes back to its own title and colours
      const R = await open(SHOP);
      await waitFor(R.page, () => document.getElementById('kb-look-title').value === 'Trail Guide', null, 20000);
      await R.page.click('#kb-look-reset');
      check('Reset to defaults', await waitFor(R.page, () => /Back to the defaults/.test(document.getElementById('kb-look-status').textContent) && document.getElementById('kb-look-title').value === '' && document.getElementById('kb-lk-title').textContent === 'KnowBot' && !document.querySelector('#kb-lk-av img'), null, 15000));
      const cfg = await (await fetch(`${dev.url}/api/v1/channels/${botId}`)).json();
      check('reset: the store gets no look (its chat shows the defaults)', cfg.look === null, JSON.stringify(cfg.look));
      await R.context.close();
    }
    home.closeAllConnections?.(); home.close();
  }

  console.log('5. An install without the read access: the storefront fallback, and its password');
  {
    dev.shop.setLocked(true);
    const L = await open(LOCK);
    await waitFor(L.page, () => !document.getElementById('kb-locked').hidden, null, 30000);
    const lt = await text(L.page, '#kb-locked');
    check('Step 1 says the storefront has a password, and how to turn it off', /password/.test(lt) && /Online Store > Preferences/.test(lt) && /Restrict access to visitors with the password/.test(lt), lt.slice(0, 200));
    check('the Preferences deep link', /admin\.shopify\.com\/store\/lumen-dev\/online_store\/preferences/.test(await L.page.locator('#kb-locked-prefs').getAttribute('href')));
    check('Build is off while it has a password', await L.page.locator('#kb-build-go').isDisabled());
    await hygiene(L.page, 'locked');
    await axe(L.page, 'locked, light');
    await shot(L.page, '4-locked-step1-desktop');
    const P = await open(LOCK, { viewport: PHONE });
    await waitFor(P.page, () => !document.getElementById('kb-locked').hidden, null, 15000);
    await noScroll(P.page, 'locked');
    await shot(P.page, '4-locked-step1-phone');
    await P.context.close();
    // a Build anyway (an import started before the password went on): the import fails and says why
    const tok = signSessionToken({ shop: LOCK, clientId: F.clientId, secret: F.clientSecret });
    await fetch(`${dev.url}/api/shopify/build`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: '{}' }).then((r) => r.text());
    await L.reload();
    const failed = await waitFor(L.page, () => !document.getElementById('kb-locked').hidden && document.getElementById('kb-scan').hidden, null, 60000);
    if (!failed) await L.reload();
    check('after Build: the import stopped on the password, and says how to fix it', await waitFor(L.page, () => !document.getElementById('kb-locked').hidden && /Lumen Bikes \(dev\)/.test(document.getElementById('kb-locked-t').textContent), null, 60000), await text(L.page, '#kb-locked-t'));
    await axe(L.page, 'import error, light');
    await shot(L.page, '4-locked-error-desktop');
    const D = await open(LOCK, { theme: 'dark', viewport: PHONE });
    await waitFor(D.page, () => !document.getElementById('kb-locked').hidden, null, 15000);
    await noScroll(D.page, 'import error');
    await shot(D.page, '4-locked-error-phone-dark');
    await D.context.close();
    // the merchant turns the password off and presses Check again: the store is imported
    dev.shop.setLocked(false);
    await L.page.locator('#kb-locked-again').click();
    check('Check again: the import runs and finishes', await waitFor(L.page, () => !document.getElementById('kb-done').hidden, null, 120000));
  }
} catch (e) {
  console.error(e);
  failures++;
} finally {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  await dev?.close().catch(() => {});
}
console.log(`\nshopify home smoke: ${failures ? `${failures} FAILED` : 'all passed'} · screenshots in ${SHOTS}`);
process.exit(failures ? 1 : 0);
