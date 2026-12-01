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
//   4. The path switch (With the app / By hand) by arrow keys
//   5. Phone width (no horizontal scroll), light and dark; screenshots of every state
//   6. The app home: no plan (the plan page), Build your bot, then the status list; light, dark, phone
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
    check('the path switch, With the app selected', c.path === 'app' && c.tabs.join(',') === 'With the app:true,By hand:false', c.tabs.join(','));
    check('"Install the KnowBot app" links to the listing', c.links.includes('https://apps.shopify.com/knowbot') && /Install the KnowBot app/.test(c.text));
    check('the embed deep link activates the app embed', c.links.some((l) => l === `https://${STORE}/admin/themes/current/editor?context=apps&template=index&activateAppId=${F.clientId}/knowbot-embed`), c.links.join(' '));
    check('steps: add, embed, sales, products, check', c.steps.map((s) => s.key).join(',') === 'add,embed,sales,products,check');
    await shot(A.page, 'card-app-unlinked-light');
    console.log('4. The path switch by arrow keys');
    await A.page.locator('.gl-shop-path[data-path="app"]').focus();
    await A.page.keyboard.press('ArrowRight');
    await sleep(150);
    let k = await cardState(A.page);
    check('ArrowRight: By hand, focus follows', k.path === 'hand' && await A.page.evaluate(() => document.activeElement?.dataset?.path === 'hand'));
    await A.page.keyboard.press('ArrowLeft');
    await sleep(150);
    k = await cardState(A.page);
    check('ArrowLeft: back to With the app', k.path === 'app');
    const ax = await axeCard(A.page);
    check('axe: no violations with the path switch', !ax.length, ax.join(', '));
    await A.context.close();
  }

  console.log('3b. With the app: a bot built by the app');
  const SHOP = 'lumen-bikes.myshopify.com';
  F.shop(SHOP).primaryDomain = 'lumen-bikes.example';
  F.shop(SHOP).subscription = F.activeSub({ trialDays: 14, name: 'Pro' });
  const appHome = async (page, { stay = false } = {}) => {
    const tok = signSessionToken({ shop: SHOP, clientId: F.clientId, secret: F.clientSecret });
    await page.route('https://cdn.shopify.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '/* App Bridge stand-in: the smoke has no Shopify admin */' }));
    await page.goto(`${devB.url}/api/shopify/app?shop=${SHOP}&host=x&embedded=1&id_token=${tok}${stay ? '&kb_stay=1' : ''}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false' || document.querySelector('#kb-msg.is-error'), null, { timeout: 20000 });
  };
  let studioUrl = null;
  {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    // a fresh shop with no plan: the app sends the merchant to the plan page
    const NOPLAN = 'no-plan.myshopify.com';
    let topNav = null;
    await page.route('https://admin.shopify.com/**', (r) => { topNav = r.request().url(); return r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Plans</h1>' }); });
    await page.route('https://cdn.shopify.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    await page.goto(`${devB.url}/api/shopify/app?shop=${NOPLAN}&id_token=${signSessionToken({ shop: NOPLAN, clientId: F.clientId, secret: F.clientSecret })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => location.host.includes('admin.shopify.com'), null, { timeout: 15000 }).catch(() => {});
    check('no plan: the app opens Shopify\'s plan page', /admin\.shopify\.com\/store\/no-plan\/charges\/knowbot\/pricing_plans/.test(topNav || ''), topNav);
    await page.goto('about:blank');
    await page.goto(`${devB.url}/api/shopify/app?shop=${NOPLAN}&kb_stay=1&id_token=${signSessionToken({ shop: NOPLAN, clientId: F.clientId, secret: F.clientSecret })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('main')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
    check('the plan card is shown', await page.locator('#kb-plan').isVisible());
    await page.screenshot({ path: path.join(SHOTS, 'app-home-no-plan.png'), fullPage: true });
    // the shop with a plan: Build your bot
    await appHome(page);
    check('with a plan: "Build your bot"', await page.locator('#kb-build-go').isVisible());
    await page.screenshot({ path: path.join(SHOTS, 'app-home-build.png'), fullPage: true });
    await page.locator('#kb-build-go').click();
    await page.waitForSelector('#kb-status:not([hidden])', { timeout: 30000 });
    studioUrl = await page.locator('#kb-studio-link').getAttribute('href');
    check('built: the status list and a Studio link', /\?t=tr_[a-z2-7]{16}&k=/.test(studioUrl || ''), studioUrl);
    const items = await page.locator('.kb-item').allTextContents();
    check('status: plan, bot, chat on your store, sale tracking', items.length === 4 && /Plan.*Done/.test(items[0]) && /Sale tracking.*Done/.test(items[3]), items.join(' | '));
    await injectAxe(page);
    const ax = await page.evaluate(async () => (await window.axe.run(document.body, { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v) => `${v.id}: ${v.nodes.length}`));
    check('axe: the app home is clean', !ax.length, ax.join(', '));
    await page.screenshot({ path: path.join(SHOTS, 'app-home-built-light.png'), fullPage: true });
    await ctx.close();
    for (const [theme, viewport, name] of [['dark', { width: 1000, height: 760 }, 'app-home-built-dark'], ['light', { width: 390, height: 844 }, 'app-home-built-phone']]) {
      const c2 = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme });
      const p2 = await c2.newPage();
      await appHome(p2);
      await p2.waitForSelector('#kb-status:not([hidden])', { timeout: 15000 });
      if (theme === 'dark') { await injectAxe(p2); const a2 = await p2.evaluate(async () => (await window.axe.run(document.body, { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v) => `${v.id}: ${v.nodes.length}`)); check('axe: the app home is clean (dark)', !a2.length, a2.join(', ')); }
      else check('phone: no horizontal scroll in the app home', !(await p2.evaluate(() => document.scrollingElement.scrollWidth > innerWidth + 1)));
      await p2.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
      await c2.close();
    }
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
