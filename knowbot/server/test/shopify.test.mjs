// The KnowBot Shopify app (server/shopify.mjs and its Studio side in server/trials.mjs, server/billing.mjs,
// server/leads.mjs). Fakes only: a fake Shopify (server/test/fake-shopify.mjs), the fake knowDrive and a local
// Shopify-shaped storefront. Never calls Shopify.
import { KdError } from '../kdaccount.mjs';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { verifySessionToken, webhookHmacValid, planStateOf, planPageUrl, themeEditorUrl, normalizeShop, normalizeDomain, shopifyConfigOf, STATS_FILES } from '../shopify.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { billingPublic, billingPaused } from '../billing.mjs';
import { startFakeShopify, signSessionToken, signWebhook } from './fake-shopify.mjs';
import { TERMS_VERSION } from '../shopify.mjs';
import { boot, client, fakeShop, sleep, nextIp, useFakeSpeed, FAST_SPEED, DAY, voiceStart } from './trials-helpers.mjs';

delete process.env.KNOWDRIVE_API_KEY;
useFakeSpeed(FAST_SPEED);

const CID = 'test-client-id', SECRET = 'test-client-secret';

describe('Shopify: pure helpers', () => {
  const shop = 'lumen-test.myshopify.com';
  const opts = { clientId: CID, clientSecret: SECRET };
  test('session token: a good token verifies and names the shop', () => {
    const r = verifySessionToken(signSessionToken({ shop, clientId: CID, secret: SECRET }), opts);
    assert.equal(r.shop, shop);
    assert.equal(r.sub, '42');
  });
  test('session token: bad signature, wrong audience, expired, not yet valid, issuer mismatch, alg none are refused', () => {
    const bad = (tok, why) => assert.throws(() => verifySessionToken(tok, opts), (e) => e.status === 401 && e.code === 'invalid_session' && e.headers['x-shopify-retry-invalid-session-request'] === '1', why);
    bad(signSessionToken({ shop, clientId: CID, secret: 'another-secret' }), 'bad signature');
    bad(signSessionToken({ shop, clientId: CID, secret: SECRET, aud: 'someone-else' }), 'wrong audience');
    bad(signSessionToken({ shop, clientId: CID, secret: SECRET, expIn: -120 }), 'expired');
    bad(signSessionToken({ shop, clientId: CID, secret: SECRET, nbfIn: 300 }), 'not yet valid');
    bad(signSessionToken({ shop, clientId: CID, secret: SECRET, iss: 'https://evil-shop.myshopify.com/admin' }), 'iss and dest differ');
    bad(signSessionToken({ shop: 'example.com', clientId: CID, secret: SECRET }), 'not a myshopify shop');
    bad(signSessionToken({ shop, clientId: CID, secret: SECRET, alg: 'none' }), 'alg none');
    bad('not.a.jwt!', 'malformed');
  });
  test('webhook HMAC: valid, tampered, missing', () => {
    const raw = Buffer.from('{"shop_domain":"lumen-test.myshopify.com"}');
    assert.equal(webhookHmacValid(raw, signWebhook(raw, SECRET), SECRET), true);
    assert.equal(webhookHmacValid(Buffer.from(`${raw} `), signWebhook(raw, SECRET), SECRET), false);
    assert.equal(webhookHmacValid(raw, signWebhook(raw, 'other'), SECRET), false);
    assert.equal(webhookHmacValid(raw, '', SECRET), false);
  });
  test('plan: Partner API subscription → active, trialing, none; Admin API fallback', () => {
    const now = Date.now();
    assert.deepEqual(planStateOf(null), { active: false, status: 'none', name: null, interval: null, trialEndsAt: null, periodEnd: null, cancelAtEnd: false, source: 'partner', phone: null });
    const p = planStateOf({ billingPeriod: 'MONTHLY', cancelAtEndOfCycle: true, trialEndsAt: null, currentBillingCycle: { endTime: new Date(now + DAY).toISOString() }, items: [{ handle: 'pro', description: 'Pro' }] }, { nowMs: now });
    assert.equal(p.active, true); assert.equal(p.status, 'active'); assert.equal(p.name, 'Pro'); assert.equal(p.interval, 'month'); assert.equal(p.cancelAtEnd, true);
    assert.equal(planStateOf({ billingPeriod: 'ANNUAL', trialEndsAt: new Date(now + DAY).toISOString(), items: [] }, { nowMs: now }).status, 'trialing');
    assert.equal(planStateOf({ status: 'ACTIVE', name: 'Pro', trialDays: 0, createdAt: new Date(now).toISOString() }, { nowMs: now, source: 'admin' }).status, 'active');
    assert.equal(planStateOf({ status: 'CANCELLED', name: 'Pro' }, { nowMs: now, source: 'admin' }).active, false);
  });
  test('links and names: plan page, theme editor deep link, shop and domain parsing', () => {
    assert.equal(planPageUrl('lumen-test.myshopify.com', 'knowbot'), 'https://admin.shopify.com/store/lumen-test/charges/knowbot/pricing_plans');
    assert.equal(themeEditorUrl('lumen-test.myshopify.com', { clientId: 'abc', embedHandle: 'knowbot-embed' }), 'https://lumen-test.myshopify.com/admin/themes/current/editor?context=apps&template=index&activateAppId=abc/knowbot-embed');
    assert.equal(themeEditorUrl('shop.example.com'), 'https://shop.example.com/admin/themes/current/editor?context=apps');
    assert.equal(normalizeShop('https://Lumen-Test.myshopify.com/admin'), 'lumen-test.myshopify.com');
    assert.equal(normalizeShop('lumen.example.com'), null);
    assert.equal(normalizeDomain('https://Shop.Example.com/products/x'), 'shop.example.com');
    assert.equal(normalizeDomain('127.0.0.1'), null);
    assert.equal(shopifyConfigOf({}).on, false, 'off without a client id and secret');
  });
  test('billing through Shopify: the public state names Shopify, and the plan ending pauses after the grace', () => {
    const now = Date.now();
    const b = { via: 'shopify', status: 'active', planUrl: 'https://admin.shopify.com/store/x/charges/knowbot/pricing_plans', planName: 'Pro', shop: 'x.myshopify.com' };
    const p = billingPublic(b, now);
    assert.equal(p.via, 'shopify'); assert.equal(p.canManage, true); assert.equal(p.planName, 'Pro');
    const ended = { ...b, status: 'canceled', endedAt: now, graceUntil: now + 3 * DAY };
    assert.equal(billingPaused(ended, now + DAY), false);
    assert.equal(billingPaused(ended, now + 4 * DAY), true);
    assert.equal(billingPublic(ended, now).notice.action, 'manage', 'a new plan is chosen on Shopify\'s plan page');
  });
});

