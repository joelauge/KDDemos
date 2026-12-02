// KnowBot's embedded app home (served at /api/shopify/app by server/shopify.mjs). Plain JS, no build step.
// Docs: https://shopify.dev/docs/api/app-home/v1.1/app-bridge-web-components (App Bridge, shopify.idToken())
//       https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing/redirect-plan-selection-page (plan page, _top)
// It never stores anything in the browser (App Store requirement 1.1.1): every call carries a fresh ID token.
//
// The flow, all about the store the app is installed on:
//   1. What KnowBot found in your store: counts per type (GET plan), ticked on or off, then "Build your bot from N items"
//   2. Building: live per-type progress, items read, atoms ready, product cards, the latest items (GET status, every 2 s;
//      a reload picks a running import up)
//   3. Done: the summary and a small knowledge map, Try your bot (POST try: the app's own route, with the ID token, so
//      it answers while the store is private), then Go live on your store (whether the store is open or still has its
//      password, the theme's "Chat and search" app embed, the plan, sale tracking)
//   The store is read through Shopify (the Admin API), so a storefront password never stops it: the bot is built, stays
//   private while the password is on, and goes live by itself when the store opens.
//   Errors: a failed import (Try again); an install without the read access falls back to reading the storefront, and
//   only then a storefront password stops it (how to turn it off, then Check again).
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const KIND_TYPE = { product: 'products', collection: 'collections', page: 'pages', faq: 'pages', help: 'pages', pdf: 'pages', blog: 'blog', policy: 'policies' };
const TYPE_COLOR = { products: 'var(--k-product)', collections: 'var(--k-collection)', pages: 'var(--k-page)', blog: 'var(--k-blog)', policies: 'var(--k-policy)' };
const KIND_LABEL = { product: 'Product', collection: 'Collection', page: 'Page', faq: 'FAQ', help: 'Help', pdf: 'PDF', blog: 'Blog post', policy: 'Policy' };
const STAGE_LABEL = { waiting: 'Waiting', reading: 'Learning', ready: 'Ready', failed: 'Failed' };
const STAGE_CHIP = { waiting: '', reading: 'is-live', ready: 'is-done', failed: 'is-bad' };
const CHECK = '<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M2.5 6.2 5 8.6l4.6-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

async function idToken() {
  // App Bridge gives a fresh ID token; on the very first load Shopify also puts one in the URL
  if (window.shopify && typeof window.shopify.idToken === 'function') { try { return await window.shopify.idToken(); } catch { /* fall back */ } }
  return params.get('id_token') || '';
}
async function call(path, { method = 'POST', body = {}, retry = true } = {}) {
  const init = { method, headers: { authorization: `Bearer ${await idToken()}` } };
  if (method !== 'GET') { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(`./${path}`, init);
  if (res.status === 401 && retry && res.headers.get('x-shopify-retry-invalid-session-request')) return call(path, { method, body, retry: false });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(j?.error?.message || `HTTP ${res.status}`); e.code = j?.error?.code; e.data = j?.error; e.status = res.status; throw e; }
  return j;
}
function say(text, error = false) { const m = $('kb-msg'); m.textContent = text; m.classList.toggle('is-error', error); m.hidden = !text; }
let lastLive = '';
function announce(text) { if (text && text !== lastLive) { lastLive = text; $('kb-live').textContent = text; } }
const top = (url) => { try { window.open(url, '_top'); } catch { location.href = url; } };
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (v == null || v === false) continue; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k === 'style') n.style.cssText = v; else n.setAttribute(k, v === true ? '' : v); }
  for (const k of kids) if (k != null) n.append(k);
  return n;
};
const show = (ids) => { for (const id of ['kb-plan', 'kb-scan', 'kb-locked', 'kb-run', 'kb-fail', 'kb-done', 'kb-try', 'kb-status']) $(id).hidden = !ids.includes(id); };
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
function bar(node, done, total) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  node.firstElementChild.style.width = `${pct}%`;
  node.setAttribute('aria-valuenow', String(pct));
  return pct;
}

