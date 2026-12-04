// "Check your bot against the questions shoppers ask most" (server/shopifyqs.mjs, routed by server/shopify.mjs under
// /api/shopify/questions*, its files written by server/trials.mjs). Fakes only: the fake Shopify, the fake knowDrive and
// the fake model (server/test/fake-llm.mjs draftReply). Never calls Shopify, a model provider or KnowDrive.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { onTopic, loadBank, tailorBank, groundDraft, placeholdersOf, pluralType, createQuestionsCheck, statusOf, plainAnswer, REFUSAL } from '../shopifyqs.mjs';
import { startFakeShopify, signSessionToken } from './fake-shopify.mjs';
import { boot, sleep, nextIp, useFakeSpeed, FAST_SPEED } from './trials-helpers.mjs';

delete process.env.KNOWDRIVE_API_KEY;
useFakeSpeed(FAST_SPEED);
const CID = 'test-client-id', SECRET = 'test-client-secret';

describe('the question bank', () => {
  test('100 questions, unique ids, 10 categories, each with a fill-in template; no em dashes', () => {
    const b = loadBank();
    const qs = b.categories.flatMap((c) => c.questions);
    assert.equal(qs.length, 100);
    assert.equal(new Set(qs.map((q) => q.id)).size, 100);
    assert.deepEqual(b.categories.map((c) => c.label), ['Orders & tracking', 'Shipping & delivery', 'Returns & exchanges', 'Payments & pricing', 'Discounts & gift cards', 'Products',
      'Stock & restocks', 'Account', 'International & customs', 'Contact & business info']);
    for (const q of qs) {
      assert.match(q.q, /\?$/, q.id);
      assert.ok(placeholdersOf(q.template).length >= 1, `${q.id}: a template is a fill-in, never a made-up policy`);
      assert.doesNotMatch(`${q.q} ${q.template} ${q.t || ''}`, /—/, q.id);
      assert.match(q.id, /^[a-z0-9-]+$/);
    }
  });
  test('templates assert nothing about the store outside their blanks (a lint of claim words)', () => {
    const CLAIM = /\d|[$€£%]|\b(?:days?|weeks?|months?|hours?|business|email|e-mail|link|free|refund(?:ed)? (?:of|within)|within|always|never|every|guarantee[sd]?|ups|fedex|dhl|usps|royal mail|canada post|confirmation|tracking|spam|account page|size guide|full refund|store credit|original payment)\b/i;
    for (const c of loadBank().categories) for (const q of c.questions) {
      const outside = q.template.replace(/\[[^\]]*\]/g, ' ');
      assert.doesNotMatch(outside, CLAIM, `${q.id}: "${outside.trim()}"`);
      assert.ok(outside.replace(/[^a-z]/gi, '').length <= 60, `${q.id}: mostly blank`);
    }
  });
  test('tailoring: the 2 to 3 biggest product types and the store name, marked tailored; unsafe values are left out', () => {
    const b = loadBank();
    const t = tailorBank(b, { store: 'Lumen Bikes', types: [{ type: 'Bikes', n: 9 }, { type: 'Helmet', n: 4 }, { type: 'Bell', n: 2 }, { type: 'Lock', n: 1 }] });
    assert.equal(t.length, 100);
    const tailored = t.filter((x) => x.tailored);
    assert.ok(tailored.some((x) => x.q === 'Do your helmets come with a warranty?' || x.q === 'Do your bikes come with a warranty?' || x.q === 'Do your bells come with a warranty?'));
    assert.ok(tailored.some((x) => x.q === 'How can I contact Lumen Bikes?'));
    assert.ok(!t.some((x) => /lock/i.test(x.q)), 'only the 3 biggest types');
    assert.ok(t.filter((x) => x.tailored).every((x) => x.generic !== x.q));
    const plain = tailorBank(b, { store: '<script>', types: [{ type: 'SKU-123/X', n: 5 }, { type: 'Default', n: 3 }] });
    assert.ok(!plain.some((x) => x.tailored), 'nothing unsafe goes into a question');
    assert.equal(pluralType('Snowboard'), 'snowboards'); assert.equal(pluralType('Jewelry'), 'jewelry'); assert.equal(pluralType('Battery'), 'batteries'); assert.equal(pluralType('Bikes'), 'bikes');
  });
});