describe('Shopify app on the KnowBot server (fake Shopify)', () => {
  let F, store, S, c;
  const SHOP = 'lumen-test.myshopify.com';
  const tok = (shop = SHOP, extra = {}) => signSessionToken({ shop, clientId: CID, secret: SECRET, ...extra });
  const post = (p, token, body = {}) => S.api(`/api/shopify/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': nextIp() }, body: JSON.stringify(body) });
  const hook = (topic, body, { shop = SHOP, secret = SECRET, id = `wh-${Math.random()}` } = {}) => {
    const raw = JSON.stringify(body);
    return S.api('/api/shopify/webhooks', { method: 'POST', headers: { 'content-type': 'application/json', 'x-shopify-topic': topic, 'x-shopify-shop-domain': shop, 'x-shopify-webhook-id': id,
      'x-shopify-hmac-sha256': signWebhook(raw, secret) }, body: raw });
  };
  const shopDoc = (shop = SHOP) => [...S.kd.files.values()].filter((f) => f.filename === `knowbot/shopify/${shop}.json`).pop();
  const studio = () => S.kb.studio;
  async function trialOf(id) {
    const T = studio().trials.get(id);
    assert.ok(T, `bot ${id} is loaded`);
    return T;
  }
  async function tokenFor(studioUrl) {
    const u = new URL(studioUrl);
    const r = await S.api(`/api/studio/trials/${u.searchParams.get('t')}/restore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ k: u.searchParams.get('k') }) });
    assert.equal(r.status, 200);
    const j = await r.json();
    return { trialId: j.trialId, token: j.token, ip: nextIp() };
  }

  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    store = await fakeShop();
    S = await boot({ env: F.env({ KNOWBOT_SITE_URL: 'https://studio.example.test' }),
      studio: { storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0, shopifyStorefrontUrl: () => store.base } });
    c = client(S);
    F.shop(SHOP).primaryDomain = 'shop.lumen.example';
  });
  after(async () => { await S.close(); await store.close(); await F.close(); });

  test('the app home: HTML with App Bridge first, the client id, and frame-ancestors for the shop and admin', async () => {
    const r = await S.api(`/api/shopify/app?shop=${SHOP}&host=abc&embedded=1`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-security-policy'), `frame-ancestors https://${SHOP} https://admin.shopify.com;`);
    const html = await r.text();
    assert.match(html, /<meta name="shopify-api-key" content="test-client-id">/);
    assert.ok(html.indexOf('app-bridge.js') < html.indexOf('app.js'), 'App Bridge loads before any other script');
    assert.match(html, /By building your bot, you agree to KnowBot's <a href="https:\/\/knowbot\.knowdrive\.ai\/terms\/"/, 'the terms line under Build');
    assert.match(html, /<a href="https:\/\/knowbot\.knowdrive\.ai\/terms\/"[^>]*>Data processing terms<\/a>/, 'and in the footer');
    const bad = await S.api('/api/shopify/app?shop=evil.example.com');
    assert.equal(bad.headers.get('content-security-policy'), 'frame-ancestors https://admin.shopify.com;', 'no shop of ours: only the admin may frame it');
    assert.equal((await S.api('/api/shopify/app.js')).status, 200);
  });

  test('session: refused without a valid token (401 + retry header); a good one is exchanged for an expiring offline token, sealed', async () => {
    let r = await post('session', null);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('x-shopify-retry-invalid-session-request'), '1');
    r = await post('session', tok(SHOP, { aud: 'other-app' }));
    assert.equal(r.status, 401);
    r = await post('session', signSessionToken({ shop: SHOP, clientId: CID, secret: 'wrong' }));
    assert.equal(r.status, 401);
    r = await post('session', tok());
    assert.equal(r.status, 200);
    const s = await r.json();
    assert.equal(s.shop, SHOP);
    assert.equal(s.storefront, 'shop.lumen.example');
    assert.equal(s.plan.status, 'none');
    assert.equal(s.planUrl, 'https://admin.shopify.com/store/lumen-test/charges/knowbot/pricing_plans');
    assert.equal(s.bot, null);
    const ex = F.calls.find((x) => x.kind === 'token' && x.shop === SHOP);
    assert.equal(ex.grant, 'urn:ietf:params:oauth:grant-type:token-exchange');
    assert.equal(ex.requested, 'urn:shopify:params:oauth:token-type:offline-access-token');
    assert.equal(ex.expiring, '1', 'expiring offline tokens (App Store 3.1.2)');
    const doc = shopDoc();
    assert.ok(doc, 'the shop record is saved in KnowBot\'s store');
    assert.doesNotMatch(doc.text, /shpat_|shprt_/, 'tokens are sealed, never stored in the clear');
    assert.ok(doc.tags.includes('kind:shopify-shop'));
    assert.ok(F.calls.some((x) => x.kind === 'partner' && x.variables.shopId === F.shop(SHOP).id), 'the plan is read from the Partner API');
  });

  test('Build your bot: refused without a plan (402 with the plan page)', async () => {
    const r = await post('build', tok());
    assert.equal(r.status, 402);
    const j = await r.json();
    assert.equal(j.error.code, 'plan_required');
    assert.match(j.error.planUrl, /\/charges\/knowbot\/pricing_plans$/);
  });

  let botId, studioUrl;
  test('Build your bot: makes a bot from the store, links it, writes the app metafields and connects the pixel', async () => {
    F.shop(SHOP).subscription = F.activeSub({ trialDays: 14, name: 'Pro' });
    const r = await post('build', tok());
    assert.equal(r.status, 200);
    const s = await r.json();
    assert.equal(s.created, true);
    assert.match(s.bot.id, /^tr_[a-z2-7]{16}$/);
    botId = s.bot.id; studioUrl = s.studioUrl;
    assert.match(studioUrl, new RegExp(`^https://studio\\.example\\.test/\\?t=${botId}&k=`), 'a signed Studio link (a restore key)');
    assert.equal(s.plan.status, 'trialing');
    assert.deepEqual(s.plan.price, { amount: 649, currency: 'USD', interval: 'month' }, 'the price Shopify bills, read from the subscription');
    assert.deepEqual(s.offer, { name: 'KnowBot', currency: 'USD', monthly: 649, yearly: 6490, trialDays: 30 });
    assert.equal(s.pixel.connected, true);
    const st = F.shop(SHOP);
    assert.equal(st.metafields['knowbot.bot_id'], botId);
    assert.equal(st.metafields['knowbot.api_base'], 'https://agent.knowbot.app');
    assert.deepEqual(st.pixel.settings, { botId, apiBase: 'https://agent.knowbot.app' });
    const T = await trialOf(botId);
    assert.equal(T.flags.shopify.shop, SHOP);
    assert.equal(T.flags.billing.via, 'shopify');
    assert.equal(T.flags.billing.status, 'trialing');
    assert.equal(T.spec.name, 'Lumen Test Shop', 'named after the shop');
    // building the bot is accepting the data processing terms (the line under the Build button): recorded with version and staff id
    const recTerms = JSON.parse(shopDoc().text).terms;
    assert.equal(recTerms.version, TERMS_VERSION);
    assert.ok(Date.parse(recTerms.at) > Date.now() - 60000);
    assert.equal(recTerms.by, '42', 'the Shopify staff account that built it');
    assert.ok(T.flags.extendedTo > Date.now() + 20 * DAY, 'a paid bot keeps its files while the owner finishes going live');
    // the import ran on the storefront: products arrive
    const t = await tokenFor(studioUrl);
    let card;
    for (let i = 0; i < 200; i++) { card = await (await c.json(t, '/shopify')).json(); if (card.products.count > 0 && !card.refreshing) break; await sleep(50); }
    assert.equal(card.shopify, true);
    assert.equal(card.app.linked, true);
    assert.equal(card.app.pixel, true);
    assert.ok(card.products.count >= 2, `products imported (${card.products.count})`);
    assert.equal(card.billing.via, 'shopify');
    // a second Build links the same bot, never a second one
    const again = await (await post('build', tok())).json();
    assert.equal(again.bot.id, botId);
    assert.equal(again.created, false);
    // Homepage search: the app has no Studio "Publish" step, so the storefront's overlay gets the page on first use,
    // once the store is open (while its password is on the bot stays private, its homepage search too)
    const T2 = await trialOf(botId);
    assert.ok(!T2.spec.site?.published, 'never published in the Studio');
    const siteNow = () => S.api(`/api/site/${botId}`, { headers: { 'x-forwarded-for': nextIp() } });
    assert.equal((await siteNow()).status, 404, 'closed while the store has its password');
    F.shop(SHOP).password = false;
    assert.equal((await post('session', tok())).status, 200);
    const site = await siteNow();
    assert.equal(site.status, 200, 'the homepage search page is served for a linked app bot once the store is open');
    const sj = await site.json();
    assert.equal(sj.preview, false);
    assert.equal(typeof sj.name, 'string');
    assert.match(sj.key, /^kb_/);
    F.shop(SHOP).password = true;
    await post('session', tok());
  });

  test('a linked bot launches without Stripe, and Manage billing opens Shopify\'s plan page', async () => {
    const t = await tokenFor(studioUrl);
    const r = await S.api(`/api/studio/trials/${t.trialId}/checkout`, { method: 'POST', headers: c.h(t, null, { 'content-type': 'application/json', origin: 'http://127.0.0.1:9999' }), body: JSON.stringify({ email: 'owner@example.com' }) });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.mode, 'shopify');
    assert.match(j.url, new RegExp(`^http://127\\.0\\.0\\.1:9999/\\?t=${t.trialId}&k=.+&launched=1#launched$`), 'straight to "Activating", no checkout page');
    let g;
    for (let i = 0; i < 100; i++) { g = await (await c.json(t, '')).json(); if (g.converted) break; await sleep(50); }
    assert.equal(g.converted, true, 'launched');
    assert.equal(g.billing.via, 'shopify');
    assert.deepEqual(g.shopifyApp, { linked: true, shop: SHOP }, 'the Studio shows the app\'s way onto the store, no code to paste');
    const p = await (await c.json(t, '/billing/portal', 'POST', {})).json();
    assert.equal(p.url, 'https://admin.shopify.com/store/lumen-test/charges/knowbot/pricing_plans');
  });

  test('Stats & Leads in the app home: the Studio\'s own report for the shop\'s bot, behind the session token', async () => {
    const get = (p, token = tok()) => S.api(`/api/shopify/${p}`, { headers: token ? { authorization: `Bearer ${token}`, 'x-forwarded-for': nextIp() } : {} });
    assert.equal((await get('stats/leads', null)).status, 401, 'no session token: refused');
    const r = await get('stats/leads?days=30');
    assert.equal(r.status, 200);
    const mine = await r.json();
    // the same report the Studio shows for this bot
    const t = await tokenFor(studioUrl);
    const theirs = await (await c.json(t, '/leads?days=30')).json();
    delete mine.since; delete theirs.since; // "now minus the range", a few ms apart
    assert.deepEqual(mine, theirs);
    const hist = await (await get('stats/history?days=30&tz=0&limit=5')).json();
    assert.ok('total' in hist && Array.isArray(hist.items));
    assert.equal((await get('stats/attribution?days=30&tz=0')).status, 200);
    assert.equal((await get('stats/insights')).status, 200);
    const csv = await get('stats/leads.csv?days=30');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.equal((await get('stats/files')).status, 404, 'only the report\'s own routes');
    const patch = (tracking) => S.api('/api/shopify/stats/leads', { method: 'PATCH', headers: { authorization: `Bearer ${tok()}`, 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ tracking }) });
    assert.equal((await (await patch(false)).json()).tracking, false);
    assert.equal((await (await c.json(t, '/leads?days=30')).json()).tracking, false, 'the same switch as the Studio\'s');
    await patch(true);
    assert.equal((await get('stats/leads', tok('no-bot-yet.myshopify.com'))).status, 404, 'another shop never reads this bot\'s report');
    for (const f of ['statsview.js', 'icons.js', 'salesnippets.js', 'leads.css', 'statskit.css']) assert.equal((await S.api(`/api/shopify/studio/${f}`)).status, 200, f);
    for (const f of ['api.js', 'leads.js', '../server/shopify.mjs']) assert.notEqual((await S.api(`/api/shopify/studio/${f}`)).status, 200, f);
  });

  test('tokens are refreshed before they lapse (refresh grant), not exchanged again', async () => {
    const SHOP2 = 'refresh-test.myshopify.com';
    F.shop(SHOP2).expiresIn = 30; // its first token is already inside the one-minute margin
    assert.equal((await post('session', tok(SHOP2))).status, 200);
    F.shop(SHOP2).expiresIn = 3600;
    const exchanges = () => F.calls.filter((x) => x.kind === 'token' && x.shop === SHOP2 && x.grant !== 'refresh_token').length;
    const before = exchanges();
    assert.equal((await post('session', tok(SHOP2))).status, 200);
    assert.ok(F.calls.some((x) => x.kind === 'token' && x.shop === SHOP2 && x.grant === 'refresh_token'), 'refreshed');
    assert.equal(exchanges(), before, 'no second exchange');
  });

  test('plan: a failed Partner API read keeps the plan on record', async () => {
    F.shop(SHOP).failPartner = true;
    const s = await (await post('session', tok())).json();
    assert.equal(s.plan.active, true);
    F.shop(SHOP).failPartner = false;
  });

  test('webhooks: a bad HMAC is 401 on every topic', async () => {
    for (const topic of ['customers/data_request', 'customers/redact', 'shop/redact', 'app/uninstalled']) {
      const r = await hook(topic, { shop_domain: SHOP }, { secret: 'not-the-secret' });
      assert.equal(r.status, 401, topic);
    }
    assert.equal((await S.api('/api/shopify/webhooks', { method: 'POST', headers: { 'x-shopify-topic': 'shop/redact', 'content-type': 'application/json' }, body: '{}' })).status, 401, 'no HMAC header');
  });

  test('webhooks: the shop comes from the signed body; a header naming another shop is refused', async () => {
    const raw = JSON.stringify({ shop_id: 1, shop_domain: SHOP });
    const r = await S.api('/api/shopify/webhooks', { method: 'POST', headers: { 'content-type': 'application/json', 'x-shopify-topic': 'shop/redact', 'x-shopify-shop-domain': 'someone-else.myshopify.com', 'x-shopify-hmac-sha256': signWebhook(raw, F.clientSecret) }, body: raw });
    assert.equal(r.status, 401);
    assert.ok(await trialOf(botId), 'nothing was deleted');
  });

  test('customers/data_request returns what KnowBot holds; customers/redact deletes it', async () => {
    const leads = S.kb.leads;
    leads.lead({ botId, channel: 'web', value: 'ana@example.com', question: 'Do you ship to Canada?' });
    leads.lead({ botId, channel: 'sms', value: '+14155550123', question: 'Price of the Trail Pro?' });
    leads.lead({ botId, channel: 'web', value: 'other@example.com', question: 'Hi' });
    const body = { shop_id: 1, shop_domain: SHOP, orders_requested: [], customer: { id: 9, email: 'Ana@Example.com', phone: '(415) 555-0123' }, data_request: { id: 77 } };
    let r = await hook('customers/data_request', body);
    assert.equal(r.status, 200);
    let j = await r.json();
    assert.equal(j.records.length, 2, 'the email and the phone lead');
    assert.ok(j.records.every((x) => x.value === 'ana@example.com' || x.value === '+14155550123'));
    assert.equal(JSON.parse(shopDoc().text).dataRequests.at(-1).count, 2, 'the request is noted (count only)');
    r = await hook('customers/redact', { shop_id: 1, shop_domain: SHOP, customer: body.customer, orders_to_redact: [] });
    assert.equal((await r.json()).deleted, 2);
    j = await (await hook('customers/data_request', body)).json();
    assert.equal(j.records.length, 0, 'gone');
    assert.equal((await leads.findContact(botId, { email: 'other@example.com' })).length, 1, 'other customers are untouched');
  });

  test('plan cancelled: the hourly check starts the grace period; after it the bot is paused', async () => {
    F.shop(SHOP).subscription = null;
    await studio().shopify.sweep();
    const T = await trialOf(botId);
    assert.equal(T.flags.billing.status, 'canceled');
    assert.ok(T.flags.billing.graceUntil > Date.now() + 2 * DAY);
    assert.equal(studio().billingPaused(T.flags), false, 'answers during the grace');
    S.clock.skew = 4 * DAY;
    assert.equal(studio().billingPaused(T.flags), true, 'paused after the grace');
    S.clock.skew = 0;
    F.shop(SHOP).subscription = F.activeSub({ name: 'Pro' });
    await studio().shopify.sweep();
    assert.equal(T.flags.billing.status, 'active', 'a new plan brings it back');
  });

  test('a lead becomes a customer tagged "KnowBot lead" in the store\'s Customers, never with marketing consent', async () => {
    const st = F.shop(SHOP);
    const doc = shopDoc();
    const rec = JSON.parse(doc.text);
    const sc = rec.scope;
    // without the customer scopes nothing is written
    assert.equal(await studio().shopify.leadToCustomer(SHOP, { type: 'email', value: 'sam@example.com', channel: 'web', question: 'Specs?' }), 'skipped');
    const keepScope = st.scope;
    st.scope = `${st.scope},read_customers,write_customers`;
    doc.text = JSON.stringify({ ...rec, scope: `${sc},read_customers,write_customers` });
    try {
      assert.equal(await studio().shopify.leadToCustomer(SHOP, { type: 'email', value: 'sam@example.com', channel: 'web', question: 'Can you email me the Trail Pro specs?', name: 'Sam' }), 'created');
      const c = st.customers.find((x) => x.email === 'sam@example.com');
      assert.deepEqual(c.tags, ['KnowBot lead']);
      assert.equal(c.firstName, undefined, 'never a name: only the address the shopper gave');
      assert.match(c.note, /^From KnowBot \(web\)\. Asked: Can you email me the Trail Pro specs\?$/);
      assert.equal(c.emailMarketingConsent, undefined, 'asking for one answer is not consent to marketing');
      // the same shopper again: only tagged, never a duplicate
      assert.equal(await studio().shopify.leadToCustomer(SHOP, { type: 'email', value: 'sam@example.com' }), 'tagged');
      assert.equal(st.customers.filter((x) => x.email === 'sam@example.com').length, 1);
      assert.equal(await studio().shopify.leadToCustomer(SHOP, { type: 'phone', value: '+14155550142', channel: 'sms' }), 'created');
      assert.equal(await studio().shopify.leadToCustomer(SHOP, { type: 'email', value: 'x"y@example.com' }), 'skipped', 'nothing that could break out of the search query');
    } finally { st.scope = keepScope; doc.text = JSON.stringify({ ...JSON.parse(doc.text), scope: sc }); }
  });

  test('the Studio link from the app: a 15-minute handoff to a 12-hour session; nothing minted in it lasts longer', async () => {
    const link = (await (await post('studio', tok())).json()).studioUrl;
    const k = new URL(link).searchParams.get('k');
    const claims = (x) => JSON.parse(Buffer.from(String(x).split('.')[0], 'base64url').toString('utf8'));
    assert.equal(claims(k).s, 'shopify');
    assert.ok(claims(k).x - Date.now() <= 15 * 60000 + 5000, 'the link must be used within 15 minutes');
    const restore = () => S.api(`/api/studio/trials/${botId}/restore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ k }) });
    // too late: the handoff is refused, and says how to get back in
    S.clock.skew = 16 * 60000;
    try {
      const late = await restore();
      assert.equal(late.status, 401);
      assert.equal((await late.json()).error.code, 'session_ended');
    } finally { S.clock.skew = 0; }
    const t = await tokenFor(link);
    assert.ok(claims(t.token).x - Date.now() <= 12 * 3600000 + 5000 && claims(t.token).x - Date.now() > 11 * 3600000, 'a 12-hour session');
    assert.equal((await c.json(t, '')).status, 200);
    // the handoff key is not a bearer, and every key or token the session is given is just as short
    assert.equal((await c.json({ ...t, token: k }, '')).status, 401);
    const g = await (await c.json(t, '')).json();
    for (const x of [g.restoreKey, g.token, new URL(g.shareLink).searchParams.get('k')].filter(Boolean)) {
      assert.equal(claims(x).s, 'shopify');
      assert.ok(claims(x).x <= claims(t.token).x, 'never longer than the session');
    }
    // after 12 hours the session is over
    S.clock.skew = 12 * 3600000 + 60000;
    try {
      const r = await c.json(t, '');
      assert.equal(r.status, 401);
      assert.equal((await r.json()).error.code, 'session_ended');
    } finally { S.clock.skew = 0; }
  });

  test('app/uninstalled: unlinked, token revoked, paused at once; reinstalling links the same bot again', async () => {
    studioUrl = (await (await post('studio', tok())).json()).studioUrl;
    const appSession = await tokenFor(studioUrl);
    assert.equal((await c.json(appSession, '')).status, 200);
    const r = await hook('app/uninstalled', { id: 1, myshopify_domain: SHOP });
    assert.equal(r.status, 200);
    const rec = JSON.parse(shopDoc().text);
    assert.ok(rec.uninstalledAt);
    assert.equal(rec.token, null);
    assert.equal(rec.botId, null);
    const T = await trialOf(botId);
    assert.ok(T.flags.shopify.unlinkedAt);
    assert.equal(studio().billingPaused(T.flags), true, 'stops answering now');
    // every Studio session opened from the app ended with the install: its link and the sessions it opened
    const u = new URL(studioUrl);
    const again = await S.api(`/api/studio/trials/${botId}/restore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ k: u.searchParams.get('k') }) });
    assert.equal(again.status, 401);
    assert.equal((await again.json()).error.code, 'session_ended');
    assert.equal((await c.json(appSession, '')).status, 401, 'a session opened from the app before the uninstall is over');
    // the app is gone: the Studio (its owner's own session) still treats it as the app's bot, and never charges for it itself
    const t = { trialId: botId, token: studio().signToken(botId, Date.now() + DAY), ip: nextIp() };
    const g = await (await c.json(t, '')).json();
    assert.deepEqual(g.shopifyApp, { linked: false, shop: SHOP });
    const card = await (await c.json(t, '/shopify')).json();
    assert.equal(card.app.madeByApp, true, 'the Shopify card keeps the app path, never the by-hand paste');
    const co = await S.api(`/api/studio/trials/${t.trialId}/checkout`, { method: 'POST', headers: c.h(t, null, { 'content-type': 'application/json', origin: 'http://127.0.0.1:9999' }), body: JSON.stringify({ email: 'owner@example.com' }) });
    assert.equal(co.status, 409);
    assert.equal((await co.json()).error.code, 'billed_by_shopify');
    // reinstall: a new session, then Build links the bot it had
    assert.equal((await post('session', tok())).status, 200);
    const s = await (await post('build', tok())).json();
    assert.equal(s.bot.id, botId);
    assert.equal(s.created, false);
    assert.equal(studio().billingPaused(T.flags), false);
  });

  test('shop/redact on a launched bot: it stays (unlinked, paused) in its owner\'s account; the shop record and its leads go', async () => {
    S.kb.leads.lead({ botId, channel: 'web', value: 'zed@example.com', question: 'q' });
    const r = await hook('shop/redact', { shop_id: 1, shop_domain: SHOP });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).deletedBot, false);
    const T = await trialOf(botId);
    assert.equal(T.converted, true);
    assert.equal(T.flags.shopify, undefined, 'unlinked');
    assert.equal(studio().billingPaused(T.flags), true, 'paused');
    assert.equal(shopDoc(SHOP), undefined, 'the shop record is deleted');
    assert.equal((await S.kb.leads.findContact(botId, { email: 'zed@example.com' })).length, 0, 'its leads are deleted');
  });

  test('the Set up card: a bot that is not on Shopify can be marked, and unmarked', async () => {
    const t = await c.trial();
    let j = await (await c.json(t, '/shopify')).json();
    assert.equal(j.shopify, false);
    assert.equal(j.app.app, true, 'the app is installable (client id + listing URL)');
    assert.equal(j.app.installUrl, 'https://apps.shopify.com/knowbot');
    assert.equal((await c.json(t, '/shopify', 'PUT', { shop: 'not a domain' })).status, 400);
    j = await (await c.json(t, '/shopify', 'PUT', { shop: 'https://My-Store.myshopify.com/' })).json();
    assert.equal(j.shopify, true);
    assert.equal(j.marked, true);
    assert.equal(j.shop, 'my-store.myshopify.com');
    j = await (await c.json(t, '/shopify', 'DELETE')).json();
    assert.equal(j.shopify, false);
    // with the app listed, the card marks without an address (App Store 2.3.1: never ask for the shop's domain)
    j = await (await c.json(t, '/shopify', 'PUT', {})).json();
    assert.equal(j.shopify, true);
    assert.equal(j.marked, true);
    assert.equal(j.shop, null);
    const cfg = await (await S.api('/api/studio/config')).json();
    assert.equal(cfg.shopify.clientId, CID);
    assert.equal(cfg.shopify.embedHandle, 'knowbot-embed');
  });
});