// ---------------------------------------------------------------- the store
let session = null;
function header(s) {
  if (!s) return;
  const name = s.name || s.shop;
  $('kb-shop-name').textContent = name;
  $('kb-shop-domain').textContent = s.shop || '';
  $('kb-shop').hidden = !name;
  $('kb-lede').textContent = `A chat bot for ${name} that answers only from your own products, pages and policies, and shows where each answer came from.`;
}
function planText(p) {
  if (!p?.active) return 'No plan';
  const name = p.name ? `${p.name}, ` : '';
  if (p.status === 'trialing' && p.trialEndsAt) return `${name}free trial until ${new Date(p.trialEndsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`;
  return `${name}active${p.cancelAtEnd && p.periodEnd ? `, ends ${new Date(p.periodEnd).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}` : ''}`;
}

// ---------------------------------------------------------------- 1. what KnowBot found
let plan = null;
function pickedTypes() { return [...document.querySelectorAll('#kb-scan-types input:checked')].map((i) => i.value); }
function updateBuild() {
  const picked = pickedTypes();
  const btn = $('kb-build-go');
  if (btn.classList.contains('is-busy')) return;
  const n = (plan?.types || []).filter((t) => picked.includes(t.type)).reduce((k, t) => k + (t.count || 0), 0);
  btn.disabled = !picked.length || !!plan?.locked || !plan;
  btn.textContent = n ? `Build your bot from ${fmt(n)} ${n === 1 ? 'item' : 'items'}` : 'Build your bot';
}
function scanSkeleton() {
  const list = $('kb-scan-types');
  list.replaceChildren(...['Products', 'Collections', 'Pages', 'Blog posts', 'Policies'].map((label) => el('li', { class: 'kb-type' },
    el('label', {}, el('span', { class: 'kb-check' }), el('span', { class: 'kb-swatch' }), el('span', { class: 'kb-type-t' }, el('b', { text: label }), el('small', { text: 'Counting…' })), el('span', { class: 'kb-type-n is-loading', 'aria-hidden': 'true' })))));
  $('kb-scan-sub').textContent = `Counting what ${session?.name || 'your store'} has: products, collections, pages, blog posts and policies…`;
  $('kb-scan-note').hidden = true;
  updateBuild();
}
function renderScan(p) {
  plan = p;
  const name = p.name || session?.name || 'your store';
  const list = $('kb-scan-types');
  const types = p.types || [];
  list.replaceChildren(...types.map((t) => {
    const none = t.count === 0;
    const input = el('input', { type: 'checkbox', value: t.type, id: `kb-t-${t.type}`, checked: !none, disabled: none });
    input.addEventListener('change', updateBuild);
    const sub = t.count == null ? 'Not counted' : none ? 'None found' : t.detail || (t.via === 'storefront' ? 'Found on your storefront' : 'In your store');
    return el('li', { class: 'kb-type' }, el('label', { for: `kb-t-${t.type}` }, input, (() => { const c = el('span', { class: 'kb-check', 'aria-hidden': 'true' }); c.innerHTML = CHECK; return c; })(),
      el('span', { class: 'kb-swatch', style: `--k:${TYPE_COLOR[t.type]}`, 'aria-hidden': 'true' }),
      el('span', { class: 'kb-type-t' }, el('b', { text: t.label }), el('small', { text: sub })),
      el('span', { class: 'kb-type-n', text: t.count == null ? '·' : fmt(t.count) })));
  }));
  $('kb-scan-sub').textContent = p.error && !types.length ? `We couldn't count what ${name} has.`
    : p.via === 'admin' ? `Untick anything your bot should not learn from. It learns only what ${name} publishes: products, collections, pages, blog posts and policies.`
      : `Untick anything your bot should not learn from. It reads the public pages of ${p.storefront || 'your store'}, nothing private.`;
  const note = $('kb-scan-note');
  const viaSf = types.some((t) => t.via === 'storefront');
  note.textContent = p.error ? `${p.error.message || "We couldn't count your store's items."} You can still build your bot.` : viaSf ? 'Some counts come from your storefront. Approve the read access Shopify asks for to see your store\'s full counts.' : '';
  note.hidden = !note.textContent;
  $('kb-locked').hidden = !p.locked;
  updateBuild();
  if (p.error && !types.length) { const b = $('kb-build-go'); b.disabled = false; b.textContent = 'Build your bot'; }
}
async function loadPlan(fresh = false) {
  scanSkeleton();
  try { renderScan(await call(`plan${fresh ? '?fresh=1' : ''}`, { method: 'GET' })); }
  catch (e) { renderScan({ error: { message: e.code === 'rate_limited' ? e.message : "We couldn't count your store's items right now." } }); }
}

