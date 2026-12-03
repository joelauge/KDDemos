// Connected stores (server/instances.mjs external buckets): a read-only bucket over a store some other pipeline filled,
// on another KnowDrive deployment. Fakes only: KnowBot's own store is fake-knowdrive.mjs, the connected deployment is
// a second fake below that records every request, and every https://*.knowdrive.ai address is redirected to it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createKnowBotServer } from '../server.mjs';
import { cleanExt } from '../instances.mjs';
import { deslug, citeFromPipeline, KnowDriveRetriever } from '../retrievers.mjs';
import { startFakeKnowDrive } from './fake-knowdrive.mjs';
import { startFakeLLM } from './fake-llm.mjs';
import { _resetQuestions, configureQuestions, flushQuestions } from '../questions.mjs';
import { NOT_IN_DATA } from '../../lib/knowbot.js';
import { main as connectStore, BOT as CONNECT_BOT, BUCKET as CONNECT_BUCKET } from '../../scripts/connect-store.mjs';

delete process.env.KNOWDRIVE_API_KEY;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC_KEY = 'kdpub_TEST_only_9f3c1a7e5b'; // a fake value: the test checks it never leaves the retriever
const STORE = 'vs_6164dda13277488abf2b8c7414f43c23';

// Atoms shaped like the real "Canada" store's search results (tags, breadcrumb metadata, uri-style filenames).
const ATOMS = [
  { file_id: 'file-bc-rta', filename: 'legislation/bc/eng/acts/SBC_2002_c_78.md',
    tags: ['source:huggingface.co', 'via:a2aj', 'jurisdiction:ca-bc', 'doctype:act', 'licence:upstream-kings-printer', 'lang:en', 'collection:legislation'],
    metadata: { type: 'chunk', breadcrumb: 'Residential Tenancy Act > Part 4 — How to End a Tenancy', text_tokens: 120 },
    text: 'Residential Tenancy Act > Part 4 — How to End a Tenancy\nTenant\'s notice\n45 (1) A tenant may end a periodic tenancy by giving the landlord notice to end the tenancy effective on a date that is not earlier than one month after the date the landlord receives the notice.' },
  { file_id: 'file-on-lease', filename: 'forms/on-cfr/residential/2229e_standard-lease_static.pdf',
    tags: ['source:forms.mgcs.gov.on.ca', 'jurisdiction:ca-on', 'doctype:form', 'lang:en'],
    metadata: { type: 'chunk' },
    text: 'Residential Tenancy Agreement (Standard Form of Lease). The landlord must give the tenant a copy of this lease within 21 days after the tenant signs it.' },
  { file_id: 'file-scc-aff', filename: 'procedure/scc/forms/affidavit-of-service.pdf',
    tags: ['title:scc-form-affidavit-of-service', 'source:www.scc-csc.ca', 'jurisdiction:ca', 'court:scc', 'lang:en'],
    metadata: { type: 'chunk', breadcrumb: 'Form 1' },
    text: 'An affidavit of service must be filed with the Registrar of the Supreme Court of Canada within 30 days of service of the application for leave to appeal.' },
];
const STOP = new Set('a an the to of for in on by is are do does i my must how what when who which can give'.split(' '));
const words = (s) => new Set(String(s).toLowerCase().match(/[a-z]+/g)?.filter((w) => w.length > 2 && !STOP.has(w)) || []);