describe('a drafted answer stays grounded', () => {
  const facts = [{ title: 'Shipping policy', text: 'We ship in 2 business days.' }, { title: 'FAQ', text: 'Yes, we ship to Canada for a flat $25 fee.' }];
  test('numbers, amounts, names, emails and links the passages never state become blanks', () => {
    const g = groundDraft('We ship in 3 business days with FedEx, and to Canada for a flat $25 fee. Questions: help@shop.example or https://shop.example/help. UPS is used for returns.', facts, { question: 'How long does shipping take?' });
    assert.doesNotMatch(g.text, /\b3\b|FedEx|UPS|help@|https:/);
    assert.match(g.text, /We ship in \[number\] business days with \[name\]/);
    assert.match(g.text, /\$25/, 'a stated amount stays');
    assert.ok(placeholdersOf(g.text).length >= 4, g.text);
  });
  test('a draft that is mostly not the passages\' words is not grounded (the template is used instead)', () => {
    assert.equal(groundDraft('Absolutely, every purchase includes complimentary lifetime concierge support worldwide.', facts).grounded, false);
    assert.equal(groundDraft('We ship in 2 business days.', facts).grounded, true);
    assert.equal(groundDraft('We ship in [number] business days.', facts).text, 'We ship in [number] business days.', 'blanks the model wrote are kept');
  });
  test('a draft with no blanks must be about the question', () => {
    assert.equal(onTopic('Which carrier do you ship with?', 'We ship in 2 business days.'), false);
    assert.equal(onTopic('How long does shipping take?', 'We ship in 2 business days.'), true);
    assert.equal(onTopic('Can I return sale items?', 'Returns are accepted within 30 days.'), false, 'says nothing about sale items');
    assert.equal(onTopic('Do your lamps come with a warranty?', 'Every lamp has a 2-year warranty.'), true);
  });
  test('blanks: square brackets, but not citations or Markdown links', () => {
    assert.deepEqual(placeholdersOf('See [Shipping](https://x.example) [2] and ship in [number] days to [country].'), ['[number]', '[country]']);
    assert.equal(plainAnswer('We ship in **2 days** [1]. See [Shipping](https://x.example).'), 'We ship in 2 days. See Shipping.');
  });
});