describe('Shopify app with KnowDrive accounts required (the production rule)', () => {
  let F, store, S;
  const SHOP = 'kd-test.myshopify.com';
  const tok = () => signSessionToken({ shop: SHOP, clientId: CID, secret: SECRET });
  const post = (p) => S.api(`/api/shopify/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok()}`, 'x-forwarded-for': nextIp() }, body: '{}' });
  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    store = await fakeShop();
    // a KnowDrive account step that is required and not done: the bot is paid for but cannot launch yet
    // KnowDrive's agent onboarding, stubbed: the account it makes for an email, its key and keep code (sealed upstream)
    const agent = { startAgent: async ({ ownerEmail }) => {
      if (/taken@/.test(ownerEmail)) throw Object.assign(new KdError('account_exists', 'This email already has a KnowDrive account.', 409));
      const at = new Date().toISOString();
      return { link: { kind: 'agent', status: 'linked', sealed: 'sealed-key', account: 'vs_agent_1', email: ownerEmail, store: 'vs_agent_1', storeName: 'KnowBot', storeChosenAt: at, storeOwnership: 'owned', linkedAt: at },
        claim: { sentTo: ownerEmail, expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(), how: 'Open the email.', why: 'Keeps the key.', keepSealed: 'sealed-keep' } };
    }, keepCodeOf: (c) => (c?.keepSealed === 'sealed-keep' ? 'KEEP-123456' : null) };
    S = await boot({ env: F.env(), studio: { kdAccount: { required: true, client: () => null, forget: () => {}, prime: () => {}, ...agent },
      storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0, shopifyStorefrontUrl: () => store.base } });
    F.shop(SHOP).subscription = F.activeSub({ name: 'Pro' });
  });
  after(async () => { await S.close(); await store.close(); await F.close(); });

  test('a paid bot waits for the KnowDrive step (no launch, no "Activating"), and shop/redact deletes it with the shop', async () => {
    assert.equal((await post('session')).status, 200);
    const b = await (await post('build')).json();
    assert.equal(b.created, true, JSON.stringify(b));
    const T = S.kb.studio.trials.get(b.bot.id);
    await sleep(100);
    assert.equal(T.converted, false, 'not launched before the owner\'s KnowDrive step');
    assert.equal(T.flags.billing.via, 'shopify');
    assert.equal(S.kb.studio.billing.pub(T).awaitingLaunch, undefined, 'the Studio shows no "Activating" yet');
    S.kb.leads.lead({ botId: b.bot.id, channel: 'web', value: 'zed@example.com', question: 'q' });
    const raw = JSON.stringify({ shop_id: 3, shop_domain: SHOP });
    const r = await S.api('/api/shopify/webhooks', { method: 'POST', headers: { 'content-type': 'application/json', 'x-shopify-topic': 'shop/redact', 'x-shopify-shop-domain': SHOP, 'x-shopify-hmac-sha256': signWebhook(raw, SECRET) }, body: raw });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).deletedBot, true);
    assert.equal((await S.kb.leads.findContact(b.bot.id, { email: 'zed@example.com' })).length, 0, 'its leads are deleted');
    assert.equal(S.kb.studio.trials.get(b.bot.id), undefined, 'the bot is gone');
    for (let i = 0; i < 100 && [...S.kd.files.values()].some((f) => f.filename.startsWith(`knowbot/trials/${b.bot.id}/`)); i++) await sleep(30);
    assert.equal([...S.kd.files.values()].filter((f) => f.filename.startsWith(`knowbot/trials/${b.bot.id}/`)).length, 0, 'its files are deleted');
    assert.equal([...S.kd.files.values()].filter((f) => f.filename === `knowbot/shopify/${SHOP}.json`).length, 0, 'the shop record is deleted');
  });

  test('the KnowDrive account is made inside the app: the shop\'s email suggested, the keep code shown until claimed', async () => {
    const get = (p) => S.api(`/api/shopify/${p}`, { headers: { authorization: `Bearer ${tok()}`, 'x-forwarded-for': nextIp() } });
    const send = (p, body) => S.api(`/api/shopify/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok()}`, 'x-forwarded-for': nextIp() }, body: JSON.stringify(body) });
    assert.equal((await post('session')).status, 200);
    const b = await (await post('build')).json();
    assert.ok(b.bot?.id, JSON.stringify(b));
    let k = await (await get('kd')).json();
    assert.equal(k.state, 'none');
    assert.equal(k.suggestEmail, F.shop(SHOP).email ?? null, 'the shop\'s own email, when Shopify gives one');
    const taken = await send('kd', { email: 'taken@example.com' });
    assert.equal(taken.status, 409);
    assert.equal((await taken.json()).error.code, 'account_exists');
    k = await (await send('kd', { email: 'owner@kd-test.example' })).json();
    assert.equal(k.state, 'claim');
    assert.equal(k.claim.keepCode, 'KEEP-123456');
    assert.equal(k.claim.sentTo, 'owner@kd-test.example');
    const T = S.kb.studio.trials.get(b.bot.id);
    assert.equal(T.kdLink.kind, 'agent');
    assert.equal(T.kdLink.store, 'vs_agent_1');
    assert.ok(!JSON.stringify(T.kdLink).includes('KEEP-123456'), 'the keep code is kept sealed');
    // a second start does not make a second account
    assert.equal((await (await send('kd', { email: 'other@kd-test.example' })).json()).claim.sentTo, 'owner@kd-test.example');
    k = await (await send('kd/claimed', {})).json();
    assert.equal(k.state, 'ready');
    assert.equal(k.claim, undefined, 'the reminder goes once claimed');
    const other = await S.api('/api/shopify/kd', { headers: { 'x-forwarded-for': nextIp() } });
    assert.equal(other.status, 401, 'a session token is required');
  });
});

