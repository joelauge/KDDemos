// KnowBot Studio server: Manage files. A source changes in place (same path, same tags, same on/off state): the owner
// edits a Markdown file, uploads a new version of a file, or refreshes an imported page (one, or every page of a site
// as a background job). The old version never answers beside the new one; an off source never answers; a launched bot
// whose files live in the customer's KnowDrive store writes only there.
// Fakes only: never touches knowDrive or a real model.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { createKnowBotServer } from '../server.mjs';
import { startFakeKnowDrive } from './fake-knowdrive.mjs';
import { startFakeLLM } from './fake-llm.mjs';
import { ROOT, sleep, nextIp, boot, client, fakeShop, useFakeSpeed, FAST_SPEED } from './trials-helpers.mjs';

delete process.env.KNOWDRIVE_API_KEY; // isolation rule 7.1: nothing here may reach a real store
useFakeSpeed(FAST_SPEED);

const TAIL = /\n[ \t]{96}\n$/;
const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

function helpers(S, c) {
  const raw = (t, p, method, body, extra = {}) => S.api(`/api/studio/trials/${t.trialId}${p}`, { method, headers: c.h(t, null, extra), body });
  return {
    raw,
    content: async (t, id) => { const r = await c.json(t, `/files/${encodeURIComponent(id)}/content`); return [r.status, await r.json()]; },
    edit: async (t, id, text) => { const r = await raw(t, `/files/${encodeURIComponent(id)}/content`, 'PUT', Buffer.from(text), { 'content-type': 'text/markdown' }); return [r.status, await r.json()]; },
    version: async (t, id, name, bytes) => { const r = await raw(t, `/files/${encodeURIComponent(id)}/version`, 'POST', Buffer.from(bytes), { 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }); return [r.status, await r.json()]; },
    refresh: async (t, id, body = {}) => { const r = await c.json(t, `/files/${encodeURIComponent(id)}/refresh`, 'POST', body); return [r.status, await r.json()]; },
    files: async (t) => (await (await c.json(t, '/files')).json()).files,
    ask: async (t, question) => (await c.stream(t, '/ask', { question })).find((e) => e.event === 'final').data,
    setOn: async (t, id, on) => assert.equal((await c.json(t, '', 'PATCH', { sources: { [id]: on } })).status, 200),
    /** the bot's files in the fake store, by name */
    rows: (t) => [...S.kd.files.values()].filter((f) => f.tags.includes(`trial:${t.trialId}`) && !f.tags.includes('kind:trial-spec')),
    async waitFile(t, id, ms = 20000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { const f = (await this.files(t)).find((x) => x.id === id); if (f && (f.stage === 'ready' || f.stage === 'failed')) return f; await sleep(60); }
      throw new Error(`file ${id} never became ready`);
    },
  };
}