describe('the run (a job per shop): progress, resume after a restart, cancel, pacing, the cost guard', () => {
  /** A durable state store (stands in for the knowDrive doc) and a bot that answers some questions. */
  const mkState = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), put: async (d) => { m.set(d.shop, JSON.stringify(d)); }, del: async (k) => { m.delete(k); }, list: async () => [...m.keys()] }; };
  const mkBots = ({ delayMs = 5, known = /ship|return/i } = {}) => {
    const asked = [];
    let inflight = 0, peak = 0;
    return { asked, peak: () => peak,
      tryAnswer: async (id, q) => { asked.push({ q, at: Date.now() }); inflight++; peak = Math.max(peak, inflight); await sleep(delayMs); inflight--;
        return known.test(q) ? { refused: false, answer: `About that: ${q} [1]`, citations: [{ n: 1, title: 'Shipping policy', url: 'https://s.example/policies/shipping' }] } : { refused: true, answer: REFUSAL, citations: [] }; },
      factsFor: async () => [{ title: 'Shipping policy', text: 'We ship in 2 business days.', url: 'https://s.example/policies/shipping' }, { title: 'Gift cards', text: 'Gift cards can be bought on our gift card page.', url: null }],
      draftComplete: async (m) => JSON.stringify(/gift cards\?/.test(m[1].content) ? { answer: 'Gift cards can be bought on our gift card page.', facts: [2] } : { answer: 'We ship in 2 business days.', facts: [1] }),
      productTypes: async () => [{ type: 'Snowboard', n: 12 }, { type: 'Wax', n: 3 }],
      addAnswer: async () => ({ fileId: `f${Math.random()}` }), replaceAnswer: async (b, f) => ({ fileId: f }), removeAnswer: async () => ({ removed: true }) };
  };
  const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };

  test('runs every chosen question, shows progress as it goes, and records Answered / Not found', async () => {
    const st = mkState(), bots = mkBots({ delayMs: 3 });
    const qc = createQuestionsCheck({ state: st, bots, fail, opts: { paceMs: 0, saveMs: 10, concurrency: 3 } });
    await qc.setup('a.myshopify.com', { offCats: ['account'], off: ['ship-cost'], custom: ['Do you sell wax for snowboards?', '  '] });
    const s0 = await qc.start('a.myshopify.com', 'tr_x', { store: 'Snow Co' });
    assert.equal(s0.run.state, 'running');
    assert.equal(s0.run.total, 100 - 7 - 1 + 1, 'Account unticked (7), one question unticked, one of the merchant\'s own');
    let mid = null;
    for (let i = 0; i < 400 && !mid; i++) { const v = await qc.get('a.myshopify.com', { brief: true }); if (v.run.done > 0 && v.run.done < v.run.total) mid = v; await sleep(2); }
    assert.ok(mid, 'progress is visible while it runs');
    await qc.idle('a.myshopify.com');
    const v = await qc.get('a.myshopify.com');
    assert.equal(v.run.state, 'done');
    assert.equal(v.run.done, 93);
    assert.equal(v.run.answered + v.run.notFound, 93);
    assert.equal(v.summary.answered, v.run.answered);
    assert.ok(bots.peak() <= 3, `at most 3 at once (${bots.peak()})`);
    const warranty = v.items.find((x) => x.id === 'prod-warranty');
    assert.match(warranty.q, /^Do your (snowboards|waxes) come with a warranty\?$/);
    assert.equal(warranty.tailored, true);
    const ship = v.items.find((x) => x.id === 'ship-time');
    assert.equal(ship.status, 'answered'); assert.equal(ship.answer.sources[0].title, 'Shipping policy');
    const gift = v.items.find((x) => x.id === 'gift-card-buy');
    assert.equal(gift.status, 'not_found');
    assert.equal(gift.draft.template, false); assert.equal(gift.draft.text, 'Gift cards can be bought on our gift card page.'); assert.deepEqual(gift.draft.sources.map((s) => s.title), ['Gift cards']);
    const intl = v.items.find((x) => x.id === 'intl-time');
    assert.equal(intl.draft.template, true, 'a true line about shipping is no answer about international delivery: the template is used');
    assert.ok(v.items.some((x) => x.custom && x.q === 'Do you sell wax for snowboards?'));
    assert.ok(!v.items.some((x) => x.category === 'account'));
  });

  test('a restart in the middle: the next server resumes it from where it was; nothing is asked twice', async () => {
    const st = mkState(), bots1 = mkBots({ delayMs: 15 });
    const qc1 = createQuestionsCheck({ state: st, bots: bots1, fail, opts: { paceMs: 0, saveMs: 5, concurrency: 2 } });
    await qc1.start('b.myshopify.com', 'tr_y');
    while ((await qc1.get('b.myshopify.com', { brief: true })).run.done < 20) await sleep(5);
    qc1.close(); // the server stops: interrupted, not cancelled
    await sleep(60);
    const saved = JSON.parse(st.m.get('b.myshopify.com'));
    assert.equal(saved.run.state, 'running');
    assert.ok(saved.run.pending.length > 0 && saved.run.pending.length < 100);
    const bots2 = mkBots({ delayMs: 1 });
    const qc2 = createQuestionsCheck({ state: st, bots: bots2, fail, opts: { paceMs: 0, saveMs: 5 } });
    assert.equal(await qc2.resumeAll(), 1);
    await qc2.idle('b.myshopify.com');
    const v = await qc2.get('b.myshopify.com');
    assert.equal(v.run.state, 'done');
    assert.equal(v.run.done, 100);
    assert.equal(v.items.filter((x) => x.status === 'pending').length, 0);
    const asked = [...bots1.asked, ...bots2.asked].map((a) => a.q);
    assert.ok(asked.length <= 100 + 2, `each question once (a question in flight at the stop may be asked again): ${asked.length}`);
    assert.equal(new Set(asked).size, 100);
  });

  test('cancel stops it (what was asked is kept); pacing spaces questions; the daily budget and runs a day are enforced', async () => {
    const st = mkState(), bots = mkBots({ delayMs: 2 });
    const qc = createQuestionsCheck({ state: st, bots, fail, opts: { paceMs: 20, saveMs: 5, concurrency: 3, runsDay: 2, asksDay: 101 } });
    await qc.start('c.myshopify.com', 'tr_z');
    await assert.rejects(qc.start('c.myshopify.com', 'tr_z'), (e) => e.status === 409 && e.code === 'running');
    await sleep(150);
    const v = await qc.cancel('c.myshopify.com');
    assert.equal(v.run.state, 'cancelled');
    assert.ok(v.run.done > 1 && v.run.done < 100, `${v.run.done}`);
    const gaps = bots.asked.slice(1).map((a, i) => a.at - bots.asked[i].at);
    assert.ok(gaps.every((g) => g >= 10) && gaps.reduce((a, b) => a + b, 0) / gaps.length >= 18, `paced: ${gaps.join(',')}`);
    await assert.rejects(qc.start('c.myshopify.com', 'tr_z'), (e) => e.status === 429 && e.code === 'budget', 'not enough of today\'s budget left for 100 more');
    const st2 = mkState();
    const qc2 = createQuestionsCheck({ state: st2, bots: mkBots({ delayMs: 0 }), fail, opts: { paceMs: 0, saveMs: 5, runsDay: 1 } });
    await qc2.start('d.myshopify.com', 'tr_w'); await qc2.idle('d.myshopify.com');
    await assert.rejects(qc2.start('d.myshopify.com', 'tr_w'), (e) => e.status === 429 && e.code === 'rate_limited');
  });

  test('Run again keeps decisions: skipped stays skipped (not asked), approved answers are checked again', async () => {
    const st = mkState(), bots = mkBots({ delayMs: 0 });
    const qc = createQuestionsCheck({ state: st, bots, fail, opts: { paceMs: 0, saveMs: 5 } });
    await qc.start('e.myshopify.com', 'tr_v'); await qc.idle('e.myshopify.com');
    await qc.act('e.myshopify.com', 'tr_v', { id: 'gift-card-buy', action: 'skip' }, 'user 1');
    await qc.act('e.myshopify.com', 'tr_v', { id: 'disc-code', action: 'approve', text: 'We have no codes right now.' }, 'user 1');
    bots.asked.length = 0;
    await qc.start('e.myshopify.com', 'tr_v'); await qc.idle('e.myshopify.com');
    const v = await qc.get('e.myshopify.com');
    assert.equal(v.run.again, true);
    assert.equal(v.run.total, 99); assert.equal(v.run.skipped, 1);
    assert.ok(!bots.asked.some((a) => /gift cards\?/.test(a.q) && /Do you sell/.test(a.q)), 'the skipped question was not asked');
    assert.equal(v.items.find((x) => x.id === 'gift-card-buy').status, 'skipped');
    const dc = v.items.find((x) => x.id === 'disc-code');
    assert.equal(dc.status, 'approved'); assert.equal(dc.check, 'not_found', 'checked again (this fake bot does not learn)');
    assert.equal(statusOf({ decision: 'skipped', result: 'answered' }), 'skipped');
  });

  test('learning: an added answer carries its file\'s stage, read with one listing per poll (cached), and a check only counts once it is learned', async () => {
    const st = mkState(), bots = mkBots({ delayMs: 0 });
    let t = 1_000_000;
    const stages = {}; let reads = 0, n = 0;
    bots.addAnswer = async () => { const id = `f${++n}`; stages[id] = { stage: 'learning' }; return { fileId: id }; };
    bots.replaceAnswer = async () => { const id = `f${++n}`; stages[id] = { stage: 'learning' }; return { fileId: id }; };
    bots.answerStages = async (botId) => { reads++; assert.equal(botId, 'tr_l', 'scoped to the shop\'s bot'); return { ...stages }; };
    const qc = createQuestionsCheck({ state: st, bots, fail, now: () => t, opts: { paceMs: 0, saveMs: 5, stagesMs: 1500 } });
    await qc.start('l.myshopify.com', 'tr_l'); await qc.idle('l.myshopify.com');
    reads = 0;
    await qc.get('l.myshopify.com', { brief: true });
    assert.equal(reads, 0, 'nothing added: no listing at all');
    const ids = ['gift-card-buy', 'disc-code', 'prod-size', 'contact-hours'];
    let j;
    for (const id of ids) j = await qc.act('l.myshopify.com', 'tr_l', { id, action: 'approve', text: `Our answer about ${id}.` }, 'u');
    assert.equal(j.item.ingest.stage, 'learning');
    assert.deepEqual(j.summary.added, { total: 4, ready: 0, learning: 4, failed: 0 });
    reads = 0; t += 2000;
    for (let i = 0; i < 5; i++) await qc.get('l.myshopify.com', { brief: true });
    assert.equal(reads, 1, 'one listing for every answer and every poll inside the cache window');
    stages.f1 = { stage: 'ready' }; stages.f2 = { stage: 'failed', reason: 'Something went wrong while learning it.' };
    t += 2000;
    const v = await qc.get('l.myshopify.com');
    assert.deepEqual(v.summary.added, { total: 4, ready: 1, learning: 2, failed: 1 });
    assert.equal(v.added.find((a) => a.id === 'gift-card-buy').ingest.stage, 'ready');
    assert.equal(v.items.find((x) => x.id === 'disc-code').ingest.reason, 'Something went wrong while learning it.');
    // a Run again check says something about an added answer only once it was learned
    t += 2000;
    await qc.start('l.myshopify.com', 'tr_l'); await qc.idle('l.myshopify.com');
    t += 2000;
    const w = await qc.get('l.myshopify.com');
    assert.equal(w.items.find((x) => x.id === 'gift-card-buy').check, 'not_found', 'ready, then checked: the check counts');
    assert.equal(w.items.find((x) => x.id === 'prod-size').check, null, 'checked while learning: says nothing');
    // retry: only a failed one; a new version, learning again
    await assert.rejects(qc.act('l.myshopify.com', 'tr_l', { id: 'gift-card-buy', action: 'retry' }), (e) => e.status === 409 && e.code === 'not_failed');
    const r = await qc.act('l.myshopify.com', 'tr_l', { id: 'disc-code', action: 'retry' }, 'u');
    assert.equal(r.item.ingest.stage, 'learning'); assert.equal(r.item.audit.at(-1).action, 'learning retried');
    // a file the listing never shows: learning for a while, then gone (failed, with a reason, and Retry)
    delete stages[r.item.file.id];
    t += 200000;
    const g = await qc.get('l.myshopify.com');
    assert.equal(g.items.find((x) => x.id === 'disc-code').ingest.stage, 'failed');
    assert.match(g.items.find((x) => x.id === 'disc-code').ingest.reason, /no longer in your bot/);
    // Try your bot: a question whose added answer is learning
    assert.equal(await qc.learningFor('l.myshopify.com', w.items.find((x) => x.id === 'prod-size').q.toUpperCase()), true);
    assert.equal(await qc.learningFor('l.myshopify.com', w.items.find((x) => x.id === 'gift-card-buy').q), false, 'ready');
    assert.equal(await qc.learningFor('other.myshopify.com', w.items.find((x) => x.id === 'prod-size').q), false, 'another shop');
  });
});

