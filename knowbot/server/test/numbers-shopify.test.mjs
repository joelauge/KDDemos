// KnowBot numbers billed by Shopify (server/numbers.mjs, server/appevents.mjs): a bot made by the Shopify app gets its
// number with the "KnowBot + Phone" plan (usage meters, no free trial), never through Stripe. The number, call minutes
// and text segments are sent to Shopify as App Events usage events; a monthly spending limit stands in for credit.
// Fakes only: fake Shopify (Partner API, App Events), fake number provider, fake knowDrive and model.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { phonePlanOf, planStateOf } from '../shopify.mjs';
import { createAppEvents, eventValue, phoneMetersOf, DEFAULT_METERS } from '../appevents.mjs';
import { LIMIT_DEFAULT_CENTS } from '../numbers.mjs';
import { startFakeShopify, signSessionToken } from './fake-shopify.mjs';
import { startFakeTwilio } from './fake-twilio.mjs';
import { boot, client, fakeShop, sleep, nextIp, useFakeSpeed, FAST_SPEED } from './trials-helpers.mjs';

delete process.env.KNOWDRIVE_API_KEY;
useFakeSpeed(FAST_SPEED);
const CID = 'test-client-id', SECRET = 'test-client-secret';
const DAY = 86400000;

describe('Shopify phone plan: pure helpers', () => {
  test('the phone plan is the one with the meters; billing only in a paid cycle; prices per unit in cents', () => {
    const now = Date.now();
    const sub = (o = {}) => ({ billingPeriod: 'MONTHLY', trialEndsAt: null, currentBillingCycle: { startTime: new Date(now - DAY).toISOString(), endTime: new Date(now + 29 * DAY).toISOString() },
      items: [{ handle: 'knowbot-phone' }, { handle: 'phone_number', price: { amount: '11.38' } }, { handle: 'call_minute', price: { amount: '0.0102' } }, { handle: 'text_segment', price: { tiers: [{ amountPerUnit: '0.01' }] } }], ...o });
    const p = phonePlanOf(sub(), DEFAULT_METERS, { nowMs: now });
    assert.equal(p.metered, true); assert.equal(p.billing, true);
    assert.deepEqual(p.rates, { numberCents: 1138, minuteCents: 1.02, textCents: 1 });
    assert.equal(phonePlanOf(sub({ trialEndsAt: new Date(now + DAY).toISOString(), currentBillingCycle: null }), DEFAULT_METERS, { nowMs: now }).billing, false, 'a free trial bills no usage');
    assert.equal(phonePlanOf(sub({ items: [{ handle: 'pro' }] }), DEFAULT_METERS, { nowMs: now }), null, 'a plan without meters');
    assert.equal(planStateOf(sub(), { nowMs: now }).phone.metered, true);
    assert.equal(planStateOf(null).phone, null);
    assert.deepEqual(phoneMetersOf({ KNOWBOT_SHOPIFY_METER_TEXT: 'sms_segment', KNOWBOT_SHOPIFY_METER_MINUTE: 'Bad Handle!' }), { number: 'phone_number', minute: 'call_minute', text: 'sms_segment' });
  });
  test('event values: whole units as numbers, fractions as strings with 6 decimals, zero refused', () => {
    assert.equal(eventValue(3), 3);
    assert.equal(eventValue(1.5), '1.5');
    assert.equal(eventValue(0.12345678), '0.123457');
    assert.equal(eventValue(0), null);
    assert.equal(eventValue('x'), null);
  });
});

describe('Shopify phone plan: App Events client', () => {
  let F;
  before(async () => { F = await startFakeShopify({ clientId: CID, clientSecret: SECRET }); });
  after(async () => { await F.close(); });
  test('a token, then the event; a 503 asks for a retry; the same key is taken once', async () => {
    const ev = createAppEvents({ env: F.env() });
    assert.equal(ev.on, true);
    const e = { shopId: 'gid://shopify/Shop/1', handle: 'text_segment', value: 2, key: 'kb-test-1' };
    assert.deepEqual(await ev.send(e), { ok: true });
    assert.deepEqual(await ev.send(e), { ok: true });
    assert.equal(F.events.filter((x) => x.idempotency_key === 'kb-test-1').length, 1, 'idempotent');
    assert.equal(F.events[0].shop_id, 'gid://shopify/Shop/1');
    assert.deepEqual(F.events[0].attributes, { value: 2 });
    F.knobs.eventsFailNext = 1;
    const r = await ev.send({ ...e, key: 'kb-test-2' });
    assert.equal(r.ok, false); assert.equal(r.retry, true);
    assert.equal((await ev.send({ ...e, shopId: 'not-a-gid', key: 'kb-test-3' })).code, 'bad_event');
    assert.equal(F.calls.filter((x) => x.kind === 'events-token').length, 1, 'the token is reused');
    assert.equal(createAppEvents({ env: {} }).on, false);
    assert.equal(createAppEvents({ env: { KNOWBOT_SHOPIFY_CLIENT_ID: 'app', KNOWBOT_SHOPIFY_CLIENT_SECRET: 'secret' } }).on, false, 'the app\'s own credentials never turn phone numbers on');
  });
});