describe('Manage files: edit Markdown, new versions, on/off', () => {
  let S, c, x;
  before(async () => { S = await boot({ studio: { mdEditBytes: 4000 } }); c = client(S); x = helpers(S, c); });
  after(async () => { await S.close(); });

  test('an edit replaces the .md file in place (path, tags, off state), is marked Edited, and only the new text answers', async () => {
    const t = await c.trial();
    const up = await (await c.upload(t, 'hours.md', '# Opening hours\n\nThe shop opens at 9 am every weekday and closes at 5 pm.\n')).json();
    await c.waitReady(t, 1);
    const before0 = x.rows(t)[0];
    // the text comes back without the invisible copy tail
    const [s0, got] = await x.content(t, up.file.id);
    assert.equal(s0, 200);
    assert.equal(got.text, '# Opening hours\n\nThe shop opens at 9 am every weekday and closes at 5 pm.\n');
    assert.deepEqual([got.editable, got.sample, got.edited], [true, false, false]);
    // answers come from the first version
    let a = await x.ask(t, 'What time does the shop open?');
    assert.equal(a.status, 'grounded', JSON.stringify(a.why));
    assert.match(a.text, /9 am/);
    // turned off, then edited: still off
    await x.setOn(t, up.file.id, false);
    const [s1, ed] = await x.edit(t, up.file.id, '# Opening hours\n\nThe shop opens at 10 am every weekday and closes at 6 pm.\r\n');
    assert.equal(s1, 200, JSON.stringify(ed));
    assert.equal(ed.file.edited, true);
    assert.equal(ed.file.enabled, false, 'the off state follows the new version');
    const rows = x.rows(t);
    assert.equal(rows.length, 1, 'one copy: the old version is gone');
    const after0 = rows[0];
    assert.equal(after0.id, ed.file.id);
    assert.notEqual(after0.id, before0.id);
    assert.equal(after0.filename, before0.filename, 'same path');
    assert.deepEqual(after0.tags.filter((t2) => t2 !== 'kb:edited').sort(), before0.tags.slice().sort(), 'same tags, plus the Edited mark');
    assert.ok(after0.tags.includes('kb:edited'));
    assert.equal(String(after0.blob).replace(TAIL, ''), '# Opening hours\n\nThe shop opens at 10 am every weekday and closes at 6 pm.\n', 'line endings normalised');
    assert.equal(ed.sources[ed.file.id], false);
    assert.ok(!(before0.id in ed.sources));
    await x.waitFile(t, ed.file.id);
    // off: never answers
    a = await x.ask(t, 'What time does the shop open?');
    assert.notEqual(a.status, 'grounded', 'an off source never answers');
    assert.doesNotMatch(a.text || '', /10 am|9 am/);
    // on again: the edited text answers, the old one never does
    await x.setOn(t, ed.file.id, true);
    a = await x.ask(t, 'What time does the shop open?');
    assert.equal(a.status, 'grounded', JSON.stringify(a.why));
    assert.match(a.text, /10 am/);
    assert.doesNotMatch(a.text, /9 am/);
    const f = (await x.files(t)).find((y) => y.id === ed.file.id);
    assert.deepEqual([f.edited, f.enabled, f.name], [true, true, 'hours.md']);
  });

  test('edits are refused for non-Markdown files, samples, files of another bot, state files, and over the size limit', async () => {
    const t = await c.trial();
    const other = await c.trial();
    const txt = await (await c.upload(t, 'notes.txt', 'Plain text notes about the bikes.')).json();
    const md = await (await c.upload(t, 'faq.md', '# FAQ\n\nBikes are serviced every six months.\n')).json();
    const mine = await (await c.upload(other, 'theirs.md', '# Theirs\n\nAnother bot entirely.\n')).json();
    await c.waitReady(t, 2);
    let [s, j] = await x.edit(t, txt.file.id, 'new text');
    assert.deepEqual([s, j.error.code], [415, 'type']);
    [s, j] = await x.content(t, txt.file.id);
    assert.deepEqual([s, j.error.code], [415, 'type']);
    [s, j] = await x.edit(t, mine.file.id, '# Mine now\n');
    assert.deepEqual([s, j.error.code], [404, 'not_found'], 'another bot’s file is not this bot’s');
    [s, j] = await x.content(t, mine.file.id);
    assert.equal(s, 404);
    assert.equal((await c.json(t, '', 'PATCH', { name: 'Bike Help' })).status, 200);
    let spec = null;
    for (let i = 0; i < 100 && !spec; i++) { spec = [...S.kd.files.values()].find((f) => f.filename === `knowbot/trials/${t.trialId}/_spec.json`); if (!spec) await sleep(60); }
    assert.ok(spec, 'the bot has a state file');
    [s, j] = await x.edit(t, spec.id, '{}');
    assert.equal(s, 404, 'state files are never files the owner edits');
    [s, j] = await x.edit(t, 'file_../../etc', 'x');
    assert.equal(s, 404);
    [s, j] = await x.edit(t, md.file.id, `# Big\n\n${'word '.repeat(1000)}`);
    assert.deepEqual([s, j.error.code], [413, 'file_too_large']);
    [s, j] = await x.edit(t, md.file.id, '   \n  ');
    assert.deepEqual([s, j.error.code], [400, 'empty']);
    // samples: read only
    assert.equal((await c.json(t, '/samples', 'POST', { set: 'lumen-bikes' })).status, 201);
    const sample = (await x.files(t)).find((f) => f.sample && /\.md$/.test(f.name));
    assert.ok(sample, 'the samples include a Markdown file');
    [s, j] = await x.content(t, sample.id);
    assert.equal(s, 200);
    assert.deepEqual([j.editable, j.sample], [false, true]);
    assert.ok(j.text.length > 20);
    const bytes0 = [...S.kd.files.values()].find((f) => f.id === sample.id)?.blob;
    [s, j] = await x.edit(t, sample.id, '# Hacked\n');
    assert.deepEqual([s, j.error.code], [403, 'sample']);
    [s, j] = await x.version(t, sample.id, sample.name, '# Hacked\n');
    assert.deepEqual([s, j.error.code], [403, 'sample']);
    const still = [...S.kd.files.values()].find((f) => f.id === sample.id);
    assert.ok(!still || still.blob === bytes0, 'the sample was not touched');
  });

  test('a new version of an upload keeps its path and on/off state; the old text stops answering', async () => {
    const t = await c.trial();
    const up = await (await c.upload(t, 'prices.txt', 'The Trail Pro rental costs $40 per day.')).json();
    const keep = await (await c.upload(t, 'other.txt', 'Helmets are included with every rental.')).json();
    await c.waitReady(t, 2);
    await x.setOn(t, keep.file.id, false);
    let [s, j] = await x.version(t, up.file.id, 'prices.md', 'whatever');
    assert.deepEqual([s, j.error.code], [415, 'type'], 'the same file type only');
    const old = x.rows(t).find((f) => f.id === up.file.id);
    [s, j] = await x.version(t, up.file.id, 'prices-2026.txt', 'The Trail Pro rental costs $55 per day.');
    assert.equal(s, 200, JSON.stringify(j));
    assert.equal(j.file.name, 'prices.txt', 'the file keeps its name and path');
    assert.equal(j.file.enabled, true);
    assert.equal(j.file.refreshed, true);
    const now0 = x.rows(t).find((f) => f.id === j.file.id);
    assert.equal(now0.filename, old.filename);
    assert.ok(!x.rows(t).some((f) => f.id === up.file.id), 'the old version is gone');
    // the other file's off state is untouched; an off file stays off through its own new version
    [s, j] = await x.version(t, keep.file.id, 'other.txt', 'Helmets and locks are included with every rental.');
    assert.equal(s, 200);
    assert.equal(j.file.enabled, false);
    await c.waitReady(t, 2);
    const a = await x.ask(t, 'How much does the Trail Pro rental cost?');
    assert.equal(a.status, 'grounded', JSON.stringify(a.why));
    assert.match(a.text, /\$55/);
    assert.doesNotMatch(a.text, /\$40/);
    const b = await x.ask(t, 'Are locks included with a rental?');
    assert.doesNotMatch(b.text || '', /locks are included/i, 'an off file never answers, new version or not');
  });
});

