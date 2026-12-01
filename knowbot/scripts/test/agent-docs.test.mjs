// The AI-agent files (/llms.txt, /llms-full.txt, /robots.txt, /sitemap.xml) stay true:
//   1. they are exactly what scripts/agent-docs/build.mjs writes from scripts/agent-docs/walkthrough.mjs (no drift);
//   2. llms.txt follows the llms.txt convention, robots.txt holds only valid directives, no file uses an em dash;
//   3. every call of the walk-through runs, in the documented order, against the dev server (fake KnowDrive and model),
//      and every response field the docs name is there;
//   4. every link in them (and the landing page's pointers to them) resolves on the dev server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startDevServer } from '../../studio/test/dev-server.mjs';
import { STEPS, USE, SITE, API, REFUSAL } from '../agent-docs/walkthrough.mjs';
import { ROOT, FILES, stale, SITEMAP_PATHS } from '../agent-docs/build.mjs';
import { SURFACE_IDS as LINE_IDS, websiteLineText } from '../../lib/website-line.js';
import { SURFACE_IDS } from '../../studio/surfaces.js';

const read = (f) => readFileSync(join(ROOT, f), 'utf8');

test('the agent files are generated from the walk-through (run `npm run agent-docs` after changing it)', () => {
  assert.deepEqual(stale(), []);
});

test('no em dashes, and the refusal sentence is the real one', () => {
  for (const f of FILES) assert.ok(!/[—]/.test(read(f)), `${f} has an em dash`);
  assert.ok(read('llms-full.txt').includes(REFUSAL));
  assert.equal(REFUSAL, "Looks like we don't have that in our files.");
});

test('llms.txt follows the convention: H1, one blockquote paragraph, then sections of links', () => {
  const lines = read('llms.txt').split('\n');
  assert.match(lines[0], /^# \S/);
  assert.equal(lines[1], '');
  assert.match(lines[2], /^> \S/);
  assert.equal(lines[3], '', 'the summary is one paragraph');
  assert.equal(lines.filter((l) => /^# /.test(l)).length, 1, 'one H1');
  const h2 = lines.filter((l) => /^## /.test(l));
  assert.ok(h2.includes('## Start here') && h2.includes('## Optional'), h2.join(' | '));
  const links = lines.filter((l) => /^- \[[^\]]+\]\(https:\/\/[^)\s]+\)(?::\s\S.*)?$/.test(l));
  assert.ok(links.length >= 5, 'link lines "- [name](url): notes"');
  assert.ok(links.some((l) => l.includes(`(${SITE}/llms-full.txt)`)), 'links the full walk-through');
  assert.ok(read('llms-full.txt').startsWith('# '), 'llms-full.txt is Markdown too');
});

test('robots.txt is valid: only comments, User-agent, Allow, Disallow and Sitemap; the walk-through rides along as comments', () => {
  const t = read('robots.txt');
  const lines = t.split('\n');
  let agent = false;
  for (const [i, l] of lines.entries()) {
    if (l === '' || l.startsWith('#')) continue;
    const m = /^(User-agent|Allow|Disallow|Sitemap):[ \t]*(\S*)$/.exec(l);
    assert.ok(m, `line ${i + 1} is not a robots.txt directive: ${l}`);
    if (m[1] === 'User-agent') agent = true;
    else if (m[1] === 'Sitemap') assert.match(m[2], /^https:\/\/\S+$/, 'Sitemap takes an absolute URL');
    else { assert.ok(agent, 'Allow/Disallow only inside a User-agent group'); assert.ok(m[2] === '' || m[2].startsWith('/'), `path: ${l}`); }
  }
  assert.ok(lines.includes('User-agent: *') && lines.includes('Allow: /'), 'the public site is allowed');
  assert.ok(lines.includes(`Sitemap: ${SITE}/sitemap.xml`));
  assert.ok(!lines.some((l) => /^Disallow:\s*\/(?:llms|lib|site|robots|sitemap)/.test(l) || l === 'Disallow: /'), 'nothing agents need is disallowed');
  assert.ok(lines.slice(0, 3).some((l) => l.includes(`${SITE}/llms.txt`) && l.includes(`${SITE}/llms-full.txt`)), 'points to the agent files at the top');
  const comments = lines.filter((l) => l.startsWith('#')).map((l) => l.replace(/^# ?/, '')).join('\n');
  assert.ok(comments.includes(read('llms-full.txt').trimEnd()), 'the full walk-through is in the comments');
});

test('the website line module lists the same surfaces as the Studio', () => {
  assert.deepEqual(LINE_IDS, SURFACE_IDS);
});

test('the landing page and the 404 page point agents to the files', () => {
  const html = read('index.html');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<link rel="alternate" type="text\/markdown" href="\.\/llms\.txt" title="[^"]+">/);
  assert.match(head, /<link rel="alternate" type="text\/markdown" href="\.\/llms-full\.txt" title="[^"]+">/);
  assert.match(head, /<meta name="description" content="[^"]*llms\.txt[^"]*">/);
  const body = html.slice(html.indexOf('<body>'));
  assert.ok(body.indexOf('llms.txt') > -1 && body.indexOf('llms.txt') < body.indexOf('id="kl-landing"'), 'the pointer comes before the landing in the body');
  assert.match(read('404.html'), /href="\/llms\.txt"/);
});

// ------------------------------------------------------------------------------------------- the live walk-through
let S;
before(async () => { S = await startDevServer({ speed: 20 }); });
after(async () => { await S?.close(); });

/** Placeholder values; the production bases point at the dev server. */
const V = {};
const sub = (s) => String(s).replaceAll(API, S.url).replaceAll(SITE, S.url).replace(/\{([A-Z_]+)\}/g, (m, k) => (k in V ? V[k] : m));
const subDeep = (x) => (typeof x === 'string' ? sub(x) : Array.isArray(x) ? x.map(subDeep) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, subDeep(v)])) : x);