// ---------------------------------------------------------------- 2-3. the import, live
let status = null, timer = null, tick = null, fetchedAt = 0;
function typesOf(s) {
  const imp = s.import || {};
  const kinds = imp.kinds || {};
  const pickedSet = s.picked ? new Set(s.picked) : null;
  return (s.types || []).map((t) => {
    const rows = t.kinds.map((k) => kinds[k]).filter(Boolean);
    return { ...t, total: rows.reduce((n, r) => n + r.total, 0), done: rows.reduce((n, r) => n + r.done, 0), on: rows.length > 0 || (pickedSet ? pickedSet.has(t.type) : false) };
  }).filter((t) => t.on && (t.total > 0 || t.done > 0));
}
function renderRun(s) {
  const imp = s.import;
  $('kb-run-t').textContent = `Building your bot from ${s.name || 'your store'}`;
  $('kb-run-read').textContent = fmt(imp.done);
  $('kb-run-of').textContent = imp.total ? ` of ${fmt(imp.total)}` : '';
  $('kb-run-atoms').textContent = fmt(imp.atoms?.ready);
  $('kb-run-cards').textContent = fmt(imp.products);
  const pct = bar($('kb-run-bar'), imp.done, imp.total);
  announce(`Reading your store: ${Math.floor(pct / 25) * 25}% done.`);
  $('kb-run-kinds').replaceChildren(...typesOf(s).map((t) => {
    const b = el('div', { class: 'kb-bar', role: 'progressbar', 'aria-label': `${t.label} read`, 'aria-valuemin': '0', 'aria-valuemax': '100', style: `--k:${TYPE_COLOR[t.type]}` }, el('span'));
    bar(b, t.done, t.total);
    return el('li', {}, el('div', { class: 'kb-kind-top' }, el('b', {}, el('span', { class: 'kb-swatch', style: `--k:${TYPE_COLOR[t.type]}`, 'aria-hidden': 'true' }), t.label),
      el('span', { class: 'kb-mono', text: `${fmt(t.done)} / ${fmt(t.total)}` })), b);
  }));
  $('kb-run-recent').replaceChildren(...(imp.recent?.length ? imp.recent.map(recentRow) : [el('li', { class: 'kb-empty', text: 'Finding your products, pages and policies…' })]));
}
function recentRow(r) {
  const title = r.url ? el('a', { href: r.url, target: '_blank', rel: 'noopener', class: 'kb-r-t', text: r.title }) : el('span', { class: 'kb-r-t', text: r.title });
  return el('li', {}, el('span', { class: 'kb-r-k', text: KIND_LABEL[r.kind] || r.kind }), title, el('span', { class: `kb-chip ${STAGE_CHIP[r.stage] || ''}`, text: STAGE_LABEL[r.stage] || r.stage }));
}
function renderDone(s) {
  const imp = s.import;
  const failed = (imp.files?.failed || 0) + (imp.leftOut?.failed || 0);
  const learning = (imp.files?.reading || 0) + (imp.files?.waiting || 0);
  $('kb-done-t').textContent = learning ? `${s.name || 'Your store'} is imported. Your bot is still learning.` : `Your bot knows ${s.name || 'your store'}`;
  $('kb-done-eyebrow').textContent = `Done${imp.elapsedMs ? ` in ${clock(imp.elapsedMs)}` : ''}`;
  const chip = $('kb-done-chip');
  const fl0 = imp.files || {}; const tot0 = (fl0.ready || 0) + learning;
  chip.textContent = learning ? `Learning ${tot0 ? Math.floor(((fl0.ready || 0) / tot0) * 100) : 0}%` : 'Ready';
  chip.className = `kb-chip ${learning ? 'is-live' : 'is-done'}`;
  $('kb-done-read').textContent = fmt(imp.done);
  $('kb-done-atoms').textContent = fmt(imp.atoms?.ready);
  $('kb-done-cards').textContent = fmt(imp.products);
  $('kb-done-fail').textContent = fmt(failed);
  renderLearning(imp, learning);
  // the knowledge map: one square per item, by type
  const order = imp.kindOrder || [];
  $('kb-map').replaceChildren(...(imp.map || []).map(([k, st]) => el('i', { class: `is-${st}`, style: `--k:${TYPE_COLOR[KIND_TYPE[order[k]] || 'pages']}` })));
  const types = typesOf(s);
  $('kb-map').setAttribute('aria-label', `Knowledge map: ${types.map((t) => `${fmt(t.done)} ${t.label.toLowerCase()}`).join(', ')}`);
  $('kb-legend').replaceChildren(...types.map((t) => el('li', {}, el('span', { class: 'kb-swatch', style: `--k:${TYPE_COLOR[t.type]}`, 'aria-hidden': 'true' }), t.label, el('span', { class: 'kb-mono', text: fmt(t.done) }))));
  const notes = [];
  if (imp.leftOut?.time) notes.push(`${fmt(imp.leftOut.time)} items were left out because the time ran out. Run the import again from KnowBot Studio to add them.`);
  if (imp.leftOut?.quota) notes.push(`${fmt(imp.leftOut.quota)} items did not fit in your bot's space.`);
  $('kb-done-note').textContent = notes.join(' ');
  $('kb-done-note').hidden = !notes.length;
  const fl = imp.failures || [];
  $('kb-failures').hidden = !fl.length && !imp.leftOut?.failed;
  $('kb-failures-sum').textContent = `${fmt(failed)} ${failed === 1 ? 'item' : 'items'} could not be read`;
  $('kb-faillist').replaceChildren(...fl.map((f) => el('li', {}, f.url ? el('a', { href: f.url, target: '_blank', rel: 'noopener' }, el('b', { text: f.title })) : el('b', { text: f.title }), el('small', { text: f.why }))),
    ...(imp.leftOut?.failed ? [el('li', {}, el('b', { text: `${fmt(imp.leftOut.failed)} more` }), el('small', { text: 'They were read but could not be saved. Run the import again later.' }))] : []));
  if (!learning) announce('Your bot is ready.');
  renderTry(s);
}
// while files are still learning: a live bar, an estimate, and what it is learning right now
let learnSeen = null;
function renderLearning(imp, learning) {
  const box = $('kb-learn');
  box.hidden = !learning;
  $('kb-try-learning').hidden = !learning;
  $('kb-done').classList.toggle('is-learning', !!learning);
  if (!learning) { learnSeen = null; return; }
  const f = imp.files || {};
  const total = (f.ready || 0) + (f.reading || 0) + (f.waiting || 0);
  const ready = f.ready || 0;
  $('kb-learn-n').textContent = `${fmt(ready)} / ${fmt(total)}`;
  bar($('kb-learn-bar'), ready, total);
  const nowMs = Date.now();
  if (!learnSeen || ready < learnSeen.ready) learnSeen = { ready, at: nowMs };
  const rate = (ready - learnSeen.ready) / Math.max(1, (nowMs - learnSeen.at) / 1000);
  const left = rate > 0 ? Math.ceil((total - ready) / rate) : null;
  $('kb-learn-t').textContent = (f.reading || 0) ? `Learning ${fmt(f.reading)} ${f.reading === 1 ? 'item' : 'items'} now` : 'Waiting to learn';
  $('kb-learn-sub').textContent = `Your bot is turning each item into answer passages it can quote${left != null ? `, ${left < 60 ? 'under a minute' : `about ${Math.ceil(left / 60)} min`} left` : ''}. You can leave this page; it keeps going.`;
  const order = { reading: 0, waiting: 1, ready: 2, failed: 3 };
  const rows = [...(imp.recent || [])].sort((a, b) => (order[a.stage] ?? 9) - (order[b.stage] ?? 9)).slice(0, 5);
  $('kb-learn-recent').replaceChildren(...(rows.length ? rows.map(recentRow) : [el('li', { class: 'kb-empty', text: 'Getting ready to learn…' })]));
  announce(`Learning your store: ${Math.floor((total ? ready / total : 0) * 4) * 25}% learned.`);
}
function item(label, done, text, action = null, todo = 'Needs setup', { doneText = 'Done', todoClass = 'is-todo', id = null } = {}) {
  const small = el('small', { text });
  if (action?.href) small.append(' ', el('a', { href: action.href, target: action.target || '_top', text: action.text }));
  return el('li', { class: 'kb-item', id }, el('span', {}, el('b', { text: label }), small), el('span', { class: `kb-chip ${done ? 'is-done' : todoClass}`, text: done ? doneText : todo }));
}
function renderStatus(s) {
  const list = $('kb-list');
  // the storefront password: the bot is built and tested here, and answers shoppers once the store opens (by itself)
  const priv = !!s.live?.private;
  list.replaceChildren(
    priv ? item('Waiting for your store to open', false, 'Your bot goes live when you remove the password.', null, 'Private', { todoClass: 'is-private', id: 'kb-store-state' })
      : item('Your store is open', true, 'Your bot answers your shoppers.', null, '', { doneText: 'Live', id: 'kb-store-state' }),
    item('Turn on in your theme', !!s.embed?.on, s.embed?.linkError ? s.embed.linkError : s.embed?.on ? (priv ? `The app embed is on. Your bot answers on ${s.embed.seenOn} once your store opens.` : `Your bot is answering on ${s.embed.seenOn}.`) : 'In the theme editor, turn on the KnowBot "Chat and search" app embed, then press Save.',
      s.embed?.on ? null : { href: s.embed?.editorUrl, text: 'Open the theme editor' }, 'Off'),
    item('Plan and billing', !!s.plan?.active, s.plan?.active ? `${planText(s.plan)}. Billed through Shopify.` : 'Choose a plan to keep your bot answering.', { href: s.planUrl, text: 'Manage plan' }),
    item('Sale tracking', !!s.pixel?.connected, s.pixel?.connected ? 'Connected. Orders after a chat are counted automatically.' : 'Not connected yet. Open this page again in a minute.'),
    item('Your bot', !!s.bot?.launched, s.bot?.launched ? `${s.bot.name} is live.` : `${s.bot?.name || 'Your bot'} is built. Finish going live in KnowBot Studio: it asks you to choose where your files live.`, null, 'Next'),
  );
}
function stopPolling() { clearTimeout(timer); timer = null; clearInterval(tick); tick = null; }
function render(s) {
  status = s; fetchedAt = Date.now();
  document.querySelector('main').setAttribute('aria-busy', 'false');
  header(s);
  $('kb-plan-go').href = s.planUrl;
  $('kb-locked-prefs').href = s.prefsUrl || '#';
  if (!s.plan?.active && !s.bot) { show(['kb-plan']); return; }
  if (!s.bot) { show(['kb-scan']); if (!plan) loadPlan(); return; }
  const imp = s.import || { state: 'none' };
  renderStatus(s);
  if (imp.state === 'running') {
    say('');
    show(['kb-run']);
    renderRun(s);
    clearInterval(tick);
    tick = setInterval(() => { $('kb-run-time').textContent = clock((status?.import?.elapsedMs || 0) + (Date.now() - fetchedAt)); }, 1000);
    $('kb-run-time').textContent = clock(imp.elapsedMs || 0);
    return poll(2000);
  }
  clearInterval(tick); tick = null;
  if (imp.state === 'error' && imp.locked) {
    show(['kb-locked', 'kb-status']);
    $('kb-locked-t').textContent = `${s.name || 'Your store'}'s storefront has a password`;
    return;
  }
  if (imp.state === 'error' || imp.state === 'cancelled' || imp.state === 'none') {
    $('kb-fail-msg').textContent = imp.state === 'none' ? 'Your store has not been imported yet.' : imp.state === 'cancelled' ? 'The import was stopped before it finished.' : (imp.error?.message || 'Something went wrong reading your store.');
    $('kb-fail-again').textContent = imp.state === 'none' ? 'Import your store' : 'Try again';
    $('kb-fail-t').textContent = imp.state === 'none' ? 'Import your store' : 'The import stopped';
    show(['kb-fail', 'kb-status', ...(imp.done ? ['kb-try'] : [])]);
    if (imp.done) renderTry(s);
    return;
  }
  // done: keep the numbers fresh while the last items are still learning
  show(['kb-done', 'kb-try', 'kb-status']);
  renderDone(s);
  if ((imp.files?.reading || 0) + (imp.files?.waiting || 0) > 0) poll(2000);
}
function poll(ms) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (document.hidden) return poll(ms);
    try { render(await call('status', { method: 'GET' })); }
    catch (e) { if (e.code === 'rate_limited') poll(ms * 2); else { say("Couldn't refresh the progress. It keeps going; reload the page to check.", true); poll(ms * 2); } }
  }, ms);
}