describe('Check your bot on the KnowBot server (fake Shopify, fake knowDrive, fake model)', () => {
  let F, S, botId;
  const SHOP = 'qs-test.myshopify.com', OTHER = 'qs-other.myshopify.com';
  const ALL = 'write_pixels,read_customer_events,read_products,read_content,read_legal_policies,read_inventory';
  const tok = (shop = SHOP, sub = '42') => signSessionToken({ shop, clientId: CID, secret: SECRET, sub });
  const call = (p, { method = 'GET', token = tok(), body } = {}) => S.api(`/api/shopify/${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': nextIp(), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = async (p, o) => { const r = await call(p, o); const j = await r.json(); assert.ok(r.ok, `${p}: ${r.status} ${JSON.stringify(j)}`); return j; };
  const answerFiles = () => [...S.kd.files.values()].filter((f) => (f.tags || []).includes('source:shopify-faq'));
  const tryQ = async (question) => json('try', { method: 'POST', body: { question } });
  async function waitDone() { let v; for (let i = 0; i < 600; i++) { v = await json('questions?brief=1'); if (v.state !== "running") return v; await sleep(300); } return v; }
  async function answersFrom(question, fileName, ms = 15000) {
    const t0 = Date.now(); let a;
    while (Date.now() - t0 < ms) { a = await tryQ(question); if (!a.refused && a.citations.some((c) => (c.file || '').includes(fileName))) return a; await sleep(1500); }
    return a;
  }

  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    S = await boot({ env: F.env(), studio: { kdAccount: { required: true, client: () => null, forget: () => {}, prime: () => {} }, shopifyQuestions: { paceMs: 0, saveMs: 20, concurrency: 4 }, storeRetryMs: 20, productImageMissMs: 0 } });
    for (const shop of [SHOP, OTHER]) { const st = F.shop(shop); st.scope = ALL; st.subscription = F.activeSub({ name: 'Pro' }); st.name = shop === SHOP ? 'Lumen Lamps' : 'Other'; st.primaryDomain = shop.replace('.myshopify.com', '.example'); }
    assert.equal((await call('session', { method: 'POST' })).status, 200);
    const b = await json('build', { method: 'POST' });
    botId = b.bot.id;
    for (let i = 0; i < 600; i++) { const s = await json('status'); if (s.import && s.import.state !== "running" && s.import.files.ready === s.import.files.total && s.import.files.total > 0) break; await sleep(500); }
  });
  after(async () => { await S?.close(); await F?.close(); });

  test('every route needs the Shopify session; a shop without a bot gets 404', async () => {
    for (const [p, method, body] of [['questions', 'GET'], ['questions/setup', 'PUT', {}], ['questions/run', 'POST', {}], ['questions/run', 'DELETE'], ['questions/item', 'POST', { id: 'x', action: 'skip' }], ['questions/bulk', 'POST', { action: 'approve_clean', count: 0 }], ['questions/undo', 'POST', {}]]) {
      const r = await call(p, { method, token: null, body });
      assert.equal(r.status, 401, `${method} ${p}`);
      assert.equal(r.headers.get('x-shopify-retry-invalid-session-request'), '1');
      assert.equal((await call(p, { method, token: signSessionToken({ shop: SHOP, clientId: CID, secret: 'wrong' }), body })).status, 401, `${method} ${p} bad signature`);
    }
    assert.equal((await call('questions', { token: tok(OTHER) })).status, 404, 'no bot for that shop');
  });

  let v;
  test('the run: Try your bot\'s pipeline for every question, live progress, then the review; not logged as visitor questions', async () => {
    const T = S.kb.studio.trials.get(botId);
    const askedBefore = T.asked.length;
    const before0 = await json('questions');
    assert.equal(before0.state, 'none');
    assert.equal(before0.categories.length, 11, '10 categories and the merchant\'s own');
    assert.ok(before0.categories.find((c) => c.id === 'products').questions.some((q) => q.tailored && /lamps/.test(q.q)), 'the questions are shown tailored before the run');
    await json('questions/setup', { method: 'PUT', body: { offCats: ['account', 'stock', 'discounts', 'payments', 'international', 'orders'], custom: ['Do you ship to Canada?', 'Do you sell lamp shades INVENT?', 'Do you offer gift wrapping?'] } });
    const r = await json('questions/run', { method: 'POST' });
    assert.equal(r.state, 'running');
    assert.equal((await call('questions/run', { method: 'POST' })).status, 409, 'one run at a time');
    const done = await waitDone();
    assert.equal(done.state, 'done');
    v = await json('questions');
    assert.equal(v.run.total, 100 - 7 - 7 - 8 - 10 - 8 - 10 + 3);
    assert.equal(v.summary.answered + v.summary.notFound, v.run.total);
    assert.ok(v.summary.answered > 0 && v.summary.notFound > 0, JSON.stringify(v.summary));
    assert.ok(v.items.some((x) => x.tailored && /lamps/.test(x.q)), 'tailored with the store\'s biggest product type');
    assert.ok(v.items.some((x) => x.q === 'How can I contact Lumen Lamps?'));
    assert.ok(v.items.some((x) => x.custom && x.q === 'Do you ship to Canada?'), 'the merchant\'s own questions are asked too');
    for (const x of v.items.filter((y) => y.status === 'answered')) assert.ok(x.answer.text && x.answer.sources.length > 0, `${x.id}: the answer keeps its sources`);
    assert.equal(T.asked.length, askedBefore, 'never counted as a visitor\'s question (Stats)');
  });

  test('not found: a draft from the store\'s own files with blanks for the rest, never an invented fact', async () => {
    const nf = v.items.filter((x) => x.status === 'not_found');
    assert.ok(nf.every((x) => x.draft && x.draft.text), 'every not-found question has a draft');
    const grounded = nf.filter((x) => !x.draft.template);
    for (const x of grounded) {
      assert.ok(x.draft.sources.length > 0 && x.draft.facts.length > 0, `${x.id}: a draft keeps what it drew on`);
      for (const n of (x.draft.text.replace(/\[[^\]]*\]/g, '').match(/\d[\d,.]*/g) || [])) assert.ok(x.draft.facts.join(' ').includes(n.replace(/[.,]$/, '')), `${x.id}: ${n} is in the store's files`);
    }
    for (const x of nf.filter((y) => y.draft.template)) assert.ok(placeholdersOf(x.draft.text).length > 0, `${x.id}: a template has blanks`);
    const inv = v.items.find((x) => /INVENT/.test(x.q));
    assert.ok(inv, 'the made-up-details question was asked');
    if (inv.status === 'not_found') {
      assert.doesNotMatch(inv.draft.text, /FedEx|\b3 business/, inv.draft.text);
    }
  });

  let target;
  test('approve is refused while a blank is unfilled; approve writes a file through the ingest path; the question then answers from it', async () => {
    target = v.items.find((x) => x.q === 'Do you offer gift wrapping?');
    assert.equal(target?.status, 'not_found', JSON.stringify(target));
    assert.ok(placeholdersOf(target.draft.text).length > 0, target.draft.text);
    let r = await call('questions/item', { method: 'POST', body: { id: target.id, action: 'approve', text: target.draft.text } });
    assert.equal(r.status, 400);
    const e = (await r.json()).error;
    assert.equal(e.code, 'placeholders'); assert.ok(e.placeholders.length > 0);
    assert.equal(answerFiles().length, 0, 'nothing is added without an explicit, complete Approve');
    const text = 'Yes, we offer gift wrapping on every order for 5 dollars, sent with a handwritten note.';
    const j = await json('questions/item', { method: 'POST', body: { id: target.id, action: 'approve', text } });
    assert.equal(j.item.status, 'approved');
    assert.equal(j.item.audit.at(-1).action, 'approved'); assert.equal(j.item.audit.at(-1).by, 'user 42');
    assert.equal(j.added.length, 1); assert.equal(j.added[0].q, target.q);
    assert.equal(j.undo.action, 'approve');
    const files = answerFiles();
    assert.equal(files.length, 1);
    const f = files[0];
    assert.ok(f.filename.startsWith(`knowbot/trials/${botId}/answers/`), f.filename);
    for (const tag of ['faq', 'source:shopify-faq', `kbq:${target.id}`, `trial:${botId}`, 'src:note']) assert.ok(f.tags.includes(tag), `${tag} in ${f.tags}`);
    assert.match(f.text, new RegExp(`^# ${target.q.replace(/[?()]/g, '\\$&')}\\n\\n${text.slice(0, 20)}`));
    // the Studio's Manage files lists it, and the app home's knowledge map counts it
    const st = await json('status');
    assert.equal(st.import.answers.total, 1);
    assert.ok(st.import.kindOrder.includes('answer') && st.import.map.some(([k]) => st.import.kindOrder[k] === 'answer'));
    const a = await answersFrom(target.q, 'answers/');
    assert.equal(a.refused, false, JSON.stringify(a).slice(0, 300));
    assert.ok(a.citations.some((c) => (c.file || '').includes('answers/')), 'cites the added answer');
  });

  test('edit replaces the file in place (one file, new text); undo puts the last change back', async () => {
    const text2 = 'Yes, we offer gift wrapping on every order for 5 dollars, and it is recyclable.';
    const j = await json('questions/item', { method: 'POST', body: { id: target.id, action: 'approve', text: text2 } });
    assert.equal(j.item.audit.at(-1).action, 'edited');
    let files = answerFiles();
    assert.equal(files.length, 1, 'replaced, not added');
    assert.match(files[0].text, /recyclable/);
    const u = await json('questions/undo', { method: 'POST' });
    assert.equal(u.item.file.text.includes('handwritten note'), true);
    files = answerFiles();
    assert.equal(files.length, 1);
    assert.match(files[0].text, /handwritten note/);
    assert.equal((await call('questions/undo', { method: 'POST' })).status, 409, 'only the last change');
  });

  test('remove deletes it from the bot and the question is not found again; undo adds it back', async () => {
    const j = await json('questions/item', { method: 'POST', body: { id: target.id, action: 'remove' } });
    assert.equal(j.item.status, 'not_found');
    assert.equal(j.item.audit.at(-1).action, 'removed');
    assert.equal(answerFiles().length, 0);
    let a; for (let i = 0; i < 50; i++) { a = await tryQ(target.q); if (a.refused) break; await sleep(1500); }
    assert.equal(a.refused, true, 'not found again');
    const u = await json('questions/undo', { method: 'POST' });
    assert.equal(u.item.status, 'approved');
    assert.equal(answerFiles().length, 1);
    assert.deepEqual(u.item.audit.map((x) => x.action).slice(-4), ['edited', 'undo (edit)', 'removed', 'undo (remove)']);
  });

  test('Write a better answer on an answered question adds an override file; Looks right changes nothing', async () => {
    const ans = v.items.filter((x) => x.status === 'answered');
    const ok = await json('questions/item', { method: 'POST', body: { id: ans[0].id, action: 'ok' } });
    assert.equal(ok.item.decision, 'ok'); assert.equal(ok.item.status, 'answered');
    const n0 = answerFiles().length;
    const better = await json('questions/item', { method: 'POST', body: { id: ans[1].id, action: 'approve', text: 'Our own better answer, written by the owner.' } });
    assert.equal(better.item.audit.at(-1).action, 'approved (better answer)');
    assert.equal(answerFiles().length, n0 + 1);
  });

  test('skip persists across Run again; bulk approve needs the confirmed count; skip a whole category', async () => {
    const nf = (await json('questions')).items.filter((x) => x.status === 'not_found');
    const skipMe = nf[0];
    await json('questions/item', { method: 'POST', body: { id: skipMe.id, action: 'skip' } });
    // the merchant fills one draft's blanks and saves it: it counts as an answer without blanks
    const fill = nf.find((x) => x.id !== skipMe.id && x.draft.template);
    await json('questions/item', { method: 'POST', body: { id: fill.id, action: 'save_draft', text: 'We answer every message within one business day.' } });
    let cur = await json('questions');
    const clean = cur.summary.clean;
    assert.ok(clean >= 1);
    const bad = await call('questions/bulk', { method: 'POST', body: { action: 'approve_clean', count: clean + 1 } });
    assert.equal(bad.status, 409); assert.equal((await bad.json()).error.count, clean);
    const n0 = answerFiles().length;
    const b = await json('questions/bulk', { method: 'POST', body: { action: 'approve_clean', count: clean } });
    assert.equal(b.approved, clean);
    assert.equal(answerFiles().length, n0 + clean);
    assert.ok(b.items.filter((x) => x.audit.some((a) => a.action === 'approved (bulk)')).length === clean);
    const sk = await json('questions/bulk', { method: 'POST', body: { action: 'skip_category', category: 'returns' } });
    assert.ok(sk.skipped >= 1);
    assert.ok(sk.items.filter((x) => x.category === 'returns').every((x) => x.status === 'skipped' || x.status === 'approved'));
    // Run again: re-asks everything else against the current files; skipped stays skipped
    await json('questions/run', { method: 'POST' });
    await waitDone();
    cur = await json('questions');
    assert.equal(cur.run.again, true);
    assert.equal(cur.items.find((x) => x.id === skipMe.id).status, 'skipped');
    assert.ok(cur.items.filter((x) => x.status === 'approved').every((x) => x.checkedAt && Date.parse(x.checkedAt) >= Date.parse(cur.run.startedAt)), 'approved answers were checked again');
    // a check of an added answer the bot was still learning says nothing about it (no result shown)
    assert.ok(cur.items.filter((x) => x.status === 'approved' && x.ingest?.stage === 'learning').every((x) => x.check === null));
    const un = await json('questions/item', { method: 'POST', body: { id: skipMe.id, action: 'unskip' } });
    assert.notEqual(un.item.status, 'skipped');
    assert.deepEqual(un.item.audit.map((x) => x.action).slice(-2), ['skipped', 'un-skipped']);
  });

  test('edit question: asked again with the new wording, history kept', async () => {
    const cur = await json('questions');
    const it = cur.items.find((x) => x.status === 'not_found');
    const j = await json('questions/item', { method: 'POST', body: { id: it.id, action: 'edit_question', question: 'Do you ship to Canada and how much does it cost?' } });
    assert.equal(j.item.q, 'Do you ship to Canada and how much does it cost?');
    assert.equal(j.item.edited, true);
    assert.equal(j.item.audit.at(-1).action, 'question edited');
    assert.match(j.item.audit.at(-1).note, /^was: /);
  });

  test('another shop can neither read nor write this shop\'s review; the state survives a reload of the server\'s memory', async () => {
    const other = tok(OTHER);
    for (const [p, method, body] of [['questions', 'GET'], ['questions/item', 'POST', { id: target.id, action: 'remove' }], ['questions/undo', 'POST', {}]]) assert.equal((await call(p, { method, token: other, body })).status, 404, `${method} ${p}`);
    const before = await json('questions');
    const doc = [...S.kd.files.values()].filter((f) => f.filename === `knowbot/shopify/${SHOP}.questions.json`).pop();
    assert.ok(doc, 'saved in KnowBot\'s store beside the shop record');
    assert.ok(doc.tags.includes('kind:shopify-qs') && !doc.tags.some((t) => t.startsWith('trial:')), 'never searchable');
    S.kb.studio.shopify.questions.drop(); // forget the loaded copy: read back from the store
    const after = await json('questions');
    assert.deepEqual(after.summary, before.summary);
    assert.equal(after.items.find((x) => x.id === target.id).audit.length, before.items.find((x) => x.id === target.id).audit.length);
  });

  test('learning: approve shows learning, then ready as KnowDrive finishes; edit learns again; a failed file says why and Retry learns it; the summary counts them', async () => {
    const stageOf = async (id) => (await json('questions?brief=1')).added.find((a) => a.id === id)?.ingest?.stage;
    async function until(id, want, ms = 20000) { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await stageOf(id); if (s === want) return s; await sleep(150); } return s; }
    const cur = await json('questions');
    const [a, b] = cur.items.filter((x) => x.status === 'not_found');
    const j = await json('questions/item', { method: 'POST', body: { id: a.id, action: 'approve', text: 'We answer chat messages every weekday.' } });
    assert.equal(j.item.ingest.stage, 'learning', 'right after Approve: learning');
    assert.ok(j.summary.added.learning >= 1);
    assert.equal(j.summary.added.total, j.summary.added.ready + j.summary.added.learning + j.summary.added.failed);
    assert.equal(await until(a.id, 'ready'), 'ready', 'ready once KnowDrive has learned it');
    let s = (await json('questions?brief=1')).summary.added;
    assert.equal(s.ready + s.learning + s.failed, s.total);
    // edit: a new version, learning until it is ready
    const e = await json('questions/item', { method: 'POST', body: { id: a.id, action: 'approve', text: 'We answer chat messages every day of the week.' } });
    assert.equal(e.item.ingest.stage, 'learning');
    assert.equal(await until(a.id, 'ready'), 'ready');
    // a failed ingest: the reason, then Retry
    S.kd.failNext.process = { n: 1, match: /\/answers\// };
    const f = await json('questions/item', { method: 'POST', body: { id: b.id, action: 'approve', text: 'Yes, we can help with that by email.' } });
    assert.equal(f.item.ingest.stage, 'learning');
    assert.equal(await until(b.id, 'failed'), 'failed');
    const failed = (await json('questions')).items.find((x) => x.id === b.id);
    assert.equal(failed.ingest.reason, 'Something went wrong while learning it.');
    assert.ok((await json('questions?brief=1')).summary.added.failed >= 1);
    const r = await json('questions/item', { method: 'POST', body: { id: b.id, action: 'retry' } });
    assert.equal(r.item.ingest.stage, 'learning');
    assert.equal(await until(b.id, 'ready'), 'ready', 'learned on the second try');
    assert.equal((await call('questions/item', { method: 'POST', body: { id: b.id, action: 'retry' } })).status, 409, 'nothing to retry once ready');
    // remove: gone from the counts
    const before = (await json('questions?brief=1')).summary.added.total;
    await json('questions/item', { method: 'POST', body: { id: b.id, action: 'remove' } });
    s = (await json('questions?brief=1')).summary.added;
    assert.equal(s.total, before - 1);
    // stages: one listing of the bot's files serves every answer; polls inside the cache window list nothing more
    await sleep(1700);
    const lists = () => S.kd.calls.filter((c) => c.method === 'GET' && /\/files$/.test(c.url) && /tags_all=trial/.test(c.search)).length;
    const n0 = lists();
    for (let i = 0; i < 4; i++) await json('questions?brief=1');
    assert.ok(lists() - n0 <= 1, `at most one listing for ${s.total} answers and 4 polls (${lists() - n0})`);
  });

  test('Try your bot says when the question asked is one whose added answer is still being learned', async () => {
    const it = (await json('questions')).items.find((x) => x.status === 'not_found');
    await json('questions/item', { method: 'POST', body: { id: it.id, action: 'approve', text: 'STALL: this answer stays in the reading stage.' } });
    const a = await tryQ(it.q);
    assert.equal(a.learning, true);
    const other = await tryQ('What do you sell?');
    assert.equal(other.learning, undefined);
    await json('questions/item', { method: 'POST', body: { id: it.id, action: 'remove' } });
  });

  test('limits: item actions are limited per shop (429)', async () => {
    let last;
    for (let i = 0; i < 70; i++) { last = await call('questions/item', { method: 'POST', body: { id: 'nope', action: 'skip' } }); if (last.status === 429) break; }
    assert.equal(last.status, 429);
  });
});