function sseEvents(text) {
  const out = [];
  for (const block of text.split(/\n\n+/)) {
    const ev = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (ev && data != null) { let d; try { d = JSON.parse(data); } catch { d = data; } out.push({ event: ev, data: d }); }
  }
  return out;
}
/** Runs one documented call (with body overrides for the test only where the docs show a template). */
async function run(call, { body } = {}) {
  const headers = {};
  if (call.auth === 'token') headers.authorization = `Bearer ${V.TOKEN}`;
  if (call.auth === 'key') headers.authorization = `Bearer ${V.TRIAL_KEY}`;
  for (const [k, v] of Object.entries(call.headers || {})) headers[k] = sub(v);
  const payload = body !== undefined ? JSON.stringify(body) : call.body !== undefined ? JSON.stringify(subDeep(call.body)) : call.raw ? call.raw.text : undefined;
  const r = await fetch(sub(`${API}${call.path}`), { method: call.method, headers, body: payload });
  const text = await r.text();
  assert.equal(r.status, call.status, `${call.id}: ${call.method} ${call.path} -> ${r.status} ${text.slice(0, 300)}`);
  if (call.sse) {
    assert.match(r.headers.get('content-type') || '', /text\/event-stream/, `${call.id} streams`);
    const evs = sseEvents(text);
    const hit = evs.filter((e) => e.event === call.sse).pop();
    assert.ok(hit, `${call.id}: no "${call.sse}" event in ${evs.map((e) => e.event).join(',')}`);
    return hit.data;
  }
  return JSON.parse(text);
}
/** Every documented field path is present (it may be null). a.b, list[].x = the first item of list. */
function hasFields(call, data) {
  for (const [p] of call.fields) {
    let cur = data;
    const segs = p.split('.');
    segs.forEach((seg, i) => {
      const arr = seg.endsWith('[]');
      const key = arr ? seg.slice(0, -2) : seg;
      assert.ok(cur && typeof cur === 'object' && key in cur, `${call.id}: field ${p} is missing (at ${key}) in ${JSON.stringify(data).slice(0, 400)}`);
      cur = cur[key];
      if (arr) { assert.ok(Array.isArray(cur) && cur.length, `${call.id}: ${p}: ${key} is not a non-empty list`); cur = cur[0]; }
      else if (i < segs.length - 1 && cur === null) assert.fail(`${call.id}: ${p}: ${key} is null`);
    });
  }
}
const save = (call, data) => { for (const [k, p] of Object.entries(call.save || {})) V[k] = p.split('.').reduce((o, x) => o?.[x], data); };