describe('Shopify app home: the import flow (plan, live status, locked storefront)', () => {
  let F, store, locked, S;
  const SHOP = 'flow-test.myshopify.com', LOCKED = 'locked-test.myshopify.com', SCOPED = 'scoped-test.myshopify.com';
  const tok = (shop = SHOP) => signSessionToken({ shop, clientId: CID, secret: SECRET });
  const get = (p, token) => S.api(`/api/shopify/${p}`, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': nextIp() } });
  const post = (p, token, body = {}) => S.api(`/api/shopify/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-forwarded-for': nextIp() }, body: JSON.stringify(body) });
  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    store = await fakeShop({ slow: 8, slowMs: 150 });
    // a development store with its storefront password on: every page goes to /password
    locked = await new Promise((resolve) => {
      let on = true;   // the password is on until the merchant takes it off; then this is the normal storefront
      const srv = http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://x');
        if (!on) { const r = await fetch(store.base + req.url, { redirect: 'manual' }); res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'text/html' }); return res.end(Buffer.from(await r.arrayBuffer())); }
        if (u.pathname === '/password') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><html><head><title>Opening soon</title></head><body class="template-password"><form method="post" action="/password"><input type="password" name="password"></form></body></html>'); }
        if (u.pathname === '/robots.txt') { res.writeHead(404); return res.end(); }
        res.writeHead(302, { location: '/password' }); res.end();
      });
      srv.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${srv.address().port}`, unlock: () => { on = false; }, close: () => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); } }));
    });
    // the production rule: a paid bot waits for its owner's KnowDrive step, so it is not launched while it imports
    S = await boot({ env: F.env(), studio: { kdAccount: { required: true, client: () => null, forget: () => {}, prime: () => {} }, storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0,
      shopifyStorefrontUrl: (host) => (host === 'locked.example' ? locked.base : store.base) } });
    F.shop(SHOP).primaryDomain = 'flow.example';
    F.shop(LOCKED).primaryDomain = 'locked.example';
    F.shop(SCOPED).primaryDomain = 'scoped.example';
  });
  after(async () => { await S.close(); await store.close(); await locked.close(); await F.close(); });

  test('plan and status need a valid ID token (401 with the retry header)', async () => {
    for (const p of ['plan', 'status']) {
      let r = await get(p, null);
      assert.equal(r.status, 401, p);
      assert.equal(r.headers.get('x-shopify-retry-invalid-session-request'), '1');
      r = await get(p, signSessionToken({ shop: SHOP, clientId: CID, secret: 'wrong' }));
      assert.equal(r.status, 401, `${p}: a bad signature`);
    }
  });

  const typeOf = (p, t) => p.types.find((x) => x.type === t);
  test('plan (scopes granted): counts per type from the Admin API, the shop named; the storefront finder is not run', async () => {
    F.shop(SCOPED).scope = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies';
    const sitemaps = store.hits.get('/sitemap.xml') || 0;
    const p = await (await get('plan', tok(SCOPED))).json();
    assert.equal(p.shop, SCOPED);
    assert.equal(p.name, 'Lumen Test Shop');
    assert.equal(p.locked, false);
    assert.deepEqual(p.types.map((t) => t.type), ['products', 'collections', 'pages', 'blog', 'policies']);
    assert.deepEqual(p.types.map((t) => [t.count, t.via]), [[3, 'shopify'], [2, 'shopify'], [4, 'shopify'], [6, 'shopify'], [4, 'shopify']]);
    assert.equal(typeOf(p, 'products').detail, '5 variants');
    assert.equal(typeOf(p, 'policies').detail, 'Returns, Shipping, Privacy, Terms');
    assert.equal(p.total, 19);
    assert.equal(store.hits.get('/sitemap.xml') || 0, sitemaps, 'all counts came from Shopify: the storefront finder did not run');
    assert.ok(F.calls.some((x) => x.kind === 'admin' && x.shop === SCOPED && /productsCount\(query: "published_status:published AND status:active"/.test(x.query)), 'published, active products only');
    assert.equal(p.via, 'admin', 'the import will read the Admin API');
    assert.equal(p.private, true, 'a development store has its password on');
  });

  test('plan (an install from before the read scopes): the storefront finder counts, nothing written; cached per shop', async () => {
    const r = await get('plan', tok());
    assert.equal(r.status, 200);
    const p = await r.json();
    assert.equal(p.storefront, 'flow.example');
    assert.equal(p.locked, false);
    assert.ok(typeOf(p, 'products').count >= 2, JSON.stringify(p.types));
    assert.equal(typeOf(p, 'products').via, 'storefront');
    assert.equal(typeOf(p, 'pages').count, 1, 'the FAQ page');
    assert.equal(p.total, p.types.reduce((a, t) => a + (t.count || 0), 0));
    assert.equal(store.hits.get('/products/slow-1') || 0, 0, 'no product page is read by the plan');
    assert.equal([...S.kd.files.values()].filter((f) => /\/site\//.test(f.filename)).length, 0, 'nothing is written');
    const feedHits = store.hits.get('/products.json');
    const again = await (await get('plan', tok())).json();
    assert.deepEqual(again.types, p.types);
    assert.equal(store.hits.get('/products.json'), feedHits, 'the second plan comes from the cache');
    assert.doesNotMatch(JSON.stringify(p), /shpat_|shprt_|access_token/, 'no tokens in the answer');
  });

  test('status before Build: no bot, no import', async () => {
    const s = await (await get('status', tok())).json();
    assert.equal(s.bot, null);
    assert.equal(s.import, null);
  });

  test('status during and after Build: per-kind progress, files, atoms, recent pages; then the summary', async () => {
    F.shop(SHOP).subscription = F.activeSub({ name: 'Pro' });
    const b = await post('build', tok());
    assert.equal(b.status, 200);
    let s = await (await get('status', tok())).json();
    assert.equal(s.import.state, 'running', 'the import is running right after Build');
    assert.equal(s.ask, 'try', 'Try your bot asks through the app\'s own route');
    let sawProgress = false;
    for (let i = 0; i < 400 && s.import.state === 'running'; i++) {
      for (const v of Object.values(s.import.kinds)) assert.ok(v.done <= v.total, 'done never passes total while running');
      if (s.import.total > 0) sawProgress = true;
      await sleep(60);
      s = await (await get('status', tok())).json();
    }
    assert.ok(sawProgress, 'the plan\'s totals were shown while the import ran');
    assert.equal(s.import.state, 'done');
    assert.ok(s.import.kinds.product.done >= 2, JSON.stringify(s.import.kinds));
    assert.equal(s.import.kinds.policy.done, 1);
    assert.ok(s.import.elapsedMs > 0);
    assert.equal(s.import.error, null);
    // the files finish learning: atoms ready
    for (let i = 0; i < 60 && !(s.import.files.total >= 4 && s.import.files.ready === s.import.files.total && s.import.atoms.ready > 0); i++) { await sleep(200); s = await (await get('status', tok())).json(); }
    assert.equal(s.import.files.ready, s.import.files.total, JSON.stringify(s.import.files));
    assert.ok(s.import.files.total >= 4, JSON.stringify(s.import.files));
    assert.ok(s.import.recent.length > 0 && s.import.recent.every((x) => x.title && x.stage === 'ready'), JSON.stringify(s.import.recent));
    assert.equal(s.import.map.length, s.import.files.total);
    assert.ok(s.import.atoms.ready > 0);
    assert.ok(s.import.products >= 2, 'product cards');
    assert.ok(s.import.sample.product, 'a product to ask about');
    // a reload (a new status call, no memory in the page) gets the same import
    const again = await (await get('status', tok())).json();
    assert.equal(again.import.state, 'done');
    assert.equal(again.import.startedAt, s.import.startedAt);
  });

  test('status is limited per shop (429 past 120 a minute)', async () => {
    let last;
    for (let i = 0; i < 125; i++) { last = await get('status', tok()); if (last.status === 429) break; }
    assert.equal(last.status, 429);
    assert.equal((await last.json()).error.code, 'rate_limited');
  });

  test('a password-protected storefront: the plan says locked; a Build\'s import fails and says locked', async () => {
    const p = await (await get('plan', tok(LOCKED))).json();
    assert.equal(p.storefront, 'locked.example');
    assert.equal(p.locked, true);
    F.shop(LOCKED).subscription = F.activeSub({ name: 'Pro' });
    assert.equal((await post('build', tok(LOCKED))).status, 200);
    let s;
    for (let i = 0; i < 200; i++) { s = await (await get('status', tok(LOCKED))).json(); if (s.import && s.import.state !== 'running') break; await sleep(50); }
    assert.equal(s.import.state, 'error');
    assert.ok(s.import.error.code);
    assert.equal(s.import.locked, true);
    // the merchant takes the password off and presses Check again: the plan reads the store, Import runs it again
    locked.unlock();
    const p2 = await (await get('plan?fresh=1', tok(LOCKED))).json();
    assert.equal(p2.locked, false);
    assert.ok(p2.total > 0);
    const r = await post('import', tok(LOCKED));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).started, true);
    for (let i = 0; i < 100; i++) { s = await (await get('status', tok(LOCKED))).json(); if (s.import.state === 'done') break; await sleep(150); }
    assert.equal(s.import.state, 'done');
    assert.equal(s.import.locked, undefined);
    assert.ok(s.import.done > 0);
  });

  test('Build with the types the merchant ticked: only those are imported, and shown', async () => {
    F.shop(SCOPED).subscription = F.activeSub({ name: 'Pro' });
    let r = await post('build', tok(SCOPED), { types: ['products', 'nope'] });
    assert.equal(r.status, 400, 'an unknown type is refused');
    r = await post('build', tok(SCOPED), { types: ['products', 'policies'] });
    assert.equal(r.status, 200);
    let s;
    for (let i = 0; i < 100; i++) { s = await (await get('status', tok(SCOPED))).json(); if (s.import?.state === 'done') break; await sleep(150); }
    assert.equal(s.import.state, 'done');
    assert.deepEqual(s.picked, ['products', 'policies']);
    assert.deepEqual(Object.keys(s.import.kinds).sort(), ['policy', 'product'], JSON.stringify(s.import.kinds));
    assert.deepEqual(s.import.only.sort(), ['policy', 'product']);
    assert.deepEqual(s.types.map((t) => t.type), ['products', 'collections', 'pages', 'blog', 'policies']);
    const T = S.kb.studio.trials.get(s.bot.id);
    assert.ok(!(T.rows || []).some((x) => (x.tags || []).includes('page:faq')), 'the FAQ page was not imported');
  });
});