describe('Shopify phone plan on the KnowBot server (fake Shopify, fake provider)', () => {
  let F, tw, store, S, c, t, botId;
  const SHOP = 'phone-test.myshopify.com';
  const tok = () => signSessionToken({ shop: SHOP, clientId: CID, secret: SECRET });
  const post = (p, body = {}) => S.api(`/api/shopify/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok()}`, 'x-forwarded-for': nextIp() }, body: JSON.stringify(body) });
  const num = (p = '', method = 'GET', body) => S.api(`/api/studio/trials/${t.trialId}/number${p}`, { method,
    headers: { authorization: `Bearer ${t.token}`, 'x-forwarded-for': nextIp(), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  // the same routes from the Shopify app home, behind the session token (server/shopify.mjs /api/shopify/number/*)
  const home = (p = '', method = 'GET', body) => S.api(`/api/shopify/number${p}`, { method,
    headers: { authorization: `Bearer ${tok()}`, 'x-forwarded-for': nextIp(), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = async (r, status = 200) => { const x = await r.json(); assert.equal(r.status, status, JSON.stringify(x)); return x; };
  const evs = (handle) => F.events.filter((e) => e.event_handle === handle);
  const meter = () => S.kb.studio.numbers.meterFor({ kind: 'trial', id: botId, flags: { number: true } });

  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    tw = await startFakeTwilio();
    store = await fakeShop();
    // no payment keys at all: a Shopify-billed number never needs Stripe
    S = await boot({ env: F.env({ KNOWBOT_SITE_URL: 'https://studio.example.test', TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tw-secret', TWILIO_API_BASE_URL: tw.url, TWILIO_PRICING_BASE_URL: tw.url, GEMINI_API_KEY: 'fake-gemini' }),
      studio: { storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0, shopifyStorefrontUrl: () => store.base } });
    c = client(S);
    F.shop(SHOP).subscription = F.activeSub({ trialDays: 14, name: 'KnowBot' });
    assert.equal((await post('session')).status, 200);
    const b = await j(await post('build'));
    botId = b.bot.id;
    const u = new URL(b.studioUrl);
    const r = await j(await S.api(`/api/studio/trials/${botId}/restore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ k: u.searchParams.get('k') }) }));
    t = { trialId: r.trialId, token: r.token };
  });
  after(async () => { await S.close(); await store.close(); await tw.close(); await F.close(); });

  test('on the free trial: the Studio offers the phone plan (skip the trial), Stripe checkout and top-ups are refused', async () => {
    const st = await j(await num());
    assert.equal(st.enabled, true);
    assert.equal(st.via, 'shopify');
    assert.equal(st.shopify.ready, false);
    assert.equal(st.shopify.reason, 'trial');
    assert.match(st.shopify.message, /no free trial/);
    assert.match(st.shopify.planUrl, /\/charges\/knowbot\/pricing_plans$/);
    assert.equal(st.publishableKey, undefined, 'no payment form');
    const a = await j(await num('/activate', 'POST', { phoneNumber: '+14155550100' }), 402);
    assert.equal(a.error.code, 'phone_plan_required');
    assert.equal((await j(await num('/checkout', 'POST', { phoneNumber: '+14155550100', pack: 1000 }), 409)).error.code, 'billed_by_shopify');
    assert.equal((await j(await num('/topup', 'POST', { pack: 1000 }), 409)).error.code, 'billed_by_shopify');
    const home = await j(await post('session'));
    assert.equal(home.phone.reason, 'trial', 'the app home shows it too');
    assert.equal(F.events.length, 0);
  });

  test('a yearly plan is told it needs the monthly phone plan', async () => {
    F.shop(SHOP).subscription = { ...F.activeSub({ name: 'KnowBot' }), billingPeriod: 'ANNUAL' };
    await j(await post('session'));
    assert.equal((await j(await num())).shopify.reason, 'yearly');
  });

  test('on the phone plan: the number is added at once and its month is billed as one usage event', async () => {
    F.shop(SHOP).subscription = F.phoneSub();
    await j(await post('session'));
    const st = await j(await num());
    assert.equal(st.shopify.ready, true);
    assert.equal(st.quote.monthlyCents, 1138, 'the plan\'s own number price');
    assert.equal(st.quote.rates.minuteCents, 1.02);
    const found = await j(await num('/search?areaCode=415'));
    assert.equal(found.quote.via, 'shopify');
    const pick = found.numbers[0];
    const r = await j(await num('/activate', 'POST', { phoneNumber: pick.phoneNumber, locality: pick.locality, region: pick.region }));
    assert.equal(r.state.state, 'active');
    assert.equal(r.state.via, 'shopify');
    assert.equal(r.state.phoneNumber, pick.phoneNumber);
    assert.equal(r.state.limitCents, LIMIT_DEFAULT_CENTS / 1, 'the default limit');
    assert.ok([...tw.owned.values()].some((n) => n.phone_number === pick.phoneNumber), 'bought from the provider');
    const month = evs('phone_number');
    assert.equal(month.length, 1);
    assert.equal(month[0].shop_id, F.shop(SHOP).id);
    assert.deepEqual(month[0].attributes, { value: 1 });
    assert.equal((await j(await num('/activate', 'POST', { phoneNumber: found.numbers[1].phoneNumber }), 409)).error.code, 'has_number');
    // reading the plan again in the same cycle bills nothing more
    await j(await post('session'));
    assert.equal(evs('phone_number').length, 1);
    const home = await j(await post('session'));
    assert.equal(home.phone.number.phoneNumber, pick.phoneNumber);
  });

  test('calls and texts are usage events; the spend counts toward the monthly limit, which stops them', async () => {
    const m = await meter();
    assert.ok(m.ok());
    assert.equal(m.secondsLeft(), Math.floor((5000 * 10000) / 10200) * 60);
    let s = await m.charge('call', 2, 'CA1');
    assert.equal(evs('call_minute').at(-1).attributes.value, 2);
    s = await m.charge('text', 3, 'sms');
    assert.equal(evs('text_segment').at(-1).attributes.value, 3);
    assert.equal(s.spentCents, Math.round((2 * 10200 + 3 * 10000) / 100) / 100);
    const keys = F.events.map((e) => e.idempotency_key);
    assert.equal(new Set(keys).size, keys.length, 'every event has its own key');
    assert.ok(keys.every((k) => k.length <= 64));
    // the limit: invalid values refused; at the limit the meter stops calls and texts
    assert.equal((await j(await num('/limit', 'PUT', { limitCents: 100 }), 400)).error.code, 'bad_request');
    const l = await j(await num('/limit', 'PUT', { limitCents: 500 }));
    assert.equal(l.state.limitCents, 500);
    s = await m.charge('call', 500, 'CA2');
    assert.equal(s.out, true);
    assert.equal(m.ok(), false);
    assert.equal(m.secondsLeft(), 0);
    await j(await num('/limit', 'PUT', { limitCents: 100000 }));
    assert.equal(m.ok(), true, 'raising the limit turns them back on');
  });

  test('an event Shopify could not take is kept and sent again (same key) on the next plan read', async () => {
    const m = await meter();
    F.knobs.eventsFailNext = 2; // the send and the immediate retry both fail
    const before = F.events.length;
    await m.charge('text', 1, 'sms');
    await sleep(30);
    const T = S.kb.studio.trials.get(botId);
    assert.equal(T.flags.number.pending.length, 1);
    const key = T.flags.number.pending[0].key;
    await j(await post('session'));
    assert.equal(T.flags.number.pending.length, 0);
    assert.ok(F.events.slice(before).some((e) => e.idempotency_key === key));
  });

  test('a new billing cycle bills the number again and starts the spend at zero', async () => {
    F.shop(SHOP).subscription = F.phoneSub({ cycleStart: Date.now() - 1000 });
    await j(await post('session'));
    assert.equal(evs('phone_number').length, 2);
    const st = await j(await num());
    assert.equal(st.number.spentCents, 0);
  });

  test('moving to a plan without the meters releases the number', async () => {
    const T = S.kb.studio.trials.get(botId);
    const sid = T.flags.number.sid;
    F.shop(SHOP).subscription = F.activeSub({ name: 'KnowBot' });
    await j(await post('session'));
    const st = await j(await num());
    assert.equal(st.number.state, 'cancelled');
    assert.match(st.number.note, /no longer includes phone numbers/);
    assert.ok(!tw.owned.has(sid), 'released at the provider');
    assert.equal(await meter(), null, 'no longer metered');
    assert.equal(st.shopify.reason, 'plan');
  });

  test('a switch to the phone plan that Shopify starts next cycle shows as scheduled, with its date', async () => {
    const sub = F.activeSub({ name: 'KnowBot' });
    F.shop(SHOP).subscription = { ...sub, pendingUpdate: { items: [{ handle: 'knowbot-phone' }, { handle: 'phone_number' }, { handle: 'call_minute' }, { handle: 'text_segment' }] } };
    const home = await j(await post('session'));
    assert.equal(home.phone.reason, 'switching');
    assert.match(home.phone.message, /scheduled/);
    assert.equal(home.phone.cycleEnd, new Date(Date.parse(sub.currentBillingCycle.endTime)).toISOString());
    F.shop(SHOP).subscription = F.phoneSub();
    assert.equal((await j(await post('session'))).phone.ready, true, 'ready once it starts');
  });

  test('the app home manages the number itself: its state, a search, adding it, its monthly limit; no checkout', async () => {
    const st = await j(await home());
    assert.equal(st.via, 'shopify');
    assert.equal(st.shopify.ready, true);
    const found = await j(await home('/search?areaCode=212'));
    const pick = found.numbers[0];
    const r = await j(await home('/activate', 'POST', { phoneNumber: pick.phoneNumber, locality: pick.locality, region: pick.region }));
    assert.equal(r.state.state, 'active');
    const l = await j(await home('/limit', 'PUT', { limitCents: 12000 }));
    assert.equal(l.state.limitCents, 12000);
    assert.equal((await j(await post('session'))).phone.number.phoneNumber, pick.phoneNumber, 'the checklist shows it');
    assert.equal((await j(await home('/checkout', 'POST', { pack: 1000 }), 404)).error.code, 'not_found', 'no Stripe from the app home');
    assert.equal((await home('', 'GET', undefined, )).status, 200);
    const other = await S.api('/api/shopify/number', { headers: { authorization: `Bearer ${signSessionToken({ shop: 'someone-else.myshopify.com', clientId: CID, secret: SECRET })}`, 'x-forwarded-for': nextIp() } });
    assert.equal(other.status, 404, 'a shop without a bot gets nothing');
    assert.equal((await S.api('/api/shopify/number')).status, 401);
  });

  test('no managed pricing contract on the Partner API: the plan the Admin API shows counts, and its phone plan opens numbers', async () => {
    const adminSub = (name, extra = []) => ({ id: 'gid://shopify/AppSubscription/9', name, status: 'ACTIVE', trialDays: 0, createdAt: new Date(Date.now() - 2 * DAY).toISOString(),
      currentPeriodEnd: new Date(Date.now() + 28 * DAY).toISOString(), test: true,
      lineItems: [{ plan: { pricingDetails: { __typename: 'AppRecurringPricing', interval: 'EVERY_30_DAYS', price: { amount: '0.0', currencyCode: 'USD' } } } }, ...extra] });
    F.shop(SHOP).subscription = null;
    const none = await j(await post('session'));
    assert.equal(none.plan.active, false);
    assert.match(none.planCheck, /Partner API: no subscription · Admin API: no subscription/, 'what each source reported, for support');
    F.shop(SHOP).adminSubs = [adminSub('KnowBot')];
    let home = await j(await post('session'));
    assert.equal(home.planCheck, null, 'shown only while no plan is seen');
    assert.equal(home.plan.active, true, 'never sent back to "Choose a plan"');
    assert.equal(home.phone.reason, 'plan', 'the KnowBot plan has no phone numbers');
    F.shop(SHOP).adminSubs = [adminSub('KnowBot + Phone')];
    home = await j(await post('session'));
    assert.equal(home.plan.active, true);
    assert.equal(home.phone.reason, 'ready', 'the phone plan, known by its name');
    F.shop(SHOP).adminSubs = [adminSub('Something', [{ plan: { pricingDetails: { __typename: 'AppUsagePricing', terms: 'Phone usage' } } }])];
    assert.equal((await j(await post('session'))).phone.reason, 'ready', 'or by its usage line item');
    F.shop(SHOP).adminSubs = [];
  });
});