/** The connected KnowDrive deployment: answers reads only; any write would be recorded (and the test fails on it). */
// Knobs (set on the returned object): delayMs before each answer (a slow store), busy = how many searches answer 503
// memory_busy (busyStatus 429 for a rate limit), rejectEffort = answer 400 to a body that carries `effort`,
// noDistance = hybrid hits without a vector distance (the vector branch didn't run).
function startPublicKnowDrive() {
  const calls = [];
  const ctl = { delayMs: 0, busy: 0, busyStatus: 503, rejectEffort: false, noDistance: false };
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'http://x');
      calls.push({ method: req.method, path: url.pathname, search: url.search, auth: req.headers.authorization || '', body: raw, at: Date.now() });
      const json = (status, body) => { if (res.destroyed) return; res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (ctl.delayMs) await new Promise((r) => setTimeout(r, ctl.delayMs));
      if (req.headers.authorization !== `Bearer ${PUBLIC_KEY}`) return json(401, { error: { message: 'unauthorized' } });
      if (req.method === 'POST' && url.pathname === `/api/v1/vector_stores/${STORE}/search`) {
        if (ctl.busy > 0) {
          ctl.busy--;
          return ctl.busyStatus === 429 ? json(429, { error: { message: 'rate limited' } })
            : json(503, { error: 'memory_busy', message: 'The server is under memory pressure; retry shortly' });
        }
        if (ctl.rejectEffort && raw.includes('"effort"')) return json(400, { error: { message: 'unknown field `effort`' } });
        // like production, scope filters are honoured; a hit is close (distance 0.5, similarity 0.75) when it shares
        // two words with the question, far (distance 1.5, similarity 0.25) otherwise
        const b = JSON.parse(raw);
        const f = b.filter || {};
        const q = words(b.query);
        const data = ATOMS.filter((a) => (f.all_of || []).every((t) => a.tags.includes(t)) && (!(f.any_of || []).length || f.any_of.some((t) => a.tags.includes(t)))
          && !(f.none_of || []).some((t) => a.tags.includes(t)))
          .map((a) => { const n = [...words(a.text)].filter((w) => q.has(w)).length; const distance = n >= 2 ? 0.5 - n / 100 : 1.5;
            // like production: vector mode scores by similarity (1 - distance/2), hybrid by rank fusion; hybrid hits
            // carry fts_rank when the full-text side matched
            return { ...a, distance, score: b.mode === 'vector' ? 1 - distance / 2 : 0.03 + n / 1000, ...(b.mode === 'hybrid' ? { fts_rank: n >= 1 ? 1 : null } : {}) }; })
          .filter((a) => b.mode !== 'vector' || a.distance < 1)
          .sort((x, y) => x.distance - y.distance).slice(0, b.max_num_results || 6);
        // one hit outside every scope (no tags at all): KnowBot must drop it (fail closed)
        data.push({ file_id: 'file-untagged', filename: 'stray/untagged.md', metadata: {}, text: 'tenant notice landlord tenancy end periodic', distance: 0.4, score: 1 });
        if (ctl.noDistance) for (const d of data) delete d.distance;
        return json(200, { object: 'vector_store.search_results.page', data });
      }
      json(404, { error: { message: 'not found' } });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, ctl, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((c) => srv.close(() => c())) })));
}

