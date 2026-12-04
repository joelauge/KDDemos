#!/usr/bin/env node
// The Set up "Shopify" card (studio/shopifycard.js) and the Shopify app home (/api/shopify/app), in a real browser
// (Playwright) against studio/test/dev-server.mjs. Fakes only: the fake knowDrive, the fake Shopify-shaped store and,
// for the app, the fake Shopify (server/test/fake-shopify.mjs). Never a real service.
//
//   1. Without the app (no client id): a bot that imported a Shopify store gets the card with the "By hand" steps,
//      "coming soon" for the app, products counted, "Not seen yet"; once the bot is seen on the store the steps turn
//      Done; the themes link points at the store; keyboard (Tab reaches every action), axe clean
//   2. A bot with no store import: one line "Store on Shopify?"; a wrong address is refused; a right one shows the
//      card; "Not on Shopify? Hide this" takes it away
//   3. With the app: an unlinked Shopify bot offers "Install the KnowBot app" (the listing URL); a bot built by the
//      app shows the app steps Done, the theme editor deep link with activateAppId, and "Billed through Shopify"
//   4. With the app: only the app path (no "By hand" theme code, App Store 5.1.1), and "Store on Shopify?" shows the
//      setup without asking for the store's address (2.3.1)
//   5. Phone width (no horizontal scroll), light and dark; screenshots of every state
//   6. Set up's "Try the chat bubble" for the bot the app built (Admin API import): a price question shows the product's
//      card (photo, price, compare-at price) above the answer, and the answer's links are links (no [..](..) or **);
//      "Do you carry lamps?" shows a card for every lamp the store sells (each a link to its page), then a short list
//
//   npm run shopify:smoke                 # SHOTS=<dir> keeps the screenshots somewhere else (default: a temp dir)
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import { startDevServer } from './dev-server.mjs';
import { outDir, injectAxe, settled, watchErrors } from './smoke-util.mjs';
import { signSessionToken } from '../../server/test/fake-shopify.mjs';

delete process.env.KNOWDRIVE_API_KEY;
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = outDir('shopify', process.env.SHOTS);

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`  [${ok ? 'ok  ' : 'FAIL'}] ${name}${detail ? ` · ${String(detail).slice(0, 240)}` : ''}`); if (!ok) failures++; return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STORE = 'lumen-bikes.myshopify.com';