// ---------------------------------------------------------------- Try your bot
/** An answer's text: [label](https://…) → a link (http and https only), **bold** markers dropped; nothing else is HTML. */
function richText(t) {
  const p = el('p', { class: 'kb-a-text' });
  const re = /\[([^\]]{1,200})\]\((https?:\/\/[^\s)]{1,500})\)/g;
  let at = 0, m;
  // [n] citation markers become small numbered chips (the sources list below carries the same numbers)
  const plain = (x) => { const out = []; let i = 0; const r = /\[(\d{1,2})\]/g; let c; const b = x.replace(/\*\*/g, '');
    while ((c = r.exec(b))) { if (c.index > i) out.push(b.slice(i, c.index)); out.push(el('sup', { class: 'kb-cite', text: c[1], 'aria-label': `source ${c[1]}` })); i = c.index + c[0].length; }
    if (i < b.length) out.push(b.slice(i)); return out; };
  while ((m = re.exec(t))) {
    if (m.index > at) p.append(...plain(t.slice(at, m.index)));
    p.append(el('a', { href: m[2], target: '_blank', rel: 'noopener', text: m[1].replace(/\*\*/g, '') }));
    at = m.index + m[0].length;
  }
  if (at < t.length) p.append(...plain(t.slice(at)));
  return p;
}
/** The products an answer links, cites or lists (answer.products, at most 8), as the store's chat bubble shows them: above its text. */
function money(v, cur) {
  const n = Number(v);
  if (v == null || v === '' || !Number.isFinite(n)) return '';
  const d = Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2;
  try { if (cur) return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, minimumFractionDigits: d, maximumFractionDigits: d }).format(n); } catch { /* an unknown code */ }
  return n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: 2 });
}
const BAG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8h12l-1 12H7L6 8z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/></svg>';
const httpUrl = (u) => { try { const x = new URL(String(u || '')); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch { return null; } };
function productRow(products) {
  const cards = (Array.isArray(products) ? products : []).slice(0, 12).map((p) => {
    const url = httpUrl(p?.url), title = String(p?.title ?? '').trim();
    if (!url || !title) return null;
    const price = money(p.price, p.currency), was = p.compareAt != null && Number(p.compareAt) > Number(p.price) ? money(p.compareAt, p.currency) : '';
    const out = /\b(?:out of stock|sold out|unavailable|discontinued)\b/i.test(String(p.availability || ''));
    const media = el('span', { class: 'kb-prod-media', 'aria-hidden': 'true' });
    const src = httpUrl(p.image);
    // no photo (or one that fails to load): a quiet bag drawing, never an empty box or a broken image
    if (src) {
      const img = el('img', { src, alt: '', width: '144', height: '108', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
      img.addEventListener('error', () => { media.innerHTML = BAG; }, { once: true });
      media.append(img);
    } else media.innerHTML = BAG;
    const name = [title, price && (was ? `${price}, was ${was}` : price), out && 'out of stock'].filter(Boolean).join(', ');
    return el('li', {}, el('a', { class: `kb-prod${out ? ' is-out' : ''}`, href: url, target: '_blank', rel: 'noopener', 'aria-label': `${name} (opens in a new tab)` }, media,
      el('span', { class: 'kb-prod-t', text: title }),
      price ? el('span', { class: 'kb-prod-p' }, el('b', { text: price }), was ? el('s', { text: was }) : null) : null,
      out ? el('span', { class: 'kb-prod-chip', text: 'Out of stock' }) : null));
  }).filter(Boolean).slice(0, 8);
  return cards.length ? el('ul', { class: 'kb-prods', 'aria-label': cards.length === 1 ? 'Product' : 'Products' }, ...cards) : null;
}
let tryFor = null;
function renderTry(s) {
  if (tryFor === s.bot?.id) return;
  tryFor = s.bot?.id;
  const imp = s.import || {};
  const sugs = [];
  // "the The Trail Pro": a product name that starts with an article keeps its own
  const prod = imp.sample?.product ? (/^(the|a|an)\s/i.test(imp.sample.product) ? imp.sample.product : `the ${imp.sample.product}`) : null;
  if (prod) sugs.push(`How much is ${prod}?`, `Is ${prod} in stock?`);
  const picked = typesOf(s).map((t) => t.type);
  if (picked.includes('policies')) sugs.push('What is your return policy?', 'How long does shipping take?');
  if (!sugs.length) sugs.push('What do you sell?');
  const box = $('kb-sugs');
  box.replaceChildren(...sugs.slice(0, 4).map((q) => sugButton(q, q)), sugButton("What's the weather in Paris today?", "Off-topic test: What's the weather in Paris today?", true));
}
function sugButton(q, label, off = false) {
  const b = el('button', { type: 'button', class: `kb-sug${off ? ' is-off' : ''}`, text: label });
  b.addEventListener('click', () => { $('kb-q').value = q; ask(q); });
  return b;
}
async function ask(question) {
  const q = String(question || '').trim();
  if (!q || !status?.ask) return;
  const out = $('kb-answer'), go = $('kb-ask-go');
  out.hidden = false; out.className = 'kb-answer';
  out.replaceChildren(el('p', { class: 'kb-a-q', text: q }), el('p', { class: 'kb-a-text', text: 'Looking in your store…' }));
  go.disabled = true;
  try {
    // the app's own route, with this session's ID token: it answers while the store still has its password
    let j;
    try { j = await call(status.ask, { body: { question: q } }); }
    catch (e) { throw new Error(e.status === 429 ? 'Too many questions at once. Try again in a minute.' : e.code === 'invalid_session' ? 'Your session ended. Reload the page.' : "Your bot couldn't answer right now. Try again in a minute."); }
    const refused = !!j.refused;
    out.classList.toggle('is-refused', refused);
    const cites = Array.isArray(j.citations) ? j.citations : [];
    // (replaceChildren prints a null as the word "null": every part goes through filter(Boolean))
    out.replaceChildren(...[
      el('p', { class: 'kb-a-q', text: q }),
      el('span', { class: `kb-chip ${refused ? '' : 'is-done'}`, text: refused ? 'Not in your store, so it says so' : `Answered from ${cites.length} ${cites.length === 1 ? 'source' : 'sources'}` }),
      // the products first (each card opens its product page), then the answer's text, then its sources
      refused ? null : productRow(j.products),
      richText(String(j.answer || '')),
      ...(cites.length ? [el('ol', { class: 'kb-srcs', 'aria-label': 'Sources' }, ...cites.slice(0, 6).map((c, i) => {
        const t = `${c.title || c.file || 'Source'}${c.section ? `, "${c.section}"` : ''}`;
        return el('li', {}, el('span', { class: 'kb-n', text: String(c.n || i + 1) }), c.url ? el('a', { href: c.url, target: '_blank', rel: 'noopener', text: t }) : el('span', { class: 'kb-s-t', text: t }));
      }))] : [])].filter(Boolean));
  } catch (e) {
    out.replaceChildren(el('p', { class: 'kb-a-q', text: q }), el('p', { class: 'kb-a-text', text: e.message }));
  } finally { go.disabled = false; }
}
$('kb-ask').addEventListener('submit', (ev) => { ev.preventDefault(); ask($('kb-q').value); });

// ---------------------------------------------------------------- actions
async function load() {
  if (document.body.dataset.configured !== '1') { say('KnowBot is not set up on this server yet.', true); return; }
  try {
    session = await call('session');
    header(session);
    // no plan yet: straight to Shopify's plan page (unless the merchant is just back from it)
    if (!session.plan?.active && !session.bot && !params.has('plan_handle') && !params.has('kb_stay')) { say('Opening the plan page…'); top(session.planUrl); }
    if (!session.bot) { say(''); render({ ...session, import: null }); return; }
    const st = await call('status', { method: 'GET' });
    say('');
    render(st);
  } catch (e) {
    say(e.code === 'invalid_session' ? 'Your session ended. Reload the page.' : "Couldn't load your store. Reload the page to try again.", true);
  }
}
$('kb-build-go').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  const types = pickedTypes();
  btn.disabled = true; btn.classList.add('is-busy'); btn.textContent = 'Starting…';
  try {
    const s = await call('build', { body: { types } });
    if (s.studioUrl) { const a = $('kb-studio-link'); a.href = s.studioUrl; }
    render(await call('status', { method: 'GET' }));
  } catch (e) {
    btn.classList.remove('is-busy'); updateBuild();
    if (e.code === 'plan_required' && e.data?.planUrl) { top(e.data.planUrl); return; }
    say(e.code === 'rate_limited' ? e.message : "Couldn't build your bot. Try again in a minute.", true);
  }
});
async function importAgain(btn) {
  btn.disabled = true;
  try {
    await call('import', { body: status?.picked ? { types: status.picked } : {} });
    say('');
    render(await call('status', { method: 'GET' }));
  } catch (e) {
    if (e.code === 'plan_required' && e.data?.planUrl) { top(e.data.planUrl); return; }
    say(e.code === 'rate_limited' ? e.message : "Couldn't start the import. Try again in a minute.", true);
  } finally { btn.disabled = false; }
}
$('kb-fail-again').addEventListener('click', (ev) => importAgain(ev.currentTarget));
$('kb-locked-again').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true; btn.textContent = 'Checking…';
  try {
    if (status?.bot) {
      const p = await call('plan?fresh=1', { method: 'GET' });
      if (p.locked) { say('The storefront still has a password. Turn it off in Preferences, then check again.', true); return; }
      await importAgain(btn);
    } else {
      await loadPlan(true);
      if (plan?.locked) say('The storefront still has a password. Turn it off in Preferences, then check again.', true); else say('');
    }
  } catch (e) { say(e.code === 'rate_limited' ? e.message : "Couldn't check your store. Try again in a minute.", true); }
  finally { btn.disabled = false; btn.textContent = 'Check again'; }
});
$('kb-studio').addEventListener('click', async () => {
  try {
    const { studioUrl } = await call('studio');
    const a = $('kb-studio-link'); a.href = studioUrl; a.hidden = false;
    if (!window.open(studioUrl, '_blank', 'noopener')) a.focus();
  } catch { say("Couldn't open KnowBot Studio. Try again in a minute.", true); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && status?.import?.state === 'running') poll(0); });
load();