describe('connected stores: read-only external buckets', () => {
  let kd, pub, llm, kb, base, dataDir, logs, origLog;
  const admin = { authorization: 'Bearer dev-admin', 'content-type': 'application/json' };
  const api = (p, init = {}) => fetch(base + p, init);
  const post = (p, body) => api(p, { method: 'POST', headers: admin, body: JSON.stringify(body) });
  const env = () => ({ KNOWDRIVE_BASE_URL: kd.url, KNOWDRIVE_API_KEY: 'own-store-key', KNOWDRIVE_STORE: 'vs_own', KNOWBOT_TRIAL_STORE: 'vs_own_trials',
    KNOWBOT_ADMIN_TOKEN: 'dev-admin', KNOWBOT_SECRET_KEY: 'dev-secret', LLM_BASE_URL: `${llm.url}/v1`, LLM_MODEL: 'fake-qwen', KNOWDRIVE_PUBLIC_API_KEY: PUBLIC_KEY });
  const boot = async () => {
    // a short busy-retry pause keeps the suite quick (the default, 1 s, is checked below)
    const s = createKnowBotServer({ root: ROOT, dataDir, quiet: false, watch: false, env: env(), resolveExtBase: () => pub.url, extOptions: { retryDelayMs: 40 }, studio: { sweep: false } });
    await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
    await s.registry.ready;
    return s;
  };
  const writes = () => pub.calls.filter((c) => !(c.method === 'POST' && /\/search$/.test(c.path)) && c.method !== 'GET');

  before(async () => {
    _resetQuestions(); configureQuestions({ debounceMs: 5 });
    logs = []; origLog = console.log;
    console.log = (...a) => { logs.push(a.map(String).join(' ')); };
    kd = await startFakeKnowDrive({ speed: 20 });
    pub = await startPublicKnowDrive();
    llm = await startFakeLLM({ slowMs: 9000 });
    dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kb-connected-'));
    kb = await boot();
    base = `http://127.0.0.1:${kb.server.address().port}`;
  });
  after(async () => {
    console.log = origLog;
    _resetQuestions();
    await new Promise((r) => kb.server.close(() => r()));
    await kd.close(); await pub.close(); await llm.close();
    await fsp.rm(dataDir, { recursive: true, force: true });
  });

  test('validation: only https KnowDrive hosts, only KnowDrive key variables, known scope keys', async () => {
    const ok = { baseUrl: 'https://public.knowdrive.ai', store: STORE, keyRef: 'KNOWDRIVE_PUBLIC_API_KEY' };
    assert.deepEqual(cleanExt(ok), { ...ok, scope: {} });
    assert.equal(cleanExt({ ...ok, baseUrl: 'https://knowdrive.ai/' }).baseUrl, 'https://knowdrive.ai');
    for (const baseUrl of ['http://public.knowdrive.ai', 'https://knowdrive.ai.evil.com', 'https://evil.com', 'https://evilknowdrive.ai', 'https://public.knowdrive.ai:8443',
      'https://user:pw@public.knowdrive.ai', 'https://public.knowdrive.ai/api', 'https://public.knowdrive.ai?x=1', 'https://knowdrive.ai@evil.com', 'ftp://knowdrive.ai', 'public.knowdrive.ai', '', 'https://127.0.0.1']) {
      assert.throws(() => cleanExt({ ...ok, baseUrl }), /baseUrl/, baseUrl);
    }
    for (const keyRef of ['KNOWBOT_ADMIN_TOKEN', 'STRIPE_SECRET_KEY', 'STRIPE_RESTRICTED_KEY', 'ANTHROPIC_API_KEY', 'knowdrive_public_api_key', 'KNOWDRIVE_PUBLIC_API_KEY_FILE', 'KNOWDRIVE_STORE', '']) {
      assert.throws(() => cleanExt({ ...ok, keyRef }), /keyRef/, keyRef);
    }
    assert.throws(() => cleanExt({ ...ok, store: '../x' }), /store/);
    assert.throws(() => cleanExt({ ...ok, apiKey: 'x' }), /not a connected-store setting/, 'a key can never be passed in');
    assert.throws(() => cleanExt({ ...ok, scope: { tagQuery: 'a AND b' } }), /tagQuery/);
    assert.throws(() => cleanExt({ ...ok, scope: { tagsAll: ['Not A Tag!'] } }), /not a tag/);
    assert.deepEqual(cleanExt({ ...ok, scope: { tagsAll: ['Jurisdiction:CA-ON'], tagsNone: [] } }).scope, { tagsAll: ['jurisdiction:ca-on'] });
    // the same rules through the admin route
    for (const ext of [{ ...ok, baseUrl: 'https://knowdrive.ai.evil.com' }, { ...ok, baseUrl: 'http://public.knowdrive.ai' }, { ...ok, keyRef: 'KNOWBOT_ADMIN_TOKEN' }, { ...ok, keyRef: 'STRIPE_SECRET_KEY' }]) {
      assert.equal((await post('/api/buckets', { id: 'bad', name: 'Bad', source: 'external', ext })).status, 400, JSON.stringify(ext));
    }
    assert.equal((await api('/api/buckets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'X', source: 'external', ext: ok }) })).status, 401, 'admin only');
    assert.equal((await post('/api/buckets', { name: 'Plain', ext: ok })).status, 400, 'ext only with source "external"');
  });

  test('creating the bucket and linking a bot: the key is never stored or returned, and the store sees no writes', async () => {
    const r = await post('/api/buckets', { id: 'canada-public', name: "Canada's Public Data", source: 'external',
      ext: { baseUrl: 'https://public.knowdrive.ai', store: STORE, keyRef: 'KNOWDRIVE_PUBLIC_API_KEY' } });
    assert.equal(r.status, 201);
    const b = await r.json();
    assert.equal(b.source, 'external');
    assert.equal(b.readOnly, true);
    assert.equal(b.tag, undefined, 'no bucket: tag');
    assert.equal(b.keyConfigured, true);
    assert.deepEqual(b.ext, { baseUrl: 'https://public.knowdrive.ai', store: STORE, keyRef: 'KNOWDRIVE_PUBLIC_API_KEY', scope: {} });
    const bot = await post('/api/instances', { id: 'canada-public-data', name: "Canada's Public Data", botName: "Canada's Public Data", org: "Canada's Public Data",
      guards: 'store', minSimilarity: 0.6, greeting: 'Ask about Canadian laws.', buckets: [{ id: 'canada-public' }] });
    assert.equal(bot.status, 201);
    await post('/api/buckets', { id: 'ontario-forms', name: 'Ontario forms', source: 'external',
      ext: { baseUrl: 'https://public.knowdrive.ai', store: STORE, keyRef: 'KNOWDRIVE_PUBLIC_API_KEY', scope: { tagsAll: ['jurisdiction:ca-on'], tagsAny: ['doctype:form', 'doctype:act'], tagsNone: ['lang:fr'] } } });
    await post('/api/instances', { id: 'ontario-bot', name: 'Ontario bot', minSimilarity: 0.6, buckets: ['ontario-forms'] });
    await kb.registry.botTagging;
    // PATCH: the settings can change (still validated), the kind and tag cannot
    assert.equal((await api('/api/buckets/ontario-forms', { method: 'PATCH', headers: admin, body: JSON.stringify({ ext: { baseUrl: 'https://evil.com', store: STORE, keyRef: 'KNOWDRIVE_PUBLIC_API_KEY' } }) })).status, 400);
    assert.equal((await api('/api/buckets/ontario-forms', { method: 'PATCH', headers: admin, body: JSON.stringify({ tag: 'ontario-forms' }) })).status, 400);
    const p = await api('/api/buckets/ontario-forms', { method: 'PATCH', headers: admin, body: JSON.stringify({ name: 'Ontario forms and acts' }) });
    assert.equal(p.status, 200);
    assert.equal((await p.json()).ext.scope.tagsAll[0], 'jurisdiction:ca-on');
    for (const route of ['/api/instances', '/api/buckets', '/api/graph', '/api/buckets/canada-public']) {
      const text = await (await api(route, { headers: admin })).text();
      assert.ok(!text.includes(PUBLIC_KEY), `${route} never shows the key`);
    }
    const saved = [...kd.files.values()].find((f) => f.filename === 'knowbot/_config/instances.json');
    assert.ok(saved, 'the registry is in KnowBot\'s own store');
    const doc = saved.raw ?? saved.text;
    assert.ok(doc.includes('KNOWDRIVE_PUBLIC_API_KEY') && !doc.includes(PUBLIC_KEY), 'the registry names the key, never holds it');
    assert.ok(!kd.calls.some((c) => /batch_tags/.test(c.url || c.path || '') && /canada-public|ontario/.test(c.body || c.raw || '')), 'no bot: tags for a connected store, even in KnowBot\'s own store');
    assert.deepEqual(writes(), [], 'the connected store saw nothing at all but reads');
  });

  test('whole-store search sends no bucket: filter; a scoped bucket sends its scope tags; every hit is checked', async () => {
    const n = pub.calls.length;
    const j = await (await post('/api/search', { query: 'tenant notice end periodic tenancy', instance: 'canada-public-data' })).json();
    const searches = pub.calls.slice(n).filter((c) => /\/search$/.test(c.path));
    assert.ok(searches.length >= 1);
    for (const c of searches) {
      assert.equal(c.auth, `Bearer ${PUBLIC_KEY}`, 'the key read from env at search time');
      const body = JSON.parse(c.body);
      assert.ok(!c.body.includes('bucket:'), 'no bucket: filter on a whole store');
      assert.equal(body.filter.all_of, undefined);
      assert.equal(body.filter.any_of, undefined);
      assert.deepEqual(body.filter.none_of, ['kind:config', 'questions']);
      assert.equal(body.fields, 'tags,uri,score,text,file_id,metadata');
    }
    assert.ok(j.results.length >= 1);
    assert.ok(!j.results.some((r) => r.filename === 'stray/untagged.md'), 'a hit without tags is dropped (fail closed)');
    const top = j.results.find((r) => r.file_id === 'file-bc-rta');
    assert.equal(top.title, 'Residential Tenancy Act', 'title from the breadcrumb');
    assert.equal(top.sourceLabel, 'huggingface.co (via a2aj)');
    assert.equal(top.filename, 'legislation/bc/eng/acts/SBC_2002_c_78.md', 'the path is kept');

    const m = pub.calls.length;
    const s = await (await post('/api/search', { query: 'landlord tenant lease copy signs', instance: 'ontario-bot' })).json();
    const sb = pub.calls.slice(m).filter((c) => /\/search$/.test(c.path)).map((c) => JSON.parse(c.body));
    assert.ok(sb.length >= 1);
    for (const body of sb) {
      assert.deepEqual(body.filter.all_of, ['jurisdiction:ca-on']);
      assert.deepEqual(body.filter.any_of, ['doctype:form', 'doctype:act']);
      assert.deepEqual(body.filter.none_of, ['kind:config', 'questions', 'lang:fr']);
    }
    assert.deepEqual(s.results.map((r) => r.file_id), ['file-on-lease'], 'only the scope, never the untagged stray');
    assert.equal(s.results[0].title, '2229e standard lease static', 'no title tag or breadcrumb: the file name');
    assert.equal(s.results[0].sourceLabel, 'forms.mgcs.gov.on.ca');
    assert.deepEqual(writes(), []);
  });

  test('citations from pipeline metadata: title: tag de-slugged, breadcrumb, file name; source label from source:<host>', () => {
    assert.equal(deslug('scc-form-affidavit-of-service'), 'SCC form affidavit of service');
    assert.equal(deslug('ei-regular-benefits'), 'EI regular benefits');
    assert.deepEqual(citeFromPipeline(ATOMS[2].tags, ATOMS[2].metadata, ATOMS[2].filename), { title: 'SCC form affidavit of service', sourceLabel: 'scc-csc.ca' });
    assert.deepEqual(citeFromPipeline(ATOMS[0].tags, ATOMS[0].metadata, ATOMS[0].filename), { title: 'Residential Tenancy Act', sourceLabel: 'huggingface.co (via a2aj)' });
    assert.deepEqual(citeFromPipeline([], {}, 'a/b/SBC_2002_c_78.md'), { title: 'SBC 2002 c 78', sourceLabel: null });
  });

  test('file routes refuse a connected store with 409 read_only, before any store call', async () => {
    const n = pub.calls.length, own = kd.calls.length;
    const tries = [
      ['GET', '/api/buckets/canada-public/files'],
      ['POST', '/api/buckets/canada-public/files', { 'x-filename': 'x.md', 'content-type': 'text/markdown' }, '# x'],
      ['DELETE', '/api/buckets/canada-public/files/file-bc-rta'],
      ['PATCH', '/api/buckets/canada-public/files/file-bc-rta', { 'content-type': 'application/json' }, '{"folders":["a"]}'],
      ['GET', '/api/buckets/canada-public/files/file-bc-rta/atoms'],
      ['GET', '/api/buckets/canada-public/tags'],
    ];
    for (const [method, p, h = {}, body] of tries) {
      const r = await api(p, { method, headers: { authorization: admin.authorization, ...h }, ...(body ? { body } : {}) });
      assert.equal(r.status, 409, `${method} ${p}`);
      assert.equal((await r.json()).error.code, 'read_only', `${method} ${p}`);
    }
    assert.equal(pub.calls.length, n, 'the connected store is never called');
    assert.ok(!kd.calls.slice(own).some((c) => c.method === 'DELETE' || /ingest|batch_tags/.test(c.url || c.path || '')), 'nothing written for it in KnowBot\'s store either');
  });

  test('/v1/bots/:id/chat answers from the connected store with titled, labelled citations; refuses when nothing matches', async () => {
    const kr = await post('/api/instances/canada-public-data/keys', { name: 'test' });
    assert.equal(kr.status, 201);
    const K = (await kr.json()).key;
    const auth = { authorization: `Bearer ${K}`, 'content-type': 'application/json' };
    const r = await api('/v1/bots/canada-public-data/chat', { method: 'POST', headers: auth, body: JSON.stringify({ question: 'How much notice must a tenant give the landlord to end a periodic tenancy?' }) });
    assert.equal(r.status, 200);
    const text = await r.text();
    const j = JSON.parse(text);
    assert.equal(j.refused, false, j.answer);
    assert.ok(j.citations.length >= 1);
    const c = j.citations.find((x) => x.file === 'legislation/bc/eng/acts/SBC_2002_c_78.md');
    assert.ok(c, JSON.stringify(j.citations));
    assert.equal(c.title, 'Residential Tenancy Act');
    assert.equal(c.sourceLabel, 'huggingface.co (via a2aj)');
    assert.equal(c.url, undefined, 'no link yet (the source viewer is phase 3)');
    assert.ok(!text.includes(PUBLIC_KEY), 'never in an answer');

    const off = await (await api('/v1/bots/canada-public-data/chat', { method: 'POST', headers: auth, body: JSON.stringify({ question: 'What is the best recipe for chocolate chip cookies?' }) })).json();
    assert.equal(off.refused, true);
    assert.equal(off.answer, NOT_IN_DATA);
    assert.equal(off.answer, "Looks like we don't have that in our files.");
    assert.deepEqual(off.citations, []);
    await flushQuestions();
    assert.deepEqual(writes(), [], 'answering only searched');
  });

  // ---------------------------------------------------------------- search timeouts on a big connected store
  const searchesSince = (n) => pub.calls.slice(n).filter((c) => c.method === 'POST' && /\/search$/.test(c.path));
  const chatKey = async () => (await (await post('/api/instances/canada-public-data/keys', { name: 'timeouts' })).json()).key;
  const ask = async (K, question) => (await api('/v1/bots/canada-public-data/chat', { method: 'POST', headers: { authorization: `Bearer ${K}`, 'content-type': 'application/json' }, body: JSON.stringify({ question }) })).json();
  const Q = 'How much notice must a tenant give the landlord to end a periodic tenancy?';
  const extRetriever = (o = {}) => new KnowDriveRetriever({ baseUrl: pub.url, apiKey: () => PUBLIC_KEY, store: STORE, tag: null, prefix: '', dirFilter: false, prefixFilter: false,
    exclude: ['kind:config', 'questions'], local: null, minSimilarity: 0.6, cards: false, citeFromTags: true, external: true, retryDelayMs: 20, logger: (m) => logs.push(m), ...o });

  test('a connected store: exactly ONE light search per question (hybrid, effort low, 12 results, citation fields only)', async () => {
    const K = await chatKey();
    const n = pub.calls.length;
    const j = await ask(K, Q);
    assert.equal(j.refused, false, j.answer);
    assert.ok(j.citations.some((c) => c.file === 'legislation/bc/eng/acts/SBC_2002_c_78.md'));
    const s = searchesSince(n);
    assert.equal(s.length, 1, `one search request per question, got ${s.length}: ${s.map((c) => c.body).join(' | ')}`);
    const body = JSON.parse(s[0].body);
    assert.deepEqual(body, { query: Q, max_num_results: 12, mode: 'hybrid', text: 'raw', fields: 'tags,uri,score,text,file_id,metadata',
      filter: { none_of: ['kind:config', 'questions'] }, effort: 'low' });
    // off-topic: the floor read from the same one search's distances refuses it
    const m = pub.calls.length;
    const off = await ask(K, 'What is the best recipe for chocolate chip cookies?');
    assert.equal(off.refused, true);
    assert.equal(searchesSince(m).length, 1);
    // /api/search too
    const k = pub.calls.length;
    await post('/api/search', { query: 'tenant notice end periodic tenancy', instance: 'canada-public-data' });
    assert.equal(searchesSince(k).length, 1);
  });

  test('a busy connected store (one 503 memory_busy) is retried once and the question is answered: exactly 2 requests', async () => {
    const K = await chatKey();
    const n = pub.calls.length;
    pub.ctl.busy = 1;
    try {
      const j = await ask(K, Q);
      assert.equal(j.refused, false, j.answer);
      assert.ok(j.citations.length >= 1);
      const s = searchesSince(n);
      assert.equal(s.length, 2, 'the busy answer, then one retry');
      assert.equal(s[0].body, s[1].body, 'the same request again');
      assert.ok(s[1].at - s[0].at >= 30, 'after a pause');
      // busy twice: no third try, the bot refuses instead of answering from nothing
      const m = pub.calls.length;
      pub.ctl.busy = 2;
      const again = await ask(K, Q);
      assert.equal(again.refused, true);
      assert.equal(searchesSince(m).length, 2);
    } finally { pub.ctl.busy = 0; }
    // 429 is retried the same way; the default pause is about a second
    const r = extRetriever();
    pub.ctl.busy = 1; pub.ctl.busyStatus = 429;
    try {
      const m = pub.calls.length;
      const res = await r.search('tenant notice end periodic tenancy', 6);
      assert.equal(res.source, 'knowdrive');
      assert.ok(res.results.length >= 1);
      assert.equal(searchesSince(m).length, 2);
    } finally { pub.ctl.busy = 0; pub.ctl.busyStatus = 503; }
    assert.equal(new KnowDriveRetriever({ store: STORE, local: null, external: true }).retryDelayMs, 1000);
  });

  test('timeouts: a connected store waits 20 s by default (ext.timeoutMs, 2000..30000); KnowBot\'s own buckets keep 8 s', async () => {
    const reg = kb.registry;
    assert.equal(reg.bucketRetriever(reg.bucket('canada-public'), 0.6).timeoutMs, 20000);
    // a slow store (scaled down: 250 ms against a 1 s connected-store deadline and a 100 ms own-store deadline, the
    // same shape as a 9 s answer against 20 s and 8 s)
    pub.ctl.delayMs = 250;
    try {
      const slowOk = await extRetriever({ timeoutMs: 1000 }).search('tenant notice end periodic tenancy', 6);
      assert.equal(slowOk.source, 'knowdrive', slowOk.error);
      assert.ok(slowOk.results.some((x) => x.file_id === 'file-bc-rta'));
      const internal = extRetriever({ external: false, timeoutMs: 100 });
      const t0 = Date.now();
      const slowFail = await internal.search('tenant notice end periodic tenancy', 6);
      assert.equal(slowFail.source, 'error');
      assert.ok(Date.now() - t0 < 240, 'gave up at its own deadline');
      assert.ok(logs.some((l) => /knowDrive search failed \(timeout\)/.test(l)));
      // the visitor leaving aborts the search at once
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 30);
      const t1 = Date.now();
      const gone = await extRetriever({ timeoutMs: 5000 }).search('tenant notice end periodic tenancy', 6, ac.signal);
      assert.equal(gone.source, 'error');
      assert.ok(Date.now() - t1 < 200, 'aborted with the request');
    } finally { pub.ctl.delayMs = 0; }
    // the setting: validated, stored only when set, used by the bucket's retriever
    const ok = { baseUrl: 'https://public.knowdrive.ai', store: STORE, keyRef: 'KNOWDRIVE_PUBLIC_API_KEY' };
    assert.equal(cleanExt(ok).timeoutMs, undefined);
    assert.equal(cleanExt({ ...ok, timeoutMs: 5000 }).timeoutMs, 5000);
    for (const timeoutMs of [1999, 30001, 'soon', 2500.5, -1]) assert.throws(() => cleanExt({ ...ok, timeoutMs }), /timeoutMs/, String(timeoutMs));
    const c = await post('/api/buckets', { id: 'canada-slow', name: 'Canada (slow)', source: 'external', ext: { ...ok, timeoutMs: 25000 } });
    assert.equal(c.status, 201);
    assert.equal((await c.json()).ext.timeoutMs, 25000);
    assert.equal(reg.bucketRetriever(reg.bucket('canada-slow'), 0.6).timeoutMs, 25000);
    assert.equal((await api('/api/buckets/canada-slow', { method: 'PATCH', headers: admin, body: JSON.stringify({ ext: { ...ok, timeoutMs: 40000 } }) })).status, 400);
    await api('/api/buckets/canada-slow', { method: 'DELETE', headers: admin });
  });

  test('effort: a deployment that rejects it (400) is asked once more without it, and not again', async () => {
    const r = extRetriever();
    pub.ctl.rejectEffort = true;
    try {
      const n = pub.calls.length;
      const res = await r.search('tenant notice end periodic tenancy', 6);
      assert.equal(res.source, 'knowdrive');
      const s = searchesSince(n);
      assert.equal(s.length, 2);
      assert.equal(JSON.parse(s[0].body).effort, 'low');
      assert.equal(JSON.parse(s[1].body).effort, undefined);
      const m = pub.calls.length;
      await r.withMask({ require: [] }).search('tenant notice end periodic tenancy', 6);
      const s2 = searchesSince(m);
      assert.equal(s2.length, 1);
      assert.equal(JSON.parse(s2[0].body).effort, undefined, 'remembered');
    } finally { pub.ctl.rejectEffort = false; }
  });

  test('the floor from the hybrid hits: similarity = 1 - distance/2; without distances only full-text matches stay', async () => {
    const r = extRetriever();
    const on = await r.search('tenant notice end periodic tenancy', 6);
    assert.ok(on.floor.top >= 0.6);
    const hit = on.results.find((x) => x.file_id === 'file-bc-rta');
    assert.ok(Math.abs(hit.similarity - (1 - (0.5 - 4 / 100) / 2)) < 0.02, String(hit.similarity));
    const off = await r.search('chocolate chip cookies recipe', 6);
    assert.deepEqual(off.results, []);
    assert.ok(off.floor.top < 0.6);
    pub.ctl.noDistance = true;
    try {
      const fts = await r.search('affidavit service registrar', 6);
      assert.deepEqual(fts.results.map((x) => x.file_id), ['file-scc-aff'], 'only the hit the full-text side matched');
      assert.equal(fts.floor.top, null, 'no distance: the floor is unknown');
      assert.equal(fts.results[0].similarity, undefined);
    } finally { pub.ctl.noDistance = false; }
  });

  test('KnowBot\'s own buckets are unchanged: hybrid + vector, the same request bodies, 8 s', async () => {
    const b = await post('/api/buckets', { id: 'own-docs', name: 'Own docs' });
    assert.equal(b.status, 201);
    assert.equal((await post('/api/instances', { id: 'own-bot', name: 'Own bot', minSimilarity: 0.6, buckets: ['own-docs'] })).status, 201);
    const reg = kb.registry;
    const r = reg.bucketRetriever(reg.bucket('own-docs'), 0.6);
    assert.equal(r.timeoutMs, 8000);
    assert.equal(r.external, false);
    assert.equal(r.oneSearch, false);
    const n = kd.calls.length;
    await post('/api/search', { query: 'own docs question', instance: 'own-bot' });
    const bodies = kd.calls.slice(n).filter((c) => /\/search$/.test(c.url) && c.body?.query === 'own docs question').map((c) => c.body).sort((x, y) => x.mode.localeCompare(y.mode));
    assert.deepEqual(bodies, [
      { query: 'own docs question', max_num_results: 6, mode: 'hybrid', text: 'raw', fields: 'tags,uri,score,text,file_id,metadata', filter: { all_of: ['bucket:own-docs'], none_of: ['kind:config', 'questions'] } },
      { query: 'own docs question', max_num_results: 5, mode: 'vector', text: 'raw', fields: 'tags,uri,score,text,file_id,metadata', filter: { all_of: ['bucket:own-docs'], none_of: ['kind:config', 'questions'] } },
    ]);
    await api('/api/instances/own-bot', { method: 'DELETE', headers: admin });
    await api('/api/buckets/own-docs', { method: 'DELETE', headers: admin });
  });

  test('a restart (registry load, tag migration, full bot-tag sync) never writes to the connected store', async () => {
    const n = pub.calls.length;
    const kb2 = await boot();
    try {
      await kb2.registry.migration;
      await kb2.registry.botTagging;
      const list = await (await fetch(`http://127.0.0.1:${kb2.server.address().port}/api/buckets`)).json();
      const b = list.buckets.find((x) => x.id === 'canada-public');
      assert.equal(b.source, 'external', 'reloaded from the registry');
      assert.equal(b.keyConfigured, true);
      const j = await (await fetch(`http://127.0.0.1:${kb2.server.address().port}/api/search`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'tenant notice end periodic tenancy', instance: 'canada-public-data' }) })).json();
      assert.ok(j.results.some((r) => r.file_id === 'file-bc-rta'));
    } finally { await new Promise((r) => kb2.server.close(() => r())); }
    assert.ok(pub.calls.slice(n).every((c) => c.method === 'POST' && /\/search$/.test(c.path)), 'only searches after a restart');
    assert.deepEqual(writes(), []);
  });

  test('without its key a connected store refuses instead of answering, and says which variable is missing (never a value)', async () => {
    const reg = kb.registry;
    const saved = reg.env.KNOWDRIVE_PUBLIC_API_KEY;
    reg.env.KNOWDRIVE_PUBLIC_API_KEY = '';
    reg.retrievers.clear();
    try {
      const list = await (await api('/api/buckets')).json();
      assert.equal(list.buckets.find((x) => x.id === 'canada-public').keyConfigured, false);
      const n = pub.calls.length;
      const j = await (await post('/api/search', { query: 'tenant notice end periodic tenancy', instance: 'canada-public-data' })).json();
      assert.deepEqual(j.results, []);
      assert.equal(pub.calls.length, n, 'no request without a key');
    } finally { reg.env.KNOWDRIVE_PUBLIC_API_KEY = saved; reg.retrievers.clear(); }
  });

  test('scripts/connect-store.mjs: creates the Canada bucket and bot, then updates them in place (idempotent), with a sanity answer', async () => {
    // the test bucket above is the script's own id: start from a clean slate
    await api('/api/instances/canada-public-data', { method: 'DELETE', headers: admin });
    await api('/api/buckets/canada-public', { method: 'DELETE', headers: admin });
    const run = async () => { const out = []; const code = await connectStore({ api: base, token: 'dev-admin', dryRun: false, log: (...a) => out.push(a.join(' ')),
      // the fake model reads "how much" as a price question, so the script's own question is reworded for it
      question: 'What notice must a tenant give the landlord to end a periodic tenancy?' });
      return { code, out: out.join('\n') };
    };
    const first = await run();
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /bucket canada-public: created/);
    assert.match(first.out, /bot canada-public-data: created/);
    assert.match(first.out, /key on the server: set/);
    assert.match(first.out, /answered/);
    assert.match(first.out, /\[1\] Residential Tenancy Act \(huggingface\.co \(via a2aj\)\)/, first.out);
    assert.ok(!first.out.includes('dev-admin') && !first.out.includes(PUBLIC_KEY), 'never prints a secret');
    const again = await run();
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /bucket canada-public: updated/);
    assert.match(again.out, /bot canada-public-data: updated/);
    const bots = (await (await api('/api/instances')).json()).instances.filter((b) => b.id === CONNECT_BOT.id);
    assert.equal(bots.length, 1);
    assert.equal(bots[0].subtitle, 'Information Only - Not legal advice');
    assert.deepEqual(bots[0].starters, CONNECT_BOT.starters);
    assert.equal(bots[0].guards, 'store');
    const bucket = (await (await api('/api/buckets')).json()).buckets.find((b) => b.id === CONNECT_BUCKET.id);
    assert.deepEqual(bucket.ext, CONNECT_BUCKET.ext);
    for (const t of [CONNECT_BOT.greeting, CONNECT_BOT.subtitle, CONNECT_BOT.instructions, ...CONNECT_BOT.starters]) assert.ok(!t.includes('\u2014'), `no em dash: ${t}`);
    assert.deepEqual(writes(), []);
  });

  test('the key is never logged or written to KnowBot\'s data', async () => {
    await flushQuestions();
    assert.ok(logs.length > 0, 'the server did log');
    assert.ok(!logs.some((l) => l.includes(PUBLIC_KEY)), 'not in any log line');
    for (const f of kd.files.values()) assert.ok(!String(f.raw ?? f.text ?? '').includes(PUBLIC_KEY), `not in ${f.filename}`);
    const walk = async (d) => (await fsp.readdir(d, { withFileTypes: true })).flatMap((e) => [path.join(d, e.name), e.isDirectory()]);
    const files = [];
    const stack = [dataDir];
    while (stack.length) {
      const d = stack.pop();
      for (let i = 0, a = await walk(d); i < a.length; i += 2) (a[i + 1] ? stack : files).push(a[i]);
    }
    for (const f of files) assert.ok(!(await fsp.readFile(f, 'utf8')).includes(PUBLIC_KEY), `not in ${f}`);
  });
});