test('every call of the walk-through runs in order on the dev server, with every documented field', { timeout: 240000 }, async () => {
  V.WEBSITE = S.shopUrl; V.OWNER_EMAIL = 'owner@example.com';
  const ran = [], skipped = [];
  const out = {};
  let questions = null, score = null;
  for (const call of [...STEPS.flatMap((s) => s.calls), ...USE.calls]) {
    if (call.test?.skip) { skipped.push(call.id); continue; }
    let data;
    if (call.test?.poll) {
      // documented: poll until every enabled file is ready or failed
      const until = Date.now() + 90000;
      for (;;) {
        data = await run(call);
        const files = data.files.filter((f) => f.enabled);
        if (files.length && files.every((f) => f.stage === 'ready' || f.stage === 'failed')) break;
        assert.ok(Date.now() < until, `files never finished: ${files.map((f) => `${f.name}:${f.stage}`).join(', ')}`);
        await new Promise((r) => setTimeout(r, 500));
      }
      assert.ok(data.files.some((f) => f.stage === 'ready'));
      assert.ok(data.files.some((f) => f.name === 'returns-policy.md'), 'the uploaded file is listed');
    } else if (call.test?.loop) {
      // documented: one ask per proof question and per probe; score them as the docs say
      assert.ok(questions?.proof?.length && questions?.probes?.length, 'the Proof Run has questions');
      score = { answered: 0, total: 0, refused: 0, probes: 0, unsupported: 0 };
      for (const q of questions.proof) {
        V.QUESTION = q.q; data = await run(call); hasFields(call, data);
        score.total++; score.unsupported += data.proof?.unsupported || 0;
        if (data.status === 'grounded' && (data.proof?.unsupported || 0) === 0) score.answered++;
      }
      for (const q of questions.probes) {
        V.QUESTION = q.q; data = await run(call);
        score.probes++; if (data.refused === true) score.refused++;
      }
      assert.ok(score.answered > 0 && score.refused > 0, JSON.stringify(score));
    } else if (call.id === 'confirm') {
      // a visitor's browser loads the owner's page with the website line: the line reads the bot's switches from there
      await fetch(sub(`${API}/api/v1/channels/{BOT_ID}`), { headers: { origin: 'https://www.lumen-bikes.example' } });
      const until = Date.now() + 10000;
      do { data = await run(call); if (data.seen) break; await new Promise((r) => setTimeout(r, 200)); } while (Date.now() < until);
      assert.equal(data.seen?.host, 'www.lumen-bikes.example', 'the site the line ran on is seen');
    } else if (call.id === 'proofDone') {
      data = await run(call, { body: { event: { type: 'proof_done', data: { score } } } });
    } else {
      data = await run(call);
    }
    hasFields(call, data);
    save(call, data);
    out[call.id] = data;
    if (call.id === 'questions') questions = data;
    ran.push(call.id);
  }
  // the calls the docs say an agent cannot run here are only these, each with a reason
  assert.deepEqual(skipped, ['crmConnect']);
  assert.ok(ran.length >= 30, `ran ${ran.length} calls`);

  // what the docs promise about the answers
  assert.equal(out.create.trialId, V.BOT_ID);
  assert.equal(out.ask.status, 'grounded');
  assert.ok(out.ask.citations.length > 0 && out.ask.proof.unsupported === 0);
  assert.equal(out.askRefuse.refused, true);
  assert.equal(out.askRefuse.text, REFUSAL);
  assert.equal(out.proofRead.proof.total, score.total + score.probes);
  assert.equal(out.proofRead.proof.passed, score.answered + score.refused);
  // the website line is the Studio's own line for this bot, with the features of step 7
  const w = out.devkey.website;
  assert.equal(w.line, websiteLineText({ siteBase: `${S.url}/`, apiBase: S.url, botId: V.BOT_ID, surfaces: ['webchat', 'webvoice', 'site'], key: V.TRIAL_KEY }));
  assert.ok(w.line.includes(`data-bot="${V.BOT_ID}"`) && w.chat && w.voice && w.homepage);
  assert.ok(!w.line.includes(V.TOKEN) && !w.line.includes(V.RESTORE_KEY), 'the line never carries the bearer token or restore key');
  assert.equal((await fetch(w.script)).status, 200, 'the script the line loads exists');
  assert.equal(out.handoff.shareLink, `${S.url}/?t=${encodeURIComponent(V.BOT_ID)}&k=${encodeURIComponent(out.handoff.restoreKey)}`);
  assert.equal(out.confirm.converted, false);
  assert.equal(out.useOpenai.choices[0].message.content.length > 0, true);

  // a run with a failed answer is recorded as failed (passed < total), never as a shorter, partial run
  const proofDone = STEPS.flatMap((s) => s.calls).find((c) => c.id === 'proofDone');
  const proofRead = STEPS.flatMap((s) => s.calls).find((c) => c.id === 'proofRead');
  await run(proofDone, { body: { event: { type: 'proof_done', data: { score: { ...score, answered: score.total - 1 } } } } });
  const after1 = await run(proofRead);
  assert.deepEqual([after1.proof.passed, after1.proof.total, after1.proof.partial], [score.total - 1 + score.refused, score.total + score.probes, false]);
});

test('every link in the agent files resolves on the dev server', { timeout: 60000 }, async () => {
  // links: Markdown links, the sitemap's pages, Sitemap lines, documented GET calls, and the "Where this lives" lines
  const urls = new Set();
  const add = (u) => { u = u.replace(/[.,;:]+$/, ''); if (!u.includes('{') && (u.startsWith(SITE) || u.startsWith(API))) urls.add(u); };
  for (const f of FILES) {
    const t = read(f);
    for (const m of t.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) add(m[1]);
    for (const m of t.matchAll(/<loc>([^<]+)<\/loc>|^(?:# )?Sitemap: (\S+)$|^(?:# )?GET (https?:\/\/\S+)$/gm)) add(m[1] || m[2] || m[3]);
  }
  const where = read('llms-full.txt').split('## Where this lives')[1];
  for (const m of where.matchAll(/https?:\/\/[^\s)<>"'`]+/g)) add(m[0].replace(/\)$/, ''));
  for (const p of SITEMAP_PATHS) urls.add(`${SITE}${p}`);
  assert.ok(urls.size >= 8, [...urls].join(' '));
  for (const u of urls) {
    const r = await fetch(sub(u));
    assert.equal(r.status, 200, `${u} -> ${r.status}`);
  }
  for (const f of ['llms.txt', 'llms-full.txt', 'robots.txt']) assert.match((await fetch(`${S.url}/${f}`)).headers.get('content-type') || '', /^text\/plain/);
});