async function newTrial(dev) {
  const r = await fetch(`${dev.url}/api/studio/trials`, { method: 'POST' });
  return r.json();
}
const T = (dev, t, p, init = {}) => fetch(`${dev.url}/api/studio/trials/${t.trialId}${p}`, { ...init, headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/json', ...(init.headers || {}) } });
async function importStore(dev, t) {
  const r = await T(dev, t, '/store', { method: 'POST', body: JSON.stringify({ url: dev.shopUrl, owner: true }) });
  await r.text(); // the stream ends when the import is done
  for (let i = 0; i < 300; i++) { const j = await (await T(dev, t, '/shopify')).json(); if (j.products.count > 0 && !j.refreshing) return j; await sleep(100); }
  return null;
}
async function restore(dev, studioUrl) {
  const u = new URL(studioUrl);
  const r = await fetch(`${dev.url}/api/studio/trials/${u.searchParams.get('t')}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ k: u.searchParams.get('k') }) });
  return r.json();
}
async function studioPage(browser, dev, t, { theme = 'light', viewport = { width: 1440, height: 1000 } } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme });
  await context.addInitScript(({ trial, theme: th }) => {
    try {
      localStorage.setItem('kb-landing', 'skip');
      localStorage.setItem('knowbot-theme', th);
      localStorage.setItem('kb-studio:v1', JSON.stringify({ trial: { id: trial.trialId, token: trial.token, expiresAt: trial.expiresAt }, ui: { view: 'bot' }, milestones: { firstFile: 1, firstReady: 1, firstCited: 1 } }));
    } catch { /* ignore */ }
  }, { trial: t, theme });
  const page = await context.newPage();
  const errors = watchErrors(page, { allow: [/admin\.shopify\.com|myshopify\.com|apps\.shopify\.com/] });
  await page.goto(dev.studioUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__studio?.mods?.checkout && !!window.__studio.store.getState().config?.kd, null, { timeout: 30000 });
  return { context, page, errors };
}
/** Opens Set up and waits for the Shopify card to have loaded. */
async function openCard(page) {
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('knowbot:open-sale-setup')));
  await page.waitForSelector('#gl-shop:not([aria-busy])', { timeout: 20000 });
  await page.evaluate(() => document.getElementById('gl-shop').scrollIntoView({ block: 'start' }));
  await settled(page, 2000);
}
const cardState = (page) => page.evaluate(() => {
  const c = document.getElementById('gl-shop');
  return { text: c.textContent, path: c.dataset.path, status: c.dataset.status, state: c.querySelector('.gl-shop-state')?.textContent || null, ask: c.classList.contains('is-ask'),
    steps: [...c.querySelectorAll('.gl-shop-step')].map((s) => ({ key: s.dataset.step, done: s.dataset.done === '1', chip: s.querySelector('.gl-shop-chip')?.textContent, text: s.querySelector('.gl-shop-step-p')?.textContent })),
    links: [...c.querySelectorAll('a[href]')].map((a) => a.href), tabs: [...c.querySelectorAll('[role="radio"]')].map((b) => `${b.textContent}:${b.getAttribute('aria-checked')}`),
    overflow: document.scrollingElement.scrollWidth > innerWidth + 1 };
});
async function axeCard(page) {
  await settled(page, 2000);
  return injectAxe(page).then(() => page.evaluate(async () => (await window.axe.run(document.getElementById('gl-shop'), { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v) => `${v.id}: ${v.nodes.length}`)))
    .catch((e) => [`axe did not run: ${e.message}`]);
}
const shot = (page, name) => page.locator('#gl-shop').screenshot({ path: path.join(SHOTS, `${name}.png`) });

/**
 * Set up's "Try the chat bubble" (studio/golive.js) for trial `t`: asks `q` and checks the answer's product cards (photo,
 * price, compare-at price), that they come first (above the answer's text, each one a link to its product page), and
 * that the bubble shows no Markdown. `slugs`: the products whose cards must show, in order (a category ask lists
 * several). The bot is asked through the API first until its files are learned. `copyTo`: a folder that also gets the
 * screenshot.
 */
async function bubbleCheck(dev, t, { q, slug, slugs = [slug], price = null, was = null, lead = null, never = null, shot: name, theme = 'light', viewport, copyTo = null }) {
  for (let i = 0; i < 60; i++) {
    const r = await T(dev, t, '/ask', { method: 'POST', body: JSON.stringify({ question: q, as: 'customer' }) });
    const sse = await r.text();
    if (r.status === 200 && new RegExp(`"products":\\[\\{"url":"[^"]*/products/${slugs[0]}"`).test(sse)) break;
    await sleep(r.status === 429 ? 3000 : 400);
  }
  const W = await studioPage(browser, dev, t, { theme, ...(viewport ? { viewport } : {}) });
  // the store's CDN (a photo per product), on loopback here
  await W.context.route('https://cdn.example/**', (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="#eef0f7"/><rect x="74" y="34" width="12" height="70" fill="#3b4a8c"/><path d="M56 18h48l10 22H46z" fill="#c7cdea"/></svg>' }));
  await W.page.evaluate(() => document.dispatchEvent(new CustomEvent('knowbot:open-sale-setup')));
  await W.page.getByRole('button', { name: 'Set up Chat bubble' }).click();
  await W.page.waitForSelector('.gl-widget .gl-askform input', { timeout: 20000 });
  await W.page.locator('.gl-widget-stage').scrollIntoViewIfNeeded(); // the photos load lazily, once in view
  await W.page.locator('.gl-widget .gl-askform input').fill(q);
  await W.page.locator('.gl-widget .gl-askform input').press('Enter');
  const done = await W.page.waitForFunction(() => !document.querySelector('.gl-widget .gl-askform.is-busy') && document.querySelectorAll('.gl-widget .gl-wm.is-user').length > 0
    && !document.querySelector('.gl-widget .gl-wm.is-typing'), null, { timeout: 30000 }).then(() => true, () => false);
  check(`the chat bubble answers (${name})`, done);
  await W.page.waitForFunction(() => [...document.querySelectorAll('.gl-widget .gl-wprods img')].some((i) => i.complete && i.naturalWidth > 0), null, { timeout: 10000 }).catch(() => {});
  const b = await W.page.evaluate(() => {
    const bots = [...document.querySelectorAll('.gl-widget .gl-wm.is-bot')];
    const last = bots[bots.length - 1];
    const row = last?.previousElementSibling?.classList.contains('gl-wprods') ? last.previousElementSibling : null;
    const cardOf = (card) => ({ href: card.href, label: card.getAttribute('aria-label'), title: card.querySelector('.gl-wprod-t')?.textContent || '', tab: card.tabIndex,
      img: card.querySelector('img')?.getAttribute('src') || null, loaded: !!card.querySelector('img')?.naturalWidth, price: card.querySelector('.gl-wprod-p b')?.textContent, was: card.querySelector('.gl-wprod-p s')?.textContent });
    const cards = [...(row?.querySelectorAll('li > a.gl-wprod') || [])].map(cardOf);
    const rr = row?.getBoundingClientRect(), tr = last?.querySelector('p')?.getBoundingClientRect();
    return { text: last?.textContent || '', links: [...(last?.querySelectorAll('a[href]') || [])].map((a) => a.href), cards, card: cards[0] || null,
      above: !!rr && !!tr && rr.bottom <= tr.top + 1, rows: document.querySelectorAll('.gl-widget .gl-wprods').length,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
  });
  check(`the product cards come first, above the answer's text (${name})`, b.above, JSON.stringify({ above: b.above, rows: b.rows }));
  check(`a card per product, each a link to its product page (${name})`, b.cards.length === slugs.length && slugs.every((s, i) => new RegExp(`/products/${s}$`).test(b.cards[i]?.href || '')),
    b.cards.map((c) => c.href).join(' '));
  check(`each card is named by its title and reachable by keyboard (${name})`, b.cards.every((c) => c.title && c.label?.startsWith(c.title) && c.tab === 0), JSON.stringify(b.cards.map((c) => c.label)));
  check(`the cards have their photos (${name})`, b.cards.every((c) => c.img && c.loaded), JSON.stringify(b.cards.map((c) => c.img)));
  if (price) check(`the card: price and the compare-at price struck through (${name})`, price.test(b.card?.price || '') && (!was || was.test(b.card?.was || '')), JSON.stringify(b.card));
  if (lead) check(`the answer leads with "${lead}" (${name})`, b.text.trim().startsWith(lead), b.text.slice(0, 200));
  if (never) check(`nothing the store does not sell (${name})`, !never.test(b.text) && !b.cards.some((c) => never.test(c.title)), b.text.slice(0, 300));
  check(`no Markdown in the bubble: no "](http", no "**" (${name})`, !/\]\(http/.test(b.text) && !/\*\*/.test(b.text), b.text.slice(0, 200));
  check(`the answer's link to the product page is a link (${name})`, b.links.some((l) => new RegExp(`/products/${slugs[0]}$`).test(l)), b.links.join(' '));
  check(`the bot never says "my files" or "your files" (${name})`, !/\b(?:my|your) files\b/i.test(b.text));
  if (viewport && viewport.width < 500) check(`phone width: no horizontal page scroll (${name})`, !b.overflow);
  // keyboard: the cards are reached by Tab; the focused card shows a focus ring
  await W.page.locator('.gl-widget .gl-wprods a.gl-wprod').first().focus();
  await W.page.keyboard.press('Shift+Tab'); await W.page.keyboard.press('Tab'); // focus by keyboard (:focus-visible)
  const ring = await W.page.evaluate(() => { const a = document.activeElement; const cs = a && getComputedStyle(a); return !!a?.classList.contains('gl-wprod') && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0; });
  check(`a focused card shows its focus ring (${name})`, ring);
  const ax = await injectAxe(W.page).then(() => W.page.evaluate(async () => (await window.axe.run(document.querySelector('.gl-widget'), { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v) => `${v.id}: ${v.nodes.length}`))).catch((e) => [`axe did not run: ${e.message}`]);
  check(`axe: no violations in the chat bubble with product cards (${name})`, !ax.length, ax.join(', '));
  await W.page.evaluate(() => document.activeElement?.blur());
  // the keyboard check moved the conversation: show the answer from its start (the cards), as it was answered
  await W.page.evaluate(() => { const m = document.querySelector('.gl-wmsgs'), r = [...m.querySelectorAll('.gl-wprods')].pop(); if (r) m.scrollTop += r.getBoundingClientRect().top - m.getBoundingClientRect().top - 8; });
  await W.page.locator('.gl-widget-stage').screenshot({ path: path.join(SHOTS, `${name}.png`) });
  if (copyTo) { await fsp.mkdir(copyTo, { recursive: true }); await fsp.copyFile(path.join(SHOTS, `${name}.png`), path.join(copyTo, `studio-preview-${name}.png`)); }
  check(`no unexpected errors (${name})`, !W.errors.length, W.errors.join(' | '));
  await W.context.close();
}

let browser;
const devs = [];
try {
  await fsp.mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch({ headless: !process.env.HEADED });

  // ------------------------------------------------------------------ 1-2: no app
  const devA = await startDevServer({ speed: 8 });
  devs.push(devA);
  console.log('1. Without the app: a Shopify store import gets the card, by hand');
  const t1 = await newTrial(devA);
  const card0 = await importStore(devA, t1);
  check('the import is detected as Shopify', card0?.detected === true && card0.shopify === true, JSON.stringify(card0 || {}).slice(0, 200));
  await T(devA, t1, '/shopify', { method: 'PUT', body: JSON.stringify({ shop: STORE }) }); // the owner's store address, for realistic links
  {
    const A = await studioPage(browser, devA, t1);
    await openCard(A.page);
    let c = await cardState(A.page);
    check('the card: Shopify, by hand, no path switch (the app is not available yet)', c.path === 'hand' && !c.tabs.length && /coming soon/.test(c.text), JSON.stringify({ path: c.path, tabs: c.tabs }));
    check('the steps: add, sale tracking, products, check', c.steps.map((s) => s.key).join(',') === 'add,sales,products,check', c.steps.map((s) => s.key).join(','));
    check('products: counted and Done', c.steps.find((s) => s.key === 'products')?.done && /\d+ products imported/.test(c.steps.find((s) => s.key === 'products').text), JSON.stringify(c.steps));
    check('check: Not seen yet', !c.steps.find((s) => s.key === 'check').done && /Not seen yet/.test(c.steps.find((s) => s.key === 'check').text));
    check('header: Needs setup', c.state === 'Needs setup');
    check('the themes link points at the store', c.links.includes(`https://${STORE}/admin/themes`), c.links.join(' '));
    check('no em dashes in the card', !/—/.test(c.text));
    await A.page.locator('#gl-shop-line > summary').click();
    await A.page.waitForFunction(() => /embed\.js/.test(document.querySelector('#gl-shop-line code')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
    check('the website line is shown', /lib\/embed\.js/.test(await A.page.locator('#gl-shop-line code').textContent()));
    await A.page.locator('#gl-shop-pixel > summary').click();
    check('the one-paste pixel is shown', /checkout_completed/.test(await A.page.locator('#gl-shop-pixel code').textContent()));
    const ax = await axeCard(A.page);
    check('axe: no WCAG A/AA violations (light)', !ax.length, ax.join(', '));
    await shot(A.page, 'card-by-hand-light');
    // keyboard: Tab from the title reaches every action in the card
    await A.page.locator('#gl-shop-t').focus();
    const seen = new Set();
    for (let i = 0; i < 25; i++) { await A.page.keyboard.press('Tab'); const id = await A.page.evaluate(() => { const a = document.activeElement; return a && a.closest('#gl-shop') ? (a.textContent || a.getAttribute('aria-label') || a.tagName).trim().slice(0, 40) : null; }); if (id) seen.add(id); }
    check('keyboard reaches Copy, themes, Refresh products', [...seen].some((x) => /Copy/.test(x)) && [...seen].some((x) => /themes/.test(x)) && [...seen].some((x) => /Refresh products/.test(x)), [...seen].join(' | '));
    // the bot is seen on the store
    await devA.kb.studio.noteInstall(t1.trialId, { headers: { origin: `https://${STORE}` } });
    await A.page.evaluate(() => document.dispatchEvent(new CustomEvent('knowbot:open-sale-setup')));
    await A.page.reload({ waitUntil: 'domcontentloaded' });
    await A.page.waitForFunction(() => !!window.__studio?.mods?.checkout && !!window.__studio.store.getState().config?.kd, null, { timeout: 30000 });
    await openCard(A.page);
    c = await cardState(A.page);
    check('seen on the store: Add and Check are Done', c.steps.find((s) => s.key === 'add').done && c.steps.find((s) => s.key === 'check').done && new RegExp(`Seen on ${STORE.replace(/\./g, '\\.')}`).test(c.text), JSON.stringify(c.steps));
    await shot(A.page, 'card-by-hand-seen-light');
    check('no page errors', !A.errors.length, A.errors.join(' | '));
    await A.context.close();
  }
  {
    const D = await studioPage(browser, devA, t1, { theme: 'dark' });
    await openCard(D.page);
    const ax = await axeCard(D.page);
    check('axe: no WCAG A/AA violations (dark)', !ax.length, ax.join(', '));
    await shot(D.page, 'card-by-hand-dark');
    await D.context.close();
  }
  {
    const P = await studioPage(browser, devA, t1, { viewport: { width: 390, height: 844 } });
    await openCard(P.page);
    const c = await cardState(P.page);
    check('phone width: no horizontal page scroll', !c.overflow);
    await shot(P.page, 'card-by-hand-phone');
    await P.context.close();
  }

  console.log('2. A bot with no store import: "Store on Shopify?"');
  {
    const t2 = await newTrial(devA);
    const A = await studioPage(browser, devA, t2);
    await openCard(A.page);
    let c = await cardState(A.page);
    check('one line, no checklist', c.ask && !c.steps.length && /Store on Shopify\?/.test(c.text));
    await shot(A.page, 'card-ask-light');
    await A.page.locator('#gl-shop-ask').click();
    check('the address field gets focus', await A.page.evaluate(() => document.activeElement?.id === 'gl-shop-domain'));
    await A.page.keyboard.type('not a store');
    await A.page.keyboard.press('Enter');
    await A.page.waitForFunction(() => !!document.getElementById('gl-shop-ask-err')?.textContent, null, { timeout: 5000 }).catch(() => {});
    check('a wrong address is refused with a message', /store address/.test(await A.page.locator('#gl-shop-ask-err').textContent()) && (await A.page.locator('#gl-shop-domain').getAttribute('aria-invalid')) === 'true');
    await A.page.locator('#gl-shop-domain').fill('my-store.myshopify.com');
    await A.page.keyboard.press('Enter');
    await A.page.waitForSelector('#gl-shop .gl-shop-steps', { timeout: 5000 }).catch(() => {});
    c = await cardState(A.page);
    check('the card is shown for that store', !c.ask && c.steps.length === 4 && /my-store\.myshopify\.com/.test(c.text));
    check('products: Needs setup (nothing imported)', !c.steps.find((s) => s.key === 'products').done);
    await A.page.locator('#gl-shop-unmark').click();
    await A.page.waitForSelector('#gl-shop.is-ask', { timeout: 5000 }).catch(() => {});
    check('"Not on Shopify? Hide this" takes it away', (await cardState(A.page)).ask);
    await A.context.close();
  }

  // ------------------------------------------------------------------ 3-6: with the app
  const devB = await startDevServer({ speed: 8, shopify: true });
  devs.push(devB);
  const F = devB.shopify;
  console.log('3. With the app: an unlinked Shopify bot is offered the app');
  {
    const t3 = await newTrial(devB);
    await importStore(devB, t3);
    await T(devB, t3, '/shopify', { method: 'PUT', body: JSON.stringify({ shop: STORE }) });
    const A = await studioPage(browser, devB, t3);
    await openCard(A.page);
    const c = await cardState(A.page);
    check('only the app path: no By hand switch, no theme code to paste', c.path === 'app' && !c.tabs.length && !/theme\.liquid|Copy the line|custom pixel/i.test(c.text), c.tabs.join(','));
    check('"Install the KnowBot app" links to the listing', c.links.includes('https://apps.shopify.com/knowbot') && /Install the KnowBot app/.test(c.text));
    check('the embed deep link activates the app embed', c.links.some((l) => l === `https://${STORE}/admin/themes/current/editor?context=apps&template=index&activateAppId=${F.clientId}/knowbot-embed`), c.links.join(' '));
    check('steps: add, embed, sales, products, check', c.steps.map((s) => s.key).join(',') === 'add,embed,sales,products,check');
    await shot(A.page, 'card-app-unlinked-light');
    console.log('3a. Try the chat bubble for a storefront-imported Shopify bot: the product card and clean links');
    await bubbleCheck(devB, t3, { q: 'How much is the Commuter Lite?', slug: 'commuter-lite', price: /799/, was: /899/, shot: 'chat-bubble-product-card-storefront' });
    const ax = await axeCard(A.page);
    check('axe: no violations on the app path', !ax.length, ax.join(', '));
    await A.context.close();
  }
  console.log('4. With the app: "Store on Shopify?" never asks for the store address');
  {
    const t4 = await newTrial(devB);
    const A = await studioPage(browser, devB, t4);
    await openCard(A.page);
    check('one line, no address field', (await cardState(A.page)).ask && !(await A.page.locator('#gl-shop-domain').count()));
    await A.page.locator('#gl-shop-ask').click();
    await A.page.waitForSelector('#gl-shop .gl-shop-steps', { timeout: 5000 }).catch(() => {});
    const c = await cardState(A.page);
    check('the app steps are shown, with the App Store install link', !c.ask && c.path === 'app' && c.links.includes('https://apps.shopify.com/knowbot'));
    check('no address was typed: still no field anywhere', !(await A.page.locator('#gl-shop-domain').count()));
    await A.context.close();
  }

  console.log('3b. With the app: a bot built by the app');
  const SHOP = 'lumen-bikes.myshopify.com';
  F.shop(SHOP).primaryDomain = 'lumen-bikes.example';
  F.shop(SHOP).subscription = F.activeSub({ trialDays: 14, name: 'Pro' });
  // the read scopes: the app imports the store from the Admin API (the storefront import has its own check in 3)
  F.shop(SHOP).scope = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies';
  // one product on sale, with a photo from the store's CDN (Shopify's featuredMedia): its card shows both
  const nimbus = F.shop(SHOP).content.products.find((x) => x.handle === 'nimbus-floor-lamp');
  nimbus.variants[0].compareAtPrice = '179.00';
  nimbus.featuredMedia = { alt: 'Floor lamp with a linen shade', preview: { image: { url: 'https://cdn.example/files/nimbus.svg?v=1', altText: null } } };
  // the bot is built through the app's own route (the app home itself has its own smoke: shopify-home-smoke.mjs)
  let studioUrl = null;
  {
    const tok = signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret });
    const api = (p) => fetch(`${devB.url}/api/shopify/${p}`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: '{}' }).then((r) => r.json());
    await api('session');
    const b = await api('build');
    studioUrl = b.studioUrl;
    check('built through the app: a Studio link', /\?t=tr_[a-z2-7]{16}&k=/.test(studioUrl || ''), studioUrl);
  }
  {
    const t4 = await restore(devB, studioUrl);
    for (let i = 0; i < 300; i++) { const j = await (await T(devB, t4, '/shopify')).json(); if (j.products.count > 0 && !j.refreshing) break; await sleep(100); }
    const A = await studioPage(browser, devB, t4);
    await openCard(A.page);
    const c = await cardState(A.page);
    check('the app path: Add Done (linked), no Install button', c.path === 'app' && c.steps.find((s) => s.key === 'add').done && !/Install the KnowBot app/.test(c.text), JSON.stringify(c.steps));
    check('sale tracking: Done, automatic with the app', c.steps.find((s) => s.key === 'sales').done && /Automatic with the app/.test(c.text));
    check('"Billed through Shopify: Pro"', /Billed through Shopify: Pro/.test(c.text));
    const ax = await axeCard(A.page);
    check('axe: no violations (app, light)', !ax.length, ax.join(', '));
    await shot(A.page, 'card-app-linked-light');
    await A.context.close();
    const D = await studioPage(browser, devB, t4, { theme: 'dark' });
    await openCard(D.page);
    const axd = await axeCard(D.page);
    check('axe: no violations (app, dark)', !axd.length, axd.join(', '));
    await shot(D.page, 'card-app-linked-dark');
    await D.context.close();
    const P = await studioPage(browser, devB, t4, { viewport: { width: 390, height: 844 } });
    await openCard(P.page);
    check('phone width (app): no horizontal page scroll', !(await cardState(P.page)).overflow);
    await shot(P.page, 'card-app-linked-phone');
    await P.context.close();
    console.log('6. Try the chat bubble (Set up): the product card and clean links for the app\'s bot (Admin API import)');
    await bubbleCheck(devB, t4, { q: 'How much is the Nimbus Floor Lamp?', slug: 'nimbus-floor-lamp', price: /149/, was: /179/, shot: 'chat-bubble-product-card-admin' });
    // a category ask: every lamp the store sells (never the unpublished, archived or draft ones), cards first
    const never = /Secret Prototype|Archived Lantern|Draft Halo|\]\(http/;
    for (const [theme, viewport, sfx] of [['light', null, 'desktop'], ['dark', { width: 390, height: 844 }, 'phone-dark'], ['light', { width: 390, height: 844 }, 'phone']]) {
      await bubbleCheck(devB, t4, { q: 'Do you carry lamps?', slugs: ['aurora-desk-lamp', 'nimbus-floor-lamp'], lead: 'Yes, we carry lamps:', never, shot: `chat-bubble-category-${sfx}`,
        theme, viewport, copyTo: process.env.CARDS_SHOTS || null });
    }
    // Launch: the KnowDrive step first (the files live in the owner's own store), and then it goes live: no checkout
    const L = await studioPage(browser, devB, t4);
    await L.page.evaluate(() => window.__studio.mods.checkout.open('header'));
    await L.page.locator('.kda-dialog').waitFor({ timeout: 15000 });
    await settled(L.page, 2000);
    const sheet = await L.page.locator('.kda-dialog').textContent();
    check('Launch: the KnowDrive step, ending in "Go live" (no checkout, no $549)', /KnowDrive/.test(sheet) && /Go live/.test(sheet) && !/Checkout|\$549/.test(sheet), sheet.slice(0, 300));
    await L.page.screenshot({ path: path.join(SHOTS, 'launch-kd-step-shopify.png') });
    await L.context.close();
  }
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await browser?.close();
  for (const d of devs) await d.close().catch(() => {});
}
console.log(`\nshopify smoke: ${failures ? `${failures} FAILED` : 'all passed'} · screenshots in ${SHOTS}`);
process.exit(failures ? 1 : 0);
