#!/usr/bin/env node
// Connects the "Canada" store on public.knowdrive.ai to KnowBot as an owner bot (no Studio trial), through the admin API.
//   KNOWBOT_API=https://knowbot-api.….workers.dev KNOWBOT_ADMIN_TOKEN=… node scripts/connect-store.mjs [--dry-run]
// Idempotent: creates the read-only connected-store bucket and the bot, or updates them to the settings below. The
// store's read-only key is never handled here: the bucket names it (keyRef KNOWDRIVE_PUBLIC_API_KEY), and the server
// reads it from its own env (a Worker secret set by deploy-cloudflare.yml). Never prints the admin token.
// Ends with a sanity check: one question through the public web route (/api/canonical), its first cited sources.
let API = '', TOKEN = '', dry = false;

export const BUCKET = {
  id: 'canada-public',
  name: "Canada's Public Data",
  source: 'external',
  ext: { baseUrl: 'https://public.knowdrive.ai', store: 'vs_6164dda13277488abf2b8c7414f43c23', keyRef: 'KNOWDRIVE_PUBLIC_API_KEY', scope: {} }, // whole store
};
export const BOT = {
  id: 'canada-public-data',
  name: "Canada's Public Data",
  botName: "Canada's Public Data",
  org: "Canada's Public Data",
  subtitle: 'Information Only - Not legal advice',
  guards: 'store',
  greeting: 'Ask about Canadian laws, court decisions, regulations and government forms. Every answer shows its sources. Information only, not legal advice.',
  instructions: 'You give legal information from public Canadian sources, never legal advice. Name the law, court or form you quote, and its province or territory when it has one. Answer in the language of the question.',
  starters: [
    'How much notice must an Ontario landlord give to end a tenancy?',
    'How do I apply for leave to appeal to the Supreme Court of Canada?',
    'Who qualifies for Employment Insurance?',
    'Quel est le délai pour contester une ordonnance d\'expulsion au Québec?',
  ],
  // This store's embedding scores an on-topic passage around 0.69-0.71 and an off-topic one near 0.25 (similarity =
  // 1 - distance/2), so the 0.70 default would refuse good questions. Tuned further on real questions in phase 3.
  minSimilarity: 0.6,
  buckets: [{ id: BUCKET.id, enabled: true }],
};
const SANITY_Q = 'How much notice must an Ontario landlord give to end a tenancy?';

async function call(path, { method = 'GET', json, auth = true } = {}) {
  const res = await fetch(`${API}${path}`, {
    method, headers: { ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}), ...(json ? { 'content-type': 'application/json' } : {}) },
    body: json ? JSON.stringify(json) : undefined, signal: AbortSignal.timeout(120000),
  });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const errOf = (r) => (typeof r.data === 'object' ? r.data?.error?.message : String(r.data).slice(0, 200)) || `HTTP ${r.status}`;

/** Create, or update to the given settings. Returns 'created' | 'updated'. */
async function upsert(kind, body, updateBody) {
  const cur = await call(`/api/${kind}/${body.id}`);
  if (cur.status === 404 || (cur.status === 200 && !cur.data)) {
    if (dry) return 'would create';
    const r = await call(`/api/${kind}`, { method: 'POST', json: body });
    if (r.status !== 201) throw new Error(`creating ${kind} ${body.id}: ${errOf(r)}`);
    return 'created';
  }
  if (cur.status !== 200) throw new Error(`reading ${kind} ${body.id}: ${errOf(cur)}`);
  if (dry) return 'would update';
  const r = await call(`/api/${kind}/${body.id}`, { method: 'PATCH', json: updateBody });
  if (r.status !== 200) throw new Error(`updating ${kind} ${body.id}: ${errOf(r)}`);
  return 'updated';
}

/** Runs the connection; returns the exit code. log: where the report goes (console.log by default). */
export async function main({ api = process.env.KNOWBOT_API, token = process.env.KNOWBOT_ADMIN_TOKEN, dryRun = process.argv.includes('--dry-run'), log = console.log, question = SANITY_Q } = {}) {
  API = String(api || '').replace(/\/+$/, ''); TOKEN = String(token || ''); dry = !!dryRun;
  const console = { log, error: log };
  if (!API || !TOKEN) { console.error('KNOWBOT_API and KNOWBOT_ADMIN_TOKEN are required'); return 2; }
  const prov = await call('/api/providers');
  if (prov.status !== 200) { console.error(`the admin token was refused (${prov.status})`); return 1; }

  const { id: _b, ...bucketPatch } = BUCKET;
  const b = await upsert('buckets', BUCKET, { name: bucketPatch.name, source: 'external', ext: bucketPatch.ext });
  console.log(`bucket ${BUCKET.id}: ${b} (${BUCKET.ext.baseUrl}, store ${BUCKET.ext.store}, key ${BUCKET.ext.keyRef}, whole store)`);
  const { id: _i, ...botPatch } = BOT;
  const i = await upsert('instances', BOT, botPatch);
  console.log(`bot ${BOT.id}: ${i} ("${BOT.botName}", guards ${BOT.guards}, floor ${BOT.minSimilarity}, linked to ${BUCKET.id})`);
  if (dry) return 0;

  const view = (await call(`/api/buckets/${BUCKET.id}`)).data || {};
  console.log(`key on the server: ${view.keyConfigured ? 'set' : 'NOT SET (add the KNOWDRIVE_PUBLIC_API_KEY secret and redeploy)'}`);

  console.log(`\nsanity check: ${question}`);
  const t0 = Date.now();
  const a = await call('/api/canonical', { method: 'POST', auth: false, json: { question, instance: BOT.id } });
  if (a.status !== 200) { console.log(`  FAIL  ${errOf(a)}`); return 1; }
  const ans = a.data || {};
  console.log(`  ${ans.refused ? `refused${ans.guard ? ` (guard: ${ans.guard})` : ''}` : 'answered'} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(String(ans.text || ans.answer || '').slice(0, 240))}`);
  const cites = (ans.citations || []).slice(0, 3);
  for (const c of cites) console.log(`  [${c.n ?? '-'}] ${c.title || c.filename || c.file}${c.sourceLabel ? ` (${c.sourceLabel})` : ''}  ${c.filename || c.file || ''}`);
  if (ans.refused || !cites.length) { console.log('  FAIL  no cited answer'); return 1; }
  console.log('\nconnected: PASS');
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => process.exit(code), (e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
