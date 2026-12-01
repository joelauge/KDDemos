// The KnowBot Shopify app (server/shopify.mjs and its Studio side in server/trials.mjs, server/billing.mjs,
// server/leads.mjs). Fakes only: a fake Shopify (server/test/fake-shopify.mjs), the fake knowDrive and a local
// Shopify-shaped storefront. Never calls Shopify.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { verifySessionToken, webhookHmacValid, planStateOf, planPageUrl, themeEditorUrl, normalizeShop, normalizeDomain, shopifyConfigOf } from '../shopify.mjs';
import { billingPublic, billingPaused } from '../billing.mjs';
import { startFakeShopify, signSessionToken, signWebhook } from './fake-shopify.mjs';
import { boot, client, fakeShop, sleep, nextIp, useFakeSpeed, FAST_SPEED, DAY } from './trials-helpers.mjs';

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
    assert.deepEqual(planStateOf(null), { active: false, status: 'none', name: null, interval: null, trialEndsAt: null, periodEnd: null, cancelAtEnd: false, source: 'partner' });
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
    const p = await (await c.json(t, '/billing/portal', 'POST', {})).json();
    assert.equal(p.url, 'https://admin.shopify.com/store/lumen-test/charges/knowbot/pricing_plans');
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

  test('app/uninstalled: unlinked, token revoked, paused at once; reinstalling links the same bot again', async () => {
    const r = await hook('app/uninstalled', { id: 1, myshopify_domain: SHOP });
    assert.equal(r.status, 200);
    const rec = JSON.parse(shopDoc().text);
    assert.ok(rec.uninstalledAt);
    assert.equal(rec.token, null);
    assert.equal(rec.botId, null);
    const T = await trialOf(botId);
    assert.ok(T.flags.shopify.unlinkedAt);
    assert.equal(studio().billingPaused(T.flags), true, 'stops answering now');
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
    S = await boot({ env: F.env(), studio: { kdAccount: { required: true, client: () => null, forget: () => {}, prime: () => {} },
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
});