describe('Shopify app: the import reads the Admin API; the bot stays private until the store opens', () => {
  let F, store, locked, S;
  const SHOP = 'admin-test.myshopify.com', OLD = 'revoked-test.myshopify.com';
  const ALL = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies,read_inventory';
  const tok = (shop = SHOP) => signSessionToken({ shop, clientId: CID, secret: SECRET });
  const get = (p, token) => S.api(`/api/shopify/${p}`, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': nextIp() } });
  const post = (p, token, body = {}) => S.api(`/api/shopify/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': nextIp() }, body: JSON.stringify(body) });
  const ask = (botId, question) => S.api(`/v1/bots/${botId}/web`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ question }) });
  const storeFiles = (botId) => [...S.kd.files.values()].filter((f) => f.filename.startsWith(`knowbot/trials/${botId}/site/`));
  async function waitImport(shop = SHOP) {
    let s;
    for (let i = 0; i < 300; i++) { s = await (await get('status', tok(shop))).json(); if (s.import && s.import.state !== 'running') break; await sleep(50); }
    return s;
  }
  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    store = await fakeShop();
    // the storefront has its password on: anything read from it would be the password page
    locked = await new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        if (u.pathname === '/password') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><html><body class="template-password"><form method="post" action="/password"><input type="password" name="password"></form></body></html>'); }
        res.writeHead(302, { location: '/password' }); res.end();
      });
      srv.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${srv.address().port}`, hits: () => 0, close: () => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); } }));
    });
    S = await boot({ env: F.env(), studio: { kdAccount: { required: true, client: () => null, forget: () => {}, prime: () => {} }, storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0,
      shopifyStorefrontUrl: (host) => (host === 'lumen.example' ? locked.base : store.base) } });
    for (const [shop, domain] of [[SHOP, 'lumen.example'], [OLD, 'old.example']]) {
      const st = F.shop(shop);
      st.primaryDomain = domain; st.scope = ALL; st.subscription = F.activeSub({ name: 'Pro' });
    }
    // a product with one variant on sale and a photo: its card carries the photo, the price and the compare-at price
    const nimbus = F.shop(SHOP).content.products.find((p) => p.handle === 'nimbus-floor-lamp');
    nimbus.variants[0].compareAtPrice = '179.00';
    nimbus.featuredMedia = { alt: null, preview: { image: { url: 'https://cdn.example/nimbus.jpg?v=2', altText: null } } };
    F.shop(SHOP).pageSize = 2;          // pages and blog posts come two at a time: cursors are followed
    F.shop(SHOP).throttleOnce = true;   // the first content read is THROTTLED once
  });
  after(async () => { await S.close(); await store.close(); await locked.close(); await F.close(); });

  let botId, planTotal, plan;
  test('step 1 with the password on: counts from the Admin API (published items only), nothing locked, the store private', async () => {
    assert.equal((await post('session', tok())).status, 200);
    plan = await (await get('plan', tok())).json();
    assert.equal(plan.via, 'admin');
    assert.equal(plan.locked, false, 'the storefront password does not stop an Admin API import');
    assert.equal(plan.private, true);
    assert.deepEqual(plan.types.map((t) => [t.type, t.count]), [['products', 3], ['collections', 2], ['pages', 4], ['blog', 6], ['policies', 4]]);
    planTotal = plan.total;
    assert.equal(planTotal, 19);
  });

  test('Build while the password is on: everything is imported from the Admin API, and imported totals equal step 1\'s counts', async () => {
    const b = await post('build', tok());
    assert.equal(b.status, 200);
    botId = (await b.json()).bot.id;
    const s = await waitImport();
    assert.equal(s.import.state, 'done', JSON.stringify(s.import.error));
    assert.equal(s.import.via, 'admin');
    assert.equal(s.import.locked, undefined, 'no password banner');
    assert.deepEqual(Object.fromEntries(Object.entries(s.import.kinds).map(([k, v]) => [k, v.done])), { product: 3, collection: 2, page: 4, blog: 6, policy: 4 });
    // step 1 (per type) == imported (per type), and the totals agree
    for (const t of plan.types) assert.equal(t.kinds.reduce((n, k) => n + (s.import.kinds[k]?.done || 0), 0), t.count, t.type);
    assert.equal(s.import.done, planTotal);
    assert.equal(s.import.total, planTotal);
    assert.equal(s.import.products, 3, 'a product card per product');
    assert.equal(s.live.private, true, 'the app home says the bot is waiting for the store to open');
    const files = storeFiles(botId);
    assert.equal(files.length, planTotal);
    const lamp = files.find((f) => /\/product\/aurora-desk-lamp\.md$/.test(f.filename));
    assert.ok(lamp, files.map((f) => f.filename).join('\n'));
    assert.match(lamp.text, /^# Aurora Desk Lamp · https:\/\/lumen\.example\/products\/aurora-desk-lamp\n\nSource: https:\/\/lumen\.example\/products\/aurora-desk-lamp/, 'cites the storefront page');
    assert.match(lamp.text, /Aurora Desk Lamp Brass: 89\.00 USD, SKU SKU-BRASS, in stock/);
    assert.match(lamp.text, /Aurora Desk Lamp tags: lighting, desk/);
    assert.match(lamp.text, /Aurora Desk Lamp Black: none in stock/, 'stock with read_inventory');
    assert.match(lamp.text, /photo: Brass desk lamp on an oak desk/);
    assert.ok(lamp.tags.includes('src:store') && lamp.tags.includes('page:product'), 'the same tags as the website import');
    assert.ok(files.some((f) => /\/blog\/lighting-tip-6\.md$/.test(f.filename) && /https:\/\/lumen\.example\/blogs\/journal\/lighting-tip-6/.test(f.text)));
    assert.ok(files.some((f) => /\/policy\/refund-policy\.md$/.test(f.filename) && /https:\/\/lumen\.example\/policies\/refund-policy/.test(f.text)));
    assert.ok(files.some((f) => /\/collection\/lamps\.md$/.test(f.filename) && /- Nimbus Floor Lamp/.test(f.text)));
    const all = files.map((f) => f.text).join('\n');
    assert.doesNotMatch(all, /Secret Prototype|Draft launch|Unpublished draft/, 'unpublished items are never imported');
    // a collection only names the products the storefront sells: Collection.products also lists the unpublished,
    // archived and draft members ("The Hidden Snowboard", "The Archived Snowboard" on Shopify's sample store)
    const lampsCol = files.find((f) => /\/collection\/lamps\.md$/.test(f.filename));
    assert.match(lampsCol.text, /- Aurora Desk Lamp\n- Nimbus Floor Lamp/);
    assert.doesNotMatch(all, /Archived Lantern|Draft Halo/, 'archived and draft products are never imported or named');
    assert.ok(!files.some((f) => /archived-lantern|draft-halo/.test(f.filename)));
    assert.match(lamp.text, /Aurora Desk Lamp collections: Lamps/, 'a product says which collections it is in');
    assert.equal(F.shop(SHOP).throttled, 1, 'a THROTTLED answer was waited out and retried');
    const reads = F.calls.filter((x) => x.kind === 'admin' && x.shop === SHOP && /\bpages\(first: 50/.test(x.query));
    assert.ok(reads.length >= 2 && reads.some((x) => x.variables?.after != null), 'pages are read with cursors');
    assert.equal(locked.hits(), 0);
  });

  test('while the store is private: the public chat refuses and says nothing about the bot or the store', async () => {
    const r = await ask(botId, 'How much is the Aurora Desk Lamp?');
    assert.equal(r.status, 403);
    const text = await r.text();
    const j = JSON.parse(text);
    assert.equal(j.error.code, 'bot_private');
    assert.equal(j.error.message, 'Chat opens when the store opens.');
    assert.doesNotMatch(text, /Aurora|Lumen|lamp|\$|admin-test|lumen\.example/i, 'no content, product or store name leaks');
    // the other public doors to this bot: the API with a site key, AI agents, the Homepage search key
    const agent = await S.api(`/v1/bots/${botId}/ask?q=${encodeURIComponent('lamp price')}`, { headers: { 'x-forwarded-for': nextIp() } });
    assert.ok(agent.status >= 400, `agents refused (${agent.status})`);
    assert.doesNotMatch(await agent.text(), /Aurora|Lumen/);
    const site = await S.api(`/api/site/${botId}`, { headers: { 'x-forwarded-for': nextIp() } });
    assert.ok(site.status >= 400, `Homepage search refused (${site.status})`);
    // voice mode from the chat bubble's mic (no key, as the theme embed has none): the same neutral line, nothing else
    const v = await voiceStart(S.base, botId);
    assert.equal(v.opened, true, 'the socket opens so voice mode can say why');
    assert.equal(v.ready, null, 'no voice session while the store is private');
    assert.deepEqual([v.error?.code, v.error?.message], ['bot_private', 'Chat opens when the store opens.']);
    assert.doesNotMatch(v.raw.join('\n'), /Aurora|Lumen|lamp|admin-test|lumen\.example|kb_trial_/i, 'no content, store name or key leaks');
  });

  test('while the store is private: the chat bubble still gets its look and switches, and nothing else', async () => {
    const r = await S.api(`/v1/channels/${botId}`, { headers: { 'x-forwarded-for': nextIp() } });
    assert.equal(r.status, 200, 'the password-protected store\'s own chat bubble can read its look');
    const text = await r.text();
    const j = JSON.parse(text);
    assert.equal(j.private, true);
    assert.deepEqual(Object.keys(j).sort(), ['bot', 'look', 'private', 'website']);
    assert.equal(j.channels, undefined, 'no channels, webhooks or endpoints while private');
    assert.doesNotMatch(text, /Aurora|lamp|admin-test|kb_trial_|\/chat"|webhook/i, 'no content, endpoint or key leaks');
    // the chat itself still refuses
    assert.equal((await ask(botId, 'How much is the Aurora Desk Lamp?')).status, 403);
  });

  test('while the store is private: the theme editor preview (the app metafield\'s preview key) answers; nobody else does', async () => {
    const key = F.shop(SHOP).metafields['knowbot.preview_key'];
    assert.match(String(key), /^[A-Za-z0-9_-]{24}$/, 'the preview key is written to the app metafield with the bot id');
    const askWith = (h, q = '') => S.api(`/v1/bots/${botId}/web${q}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp(), ...h }, body: JSON.stringify({ question: 'How much is the Aurora Desk Lamp?' }) });
    const ok = await askWith({ 'x-knowbot-preview': key });
    assert.equal(ok.status, 200, 'the preview answers');
    assert.equal(typeof (await ok.json()).answer, 'string');
    assert.equal((await askWith({}, `?kbp=${key}`)).status, 200, 'the key in the query (a WebSocket has no headers)');
    // a wrong key, another bot's key or none: the public refusal, unchanged
    assert.equal((await askWith({ 'x-knowbot-preview': key.slice(0, -2) + (key.endsWith('AA') ? 'BB' : 'AA') })).status, 403);
    assert.equal((await askWith({ 'x-knowbot-preview': 'x'.repeat(24) })).status, 403);
    assert.equal((await askWith({})).status, 403);
    // the homepage search page, in the preview only
    const site = (h) => S.api(`/api/site/${botId}`, { headers: { 'x-forwarded-for': nextIp(), ...h } });
    assert.equal((await site({ 'x-knowbot-preview': key })).status, 200);
    assert.ok((await site({})).status >= 400);
    // the key rotates every 2 days and the previous one is still taken, so a key works for at most 4 days (the hourly
    // sweep writes the new key to the metafield); checked on the server's own clock, without touching the store
    const DAY_MS = 86400000;
    try {
      S.clock.skew = 2 * DAY_MS;
      assert.equal(S.kb.studio.previewOk(botId, key), true, 'the previous period\'s key still works');
      S.clock.skew = 4 * DAY_MS + 60000;
      assert.equal(S.kb.studio.previewOk(botId, key), false, 'a key older than two periods is refused');
    } finally { S.clock.skew = 0; }
    assert.equal(S.kb.studio.previewOk(botId, key), true);
  });

  test('Try your bot works while the store is private, and needs the Shopify session', async () => {
    assert.equal((await post('try', null, { question: 'How much is the Aurora Desk Lamp?' })).status, 401);
    assert.equal((await post('try', signSessionToken({ shop: SHOP, clientId: CID, secret: 'wrong' }), { question: 'x' })).status, 401);
    assert.equal((await post('try', tok(), { question: '' })).status, 400);
    const r = await post('try', tok(), { question: 'How much is the Aurora Desk Lamp?' });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(typeof j.answer, 'string');
    assert.ok(Array.isArray(j.citations));
    // another shop's session cannot ask this bot
    assert.equal((await post('try', tok('nobot-test.myshopify.com'), { question: 'hi' })).status, 404);
  });

  test('the store opens: the bot goes live by itself (the 5-minute check, or a visitor\'s request on stale state)', async () => {
    F.shop(SHOP).password = false;
    // a visitor's request while the state is fresh still refuses; once it is stale, the store is read again first
    assert.equal((await ask(botId, 'How much is the Aurora Desk Lamp?')).status, 403);
    S.clock.skew = 6 * 60000;
    const r = await ask(botId, 'How much is the Aurora Desk Lamp?');
    assert.equal(r.status, 200, await r.clone().text());
    // voice from the storefront's chat bubble: a Shopify app bot needs no key on the page (the theme embed carries none)
    const v = await voiceStart(S.base, botId);
    assert.equal(v.error, null, JSON.stringify(v.msgs).slice(0, 300));
    assert.equal(v.ready?.bot?.id, botId);
    assert.doesNotMatch(v.raw.join('\n'), /kb_trial_|kb_live_/, 'no key is ever sent to the page');
    S.clock.skew = 0;
    const s = await (await get('status', tok())).json();
    assert.equal(s.live.private, false, 'Live in the app home');
    // the password back on: the sweep makes it private again within one pass (the sweep reads only private shops, so
    // the app open reads it here)
    F.shop(SHOP).password = true;
    await post('session', tok());
    assert.equal((await ask(botId, 'Hi')).status, 403);
    F.shop(SHOP).password = false;
    S.clock.skew = 2 * 60000; // past the one-minute refresh guard, inside the 5-minute freshness
    const sw = await S.kb.studio.shopify.privateSweep();
    S.clock.skew = 0;
    assert.deepEqual(sw, { checked: 1, opened: 1 });
    assert.equal((await ask(botId, 'Hi')).status, 200);
  });

  test('product cards come with answers on every surface: the chat bubble, Try your bot, the Studio; photo, price, compare-at, currency', async () => {
    const want = { url: 'https://lumen.example/products/nimbus-floor-lamp', title: 'Nimbus Floor Lamp', price: 149, compareAt: 179, currency: 'USD', availability: 'in stock', image: 'https://cdn.example/nimbus.jpg?v=2' };
    const Q = 'How much is the Nimbus Floor Lamp?';
    // the store's chat bubble (lib/widget.js asks /web for Markdown, streamed or not)
    let web;
    for (let i = 0; i < 200; i++) { // the files are still being learned right after the import
      web = await (await S.api(`/v1/bots/${botId}/web`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ question: Q, format: 'markdown' }) })).json();
      if (!web.refused) break;
      await sleep(50);
    }
    assert.equal(web.refused, false, web.answer);
    assert.deepEqual(web.products?.[0], want, JSON.stringify(web.products));
    assert.ok(web.citations.some((c) => c.url === want.url), 'the answer cites the product page the card opens');
    // the app home's Try your bot
    const tryA = await (await post('try', tok(), { question: Q })).json();
    assert.deepEqual(tryA.products?.[0], want, JSON.stringify(tryA.products));
    // the Studio (Set up's "Try the chat bubble" asks the Studio's own /ask)
    const restore = new URL((await (await post('studio', tok())).json()).studioUrl);
    const t = await (await S.api(`/api/studio/trials/${botId}/restore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ k: restore.searchParams.get('k') }) })).json();
    const sse = await (await S.api(`/api/studio/trials/${botId}/ask`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t.token}` }, body: JSON.stringify({ question: Q, as: 'customer' }) })).text();
    const final = JSON.parse(/event: final\ndata: (.*)/.exec(sse)?.[1] || 'null');
    assert.deepEqual(final?.products?.[0], want, JSON.stringify(final?.products));
    // after a restart the cards come from the stored product index (knowDrive), not from memory
    const T = S.kb.studio.trials.get(botId);
    T.storeProducts = null; T.storeProductsLoading = null;
    const again = await (await post('try', tok(), { question: Q })).json();
    assert.deepEqual(again.products?.[0], want, JSON.stringify(again.products));
  });

  test('Import again re-reads the Admin API and replaces changed and removed items', async () => {
    const st = F.shop(SHOP);
    st.content.products[0].descriptionHtml = '<p>Now with a USB-C port.</p>';
    st.content.pages = st.content.pages.filter((p) => p.handle !== 'contact');
    const r = await post('import', tok());
    assert.equal(r.status, 200);
    assert.equal((await r.json()).started, true);
    await sleep(50);
    const s = await waitImport();
    assert.equal(s.import.state, 'done');
    assert.equal(s.import.kinds.page.done, 3);
    let files = storeFiles(botId);
    for (let i = 0; i < 100 && files.length !== planTotal - 1; i++) { await sleep(50); files = storeFiles(botId); }
    assert.equal(files.length, planTotal - 1, 'the earlier import\'s files were replaced, not added to');
    const lamps = files.filter((f) => /aurora-desk-lamp/.test(f.filename));
    assert.equal(lamps.length, 1);
    assert.match(lamps[0].text, /USB-C/);
    assert.ok(!files.some((f) => /\/page\/contact\.md$/.test(f.filename)), 'the removed page is gone');
  });

  test('the theme embed\'s bot id: a lost or failed metafield is written again when the app home opens', async () => {
    const st = F.shop(SHOP);
    const want = st.metafields['knowbot.bot_id'];
    assert.ok(want, 'a bot is linked');
    delete st.metafields['knowbot.bot_id'];
    // a store that refuses the first write: the app home says so, and the next status writes it again
    st.refuseMetafields = true;
    let r = await post('build', tok()); // linking the bot again writes the settings; this time the store refuses
    assert.equal(r.status, 200);
    r = await get('status', tok());
    let s = await r.json();
    assert.equal(s.embed.linked, false);
    assert.match(s.embed.linkError, /could not save its settings/);
    st.refuseMetafields = false;
    r = await get('status', tok());
    s = await r.json();
    assert.equal(st.metafields['knowbot.bot_id'], want, 'written again');
    assert.equal(s.embed.linked, true);
    assert.equal(s.embed.linkError, null);
  });

  test('a reinstall whose uninstall webhook never arrived: opening the app home puts the metafields and pixel back', async () => {
    const st = F.shop(SHOP);
    const want = st.metafields['knowbot.bot_id'];
    assert.ok(want && st.pixel, 'linked, with a pixel');
    // Shopify removed the app's data on uninstall; the record still says both are there (no webhook came)
    st.metafields = {}; st.pixel = null;
    let r = await get('status', tok());
    assert.equal(st.metafields['knowbot.bot_id'], undefined, 'status alone trusts its recent check');
    r = await post('session', tok());
    assert.equal(r.status, 200);
    assert.equal(st.metafields['knowbot.bot_id'], want, 'written again on the app home\'s session');
    assert.ok(st.pixel, 'pixel created again');
    const s = await (await get('status', tok())).json();
    assert.equal(s.embed.linked, true);
  });

  test('a plan change is shown as the merchant chose it: right away, or a downgrade waiting for the next billing cycle', async () => {
    const st = F.shop(SHOP);
    const keep = { sub: st.subscription, admin: st.adminSubs };
    const cycleEnd = new Date(Date.now() + 20 * 86400000).toISOString();
    const item = (handle, description, amount) => ({ handle, description, price: { __typename: 'FlatRatePrice', amount: String(amount), currency: 'USD' } });
    const adminSub = (name, amount) => ({ id: 'gid://shopify/AppSubscription/9', name, status: 'ACTIVE', trialDays: 0, createdAt: new Date(Date.now() - 40 * 86400000).toISOString(), currentPeriodEnd: cycleEnd, test: true,
      lineItems: [{ plan: { pricingDetails: { __typename: 'AppRecurringPricing', interval: 'EVERY_30_DAYS', price: { amount: String(amount), currencyCode: 'USD' } } } }] });
    try {
      // a change that takes effect at once (a reinstall, an upgrade): the Admin API's plan name, the contract's price,
      // even where the store is charged nothing (a development store shows $0 in the Admin API)
      st.subscription = { billingPeriod: 'MONTHLY', cancelAtEndOfCycle: false, trialEndsAt: null, currentBillingCycle: { startTime: new Date().toISOString(), endTime: cycleEnd }, items: [item('business-monthly', 'KnowBot', 299)], pendingUpdate: null };
      st.adminSubs = [adminSub('Business', 0)];
      let s = await (await post('session', tok())).json();
      assert.equal(s.plan.name, 'Business');
      assert.deepEqual(s.plan.price, { amount: 299, currency: 'USD', interval: 'month' });
      assert.equal(s.plan.pending, null);
      // Enterprise → Business monthly: a downgrade waits for the end of the cycle. The Partner API keeps billing
      // Enterprise (pendingUpdate: Business); the Admin API already shows Business
      st.subscription = { ...st.subscription, items: [item('enterprise', 'Enterprise', 999)], pendingUpdate: { billingPeriod: 'MONTHLY', items: [item('business-monthly', 'Business monthly', 299)] } };
      st.adminSubs = [adminSub('Business', 299)];
      s = await (await post('session', tok())).json();
      assert.equal(s.plan.name, 'Enterprise', 'the plan billed now');
      assert.deepEqual(s.plan.price, { amount: 999, currency: 'USD', interval: 'month' });
      assert.deepEqual(s.plan.pending, { name: 'Business', price: { amount: 299, currency: 'USD', interval: 'month' }, interval: 'month', at: cycleEnd });
      const g = await (await get('status', tok())).json();
      assert.equal(g.plan.pending.name, 'Business', 'kept for every status read');
    } finally { st.subscription = keep.sub; st.adminSubs = keep.admin; await post('session', tok()); }
  });

  test('ticked types are honoured by the Admin API import', async () => {
    const r = await post('import', tok(), { types: ['products', 'policies'] });
    assert.equal(r.status, 200);
    await sleep(50);
    const s = await waitImport();
    assert.equal(s.import.state, 'done');
    assert.deepEqual(Object.keys(s.import.kinds).sort(), ['policy', 'product']);
    let files = storeFiles(botId);
    for (let i = 0; i < 100 && files.length !== 7; i++) { await sleep(50); files = storeFiles(botId); }
    assert.deepEqual([...new Set(files.map((f) => f.filename.split('/').at(-2)))].sort(), ['policy', 'product']);
    assert.equal(files.length, 7);
  });

  test('a scope the store refuses (an old install): the import falls back to the storefront', async () => {
    assert.equal((await post('session', tok(OLD))).status, 200);   // the token says the read scopes were granted…
    F.shop(OLD).scope = 'write_pixels,read_customer_events';      // …but Shopify refuses them now
    assert.equal((await post('build', tok(OLD))).status, 200);
    const s = await waitImport(OLD);
    assert.equal(s.import.state, 'done', JSON.stringify(s.import.error));
    assert.ok(s.import.kinds.product.done >= 2, JSON.stringify(s.import.kinds));
    assert.ok(store.hits.get('/products.json') > 0, 'the storefront was read');
    const files = storeFiles(s.bot.id);
    assert.ok(files.some((f) => /trail-pro/.test(f.filename)), 'the storefront\'s products');
  });
});

describe('Shopify app: a first Build (no app open before it) imports with the store\'s primary domain and currency', () => {
  let F, store, S;
  const SHOP = 'first-build.myshopify.com';
  const tok = () => signSessionToken({ shop: SHOP, clientId: CID, secret: SECRET });
  const call = (p, method = 'POST') => S.api(`/api/shopify/${p}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${tok()}`, 'x-forwarded-for': nextIp() }, ...(method === 'POST' ? { body: '{}' } : {}) });
  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    store = await fakeShop();
    S = await boot({ env: F.env(), studio: { kdAccount: { required: true, client: () => null, forget: () => {}, prime: () => {} }, storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0,
      shopifyStorefrontUrl: () => store.base } });
    const st = F.shop(SHOP);
    st.primaryDomain = 'snow.example'; st.currency = 'CAD'; st.password = false;
    st.scope = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies'; st.subscription = F.activeSub({ name: 'Pro' });
  });
  after(async () => { await S.close(); await store.close(); await F.close(); });

  test('Build straight away: files cite https://<primary domain>/…, prices and cards carry the currency', async () => {
    const b = await call('build');
    assert.equal(b.status, 200);
    const botId = (await b.json()).bot.id;
    let s;
    for (let i = 0; i < 300; i++) { s = await (await call('status', 'GET')).json(); if (s.import && s.import.state !== 'running') break; await sleep(50); }
    assert.equal(s.import.state, 'done', JSON.stringify(s.import.error));
    const lamp = [...S.kd.files.values()].find((f) => f.filename.startsWith(`knowbot/trials/${botId}/site/`) && /\/product\/aurora-desk-lamp\.md$/.test(f.filename));
    assert.ok(lamp);
    assert.match(lamp.text, /^# Aurora Desk Lamp · https:\/\/snow\.example\/products\/aurora-desk-lamp/, 'the primary domain, not the myshopify address');
    assert.match(lamp.text, /Aurora Desk Lamp price: 79\.00 CAD to 89\.00 CAD/);
    let a;
    for (let i = 0; i < 200; i++) { // the files are still being learned right after the import
      a = await (await S.api(`/v1/bots/${botId}/web`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ question: 'How much is the Aurora Desk Lamp?', format: 'markdown' }) })).json();
      if (!a.refused) break;
      await sleep(50);
    }
    assert.equal(a.refused, false, a.answer);
    const card = a.products?.find((p) => /aurora-desk-lamp/.test(p.url));
    assert.ok(card, JSON.stringify(a.products));
    assert.equal(card.url, 'https://snow.example/products/aurora-desk-lamp');
    assert.equal(card.currency, 'CAD');
    assert.equal(card.image, 'https://cdn.example/aurora.jpg');
  });
});

test('the plan on offer: the default, an override, and a malformed override', async () => {
  const { planOfferOf } = await import('../shopify.mjs');
  assert.deepEqual(planOfferOf({}), { name: 'KnowBot', currency: 'USD', monthly: 649, yearly: 6490, trialDays: 30 });
  assert.deepEqual(planOfferOf({ KNOWBOT_SHOPIFY_PLAN: '{"name":"Pro","currency":"CAD","monthly":699,"trialDays":14}' }), { name: 'Pro', currency: 'CAD', monthly: 699, yearly: null, trialDays: 14 });
  assert.equal(planOfferOf({ KNOWBOT_SHOPIFY_PLAN: 'not json' }).monthly, 649);
});

describe('the Studio files the app home reuses ship in the container image', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  test('every served file is copied by cloudflare/Dockerfile, and what each imports is served too', () => {
    const docker = fs.readFileSync(path.join(root, 'cloudflare', 'Dockerfile'), 'utf8');
    const copied = new Set(docker.split('\n').filter((l) => /^COPY\s/.test(l)).flatMap((l) => l.trim().split(/\s+/).slice(1, -1)));
    for (const f of Object.keys(STATS_FILES)) {
      assert.ok(copied.has(`studio/${f}`) || copied.has('studio'), `studio/${f} is served (STATS_FILES) but not copied into the image`);
      assert.ok(fs.existsSync(path.join(root, 'studio', f)), `studio/${f} exists`);
      if (f.endsWith('.js')) {
        const src = fs.readFileSync(path.join(root, 'studio', f), 'utf8');
        for (const [, dep] of src.matchAll(/(?:from\s*|import\(\s*|new URL\(\s*)'\.\/([^'?]+)[^']*'/g)) assert.ok(Object.hasOwn(STATS_FILES, dep), `studio/${f} loads ./${dep}, which is not served`);
      }
    }
  });
});