describe('Manage files: refresh imported pages', () => {
  let S, c, x, shop;
  before(async () => {
    shop = await fakeShop();
    S = await boot({ studio: { storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0 } });
    c = client(S); x = helpers(S, c);
  });
  after(async () => { await S.close(); await shop.close(); });
  const importShop = async (t) => {
    const done = (await c.stream(t, '/store', { url: shop.base, owner: true })).at(-1).data;
    assert.equal(done.fileCount, 4, JSON.stringify(done.report));
    return c.waitReady(t, 4);
  };

  test('one page: unchanged, changed (replaced in place, answers the new text), gone; edits are protected', async () => {
    const t = await c.trial();
    const files = await importShop(t);
    const refund = files.find((f) => f.page === 'policy');
    assert.equal(refund.url, `${shop.base}/policies/refund-policy`);
    let [s, j] = await x.refresh(t, refund.id);
    assert.equal(s, 200, JSON.stringify(j));
    assert.equal(j.status, 'unchanged');
    assert.equal(j.file.id, refund.id, 'nothing written');
    // the page changes
    shop.setPage('/policies/refund-policy', page('Refund policy', '<p>Unridden bikes can be returned within 45 days of delivery for a full refund.</p>'));
    const before0 = x.rows(t).find((f) => f.id === refund.id);
    [s, j] = await x.refresh(t, refund.id);
    assert.equal(s, 200, JSON.stringify(j));
    assert.equal(j.status, 'updated');
    assert.notEqual(j.file.id, refund.id);
    assert.equal(j.file.refreshed, true);
    assert.equal(j.file.url, refund.url, 'still linked to its page');
    const row = x.rows(t).find((f) => f.id === j.file.id);
    assert.equal(row.filename, before0.filename);
    assert.deepEqual(row.tags.filter((g) => g !== 'kb:refreshed').sort(), before0.tags.slice().sort());
    assert.match(String(row.blob), /45 days/);
    assert.ok(!x.rows(t).some((f) => f.id === refund.id));
    await x.waitFile(t, j.file.id);
    const a = await x.ask(t, 'Can I return a bike?');
    assert.equal(a.status, 'grounded', JSON.stringify(a.why));
    assert.match(a.text, /45 days/);
    assert.doesNotMatch(a.text, /30 days/);
    const newId = j.file.id;
    // the owner edits the page: a refresh asks first, then replaces the edit
    [s, j] = await x.edit(t, newId, '# Refund policy\n\nSource: x\n\nReturns are accepted within 60 days.\n');
    assert.equal(s, 200);
    const editedId = j.file.id;
    [s, j] = await x.refresh(t, editedId);
    assert.deepEqual([s, j.error.code], [409, 'edited']);
    [s, j] = await x.refresh(t, editedId, { overwriteEdits: true });
    assert.equal(s, 200);
    assert.equal(j.status, 'updated');
    assert.equal(j.file.edited, undefined, 'no longer marked Edited');
    // gone: reported, the file stays until the owner removes it
    shop.setPage('/policies/refund-policy', null);
    [s, j] = await x.refresh(t, j.file.id);
    assert.equal(s, 200);
    assert.equal(j.status, 'gone');
    assert.ok(x.rows(t).some((f) => f.id === j.file.id));
    shop.setPage('/policies/refund-policy', undefined);
    // an uploaded file has no page to read
    const up = await (await c.upload(t, 'mine.md', '# Mine\n\nMy own notes.\n')).json();
    [s, j] = await x.refresh(t, up.file.id);
    assert.deepEqual([s, j.error.code], [409, 'not_imported']);
    [s, j] = await x.version(t, files.find((f) => f.page === 'faq').id, 'faq.md', '# x\n');
    assert.deepEqual([s, j.error.code], [409, 'imported']);
  });

  test('refresh all from the site: a background job with progress and a summary (updated, unchanged, gone, skipped edits)', async () => {
    const t = await c.trial();
    const files = await importShop(t);
    const faq = files.find((f) => f.page === 'faq');
    shop.setPage('/pages/faq', page('FAQ', '<details><summary>Do you ship to Canada?</summary><p>Yes, we ship to Canada for a flat $30 fee.</p></details>'));
    try {
      // the refund policy is edited by the owner: kept as it is unless the owner says otherwise
      const refund = files.find((f) => f.page === 'policy');
      const [se] = await x.edit(t, refund.id, '# Refund policy\n\nReturns within 90 days.\n');
      assert.equal(se, 200);
      const ev = await (async () => {
        const r = await c.json(t, '/files/refresh', 'POST', {});
        assert.equal(r.status, 202);
        const j = await r.json();
        assert.equal(j.job.state, 'running');
        assert.equal(j.job.host, '127.0.0.1');
        const busy = await c.json(t, '/files/refresh', 'POST', {});
        assert.equal(busy.status, 409, 'one refresh at a time');
        const t0 = Date.now();
        while (Date.now() - t0 < 20000) {
          const g = await (await c.json(t, '/files/refresh')).json();
          if (g.job.state !== 'running') return g.job;
          await sleep(60);
        }
        throw new Error('the refresh never finished');
      })();
      assert.equal(ev.state, 'done', JSON.stringify(ev));
      assert.equal(ev.total, 4);
      assert.equal(ev.done, 4);
      // products are read from their own pages: this test shop has none (404), so they are reported gone
      assert.deepEqual(ev.counts, { updated: 1, unchanged: 0, failed: 0, gone: 2, skipped: 1 }, JSON.stringify(ev));
      assert.equal(ev.gone.length, 2);
      const now0 = await x.files(t);
      const nf = now0.find((f) => f.page === 'faq');
      assert.notEqual(nf.id, faq.id);
      assert.equal(nf.refreshed, true);
      assert.ok(now0.find((f) => f.page === 'policy').edited, 'the edit was kept');
      await c.waitReady(t, 4);
      const a = await x.ask(t, 'Do you ship to Canada?');
      assert.equal(a.status, 'grounded', JSON.stringify(a.why));
      assert.match(a.text, /\$30/);
      assert.doesNotMatch(a.text, /\$25/);
      // the job is kept in the bot's state (resumable after a restart)
      const T = S.kb.studio.trials.get(t.trialId);
      assert.equal(T.flags.refreshJob.state, 'done');
      assert.equal(Object.keys(T.flags.refreshJob.results).length, 4);
    } finally { shop.setPage('/pages/faq', undefined); }
  });
});

// ---------------------------------------------------------------------------------------- a launched, linked bot
describe('Manage files: a launched bot whose files live in the customer’s KnowDrive store', () => {
  let S;
  before(async () => {
    const kd = await startFakeKnowDrive({ speed: 8, narrowScope: 'all' });
    const llm = await startFakeLLM({ slowMs: 9000 });
    const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kb-sources-kd-'));
    const env = { KNOWDRIVE_BASE_URL: kd.url, KNOWDRIVE_API_KEY: 'fake-key', KNOWDRIVE_STORE: 'vs_fake', KNOWBOT_TRIAL_STORE: 'vs_fake_trials', KNOWBOT_STUDIO_SAMPLE_MODE: 'live',
      KNOWBOT_ADMIN_TOKEN: 'dev-admin', KNOWBOT_SECRET_KEY: 'dev-secret', LLM_BASE_URL: `${llm.url}/v1`, LLM_MODEL: 'fake-qwen', KNOWBOT_KD_AUTH_URL: kd.url, KNOWBOT_CHECKOUT: 'knowdrive' };
    const kb = createKnowBotServer({ root: ROOT, dataDir, quiet: true, watch: false, trustProxy: true, env,
      studio: { sweep: false, pingMs: 200, pollMs: 40, pollSlowMs: 150, pollIdleMs: 400, kdPollMs: 30 } });
    await new Promise((r) => kb.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${kb.server.address().port}`;
    S = { kd, llm, kb, base, api: (p, init = {}) => fetch(base + p, init),
      async close() { kb.studio?.close?.(); await new Promise((r) => kb.server.close(() => r())); await kd.close(); await llm.close(); await fsp.rm(dataDir, { recursive: true, force: true }); } };
  });
  after(async () => { await S.close(); });

  test('edit, new version and on/off write only to the customer’s store; a lapsed sign-in asks to reconnect', async () => {
    const c = client(S);
    const x = helpers(S, c);
    const t = await c.trial();
    const h = { ...c.h(t), origin: 'http://studio.test' };
    const call = (p, method = 'GET', body) => S.api(`/api/studio/trials/${t.trialId}${p}`, { method, headers: { ...h, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    await c.upload(t, 'returns.md', '# Returns\n\nUnworn shoes can be returned within 60 days of delivery for a full refund.\n');
    await c.upload(t, 'sizes.txt', 'Our shoes run half a size small.');
    await c.waitReady(t, 2);
    // sign in (create the account), choose its store, move, launch
    const { url } = await (await call('/kd/start', 'POST', { mode: 'signup' })).json();
    await fetch(url);
    const u = new URL(url);
    const form = new URLSearchParams({ client_id: u.searchParams.get('client_id'), redirect_uri: u.searchParams.get('redirect_uri'), state: u.searchParams.get('state'),
      code_challenge: u.searchParams.get('code_challenge'), code_challenge_method: 'S256', screen_hint: u.searchParams.get('screen_hint') || '', email: 'shoes@example.com', action: 'create' });
    const r = await fetch(`${S.kd.url}/-/oauth/authorize`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form, redirect: 'manual' });
    assert.equal((await fetch(r.headers.get('location'), { redirect: 'manual' })).status, 200);
    const acct = S.kd.auth.accounts.get('shoes@example.com');
    assert.equal((await call('/kd/store', 'POST', { storeId: acct.store })).status, 200);
    assert.equal((await call('/kd/move', 'POST', {})).status, 202);
    for (let i = 0; i < 400; i++) { const st = await (await call('/kd')).json(); if (st.move?.state === 'done') break; await sleep(40); }
    const cv = await S.api(`/api/studio/trials/${t.trialId}/convert`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer dev-admin', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ account: acct.id, bucketId: 'shoes' }) });
    assert.equal(cv.status, 200, await cv.text());
    const files = await x.files(t);
    const md = files.find((f) => f.name === 'returns.md');
    const txt = files.find((f) => f.name === 'sizes.txt');
    assert.ok(md && txt, JSON.stringify(files));
    const inCustomer = () => S.kd.auth.storeFiles(acct.store);
    assert.ok(inCustomer().some((f) => f.id === md.id), 'the Studio lists the customer store’s copies');
    const shared = () => [...S.kd.files.values()].filter((f) => f.store !== acct.store && (f.filename.includes(t.trialId) || f.tags.includes(`knowbot:${t.trialId}`)) && !f.filename.endsWith('/_spec.json') && !f.filename.endsWith('/_products.json'));
    const sharedBefore = shared().map((f) => f.id).sort();
    const calls0 = S.kd.calls.length;
    // read and edit through the owner's sign-in
    let [s, j] = await x.content(t, md.id);
    assert.equal(s, 200, JSON.stringify(j));
    assert.match(j.text, /60 days/);
    const pathBefore = inCustomer().find((f) => f.id === md.id).filename;
    [s, j] = await x.edit(t, md.id, '# Returns\n\nUnworn shoes can be returned within 100 days of delivery for a full refund.\n');
    assert.equal(s, 200, JSON.stringify(j));
    const edited = inCustomer().find((f) => f.id === j.file.id);
    assert.ok(edited, 'the new version is in the customer store');
    assert.equal(edited.filename, pathBefore);
    assert.ok(edited.tags.includes(`knowbot:${t.trialId}`) && edited.tags.includes('kb:edited'));
    assert.ok(!inCustomer().some((f) => f.id === md.id), 'the old version is gone from the customer store');
    // a new version of the text file, and it is switched off
    [s, j] = await x.version(t, txt.id, 'sizes.txt', 'Our shoes run a full size small.');
    assert.equal(s, 200, JSON.stringify(j));
    assert.ok(inCustomer().some((f) => f.id === j.file.id));
    await x.setOn(t, j.file.id, false);
    // nothing of this bot's files was written anywhere but the customer's store
    const writes = S.kd.calls.slice(calls0).filter((k) => k.method !== 'GET' && k.url !== '/-/oauth/token');
    const elsewhere = writes.filter((k) => k.store && k.store !== acct.store && k.ingest && !/\/_(spec|products)\.json$/.test(k.ingest.path));
    assert.deepEqual(elsewhere.map((k) => k.ingest?.path), [], 'no file write to KnowBot’s store');
    assert.ok(writes.filter((k) => k.url === '/api/v1/ingest' && k.store === acct.store).every((k) => /^Bearer kdat_/.test(k.auth)), 'with the owner’s sign-in');
    assert.deepEqual(shared().map((f) => f.id).sort(), sharedBefore, 'KnowBot’s store holds no copy of the files');
    // the launched bot answers from the edited copy
    for (let i = 0; i < 300; i++) { if ((await x.files(t)).every((f) => f.stage === 'ready')) break; await sleep(50); }
    const web = await (await S.api(`/v1/bots/${t.trialId}/web`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, body: JSON.stringify({ question: 'How many days do I have to return unworn shoes?' }) })).json();
    assert.equal(web.refused, false, JSON.stringify(web).slice(0, 400));
    const quoted = JSON.stringify(web.proof?.lines || []);
    assert.match(quoted, /100 days/);
    assert.doesNotMatch(quoted, /60 days/);
    // Remove deletes the customer's copy, through the owner's sign-in
    const gone = j.file.id;
    assert.ok(inCustomer().some((f) => f.id === gone));
    assert.equal((await call(`/files/${encodeURIComponent(gone)}`, 'DELETE')).status, 204);
    assert.ok(!inCustomer().some((f) => f.id === gone), 'the removed file is gone from the customer store');
    assert.ok(!(await x.files(t)).some((f) => f.id === gone), 'and from the list');
    // a new website import is refused on a launched bot (it would write into KnowBot's store), with a pointer to Refresh
    const imp = await call('/store', 'POST', { url: 'https://shop.example' });
    assert.equal(imp.status, 409);
    assert.equal((await imp.json()).error.code, 'import_live');
    // the sign-in lapses: the owner is asked to reconnect, nothing is written
    S.kd.auth.revokeAccount('shoes@example.com');
    S.kd.auth.expireAccess();
    const n0 = S.kd.calls.length;
    [s, j] = await x.edit(t, edited.id, '# Returns\n\nNever.\n');
    assert.deepEqual([s, j.error.code], [409, 'kd_reconnect'], JSON.stringify(j));
    const after1 = S.kd.calls.slice(n0).filter((k) => k.url === '/api/v1/ingest' && k.store !== acct.store && !/\/_spec\.json$/.test(k.ingest?.path || ''));
    assert.deepEqual(after1.map((k) => k.ingest?.path || k.store), [], 'no fallback to KnowBot’s store');
  });
});
