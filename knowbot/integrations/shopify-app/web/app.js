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
//   4. Check your bot against the questions shoppers ask most (server/shopifyqs.mjs, GET/PUT/POST questions*): choose
//      the questions, run them (live, cancellable, resumable), then review: Not found items with a suggested answer to
//      complete (every [blank] filled before Approve), Answered items (Looks right, or Write a better answer), bulk
//      approve with a confirmed count, Skip, Edit question, the audit trail, Undo. The merchant's own answers are in the
//      same list: under Answered (tagged "Added by you") and under their own "Added by you" filter, each with Edit and Remove.
//      An added answer is usable only once KnowDrive has learned its file: each one shows Learning (polled every 3 s while
//      any is learning, paused while the tab is hidden), Ready, or Couldn't be learned (the reason, and Retry)
//   5. Chat appearance (GET/PUT look, POST/DELETE look/logo, POST look/brand): the chat's title, subtitle, greeting,
//      accent and header colours and logo, with a live preview of the store's chat bubble and contrast warnings
//      (./look.js is lib/look.js: the same colour rules as the storefront's bubble); Save, Reset to defaults, and "Use my
//      store's brand" where the store's brand settings can be read
//   The store is read through Shopify (the Admin API), so a storefront password never stops it: the bot is built, stays
//   private while the password is on, and goes live by itself when the store opens.
//   Errors: a failed import (Try again); an install without the read access falls back to reading the storefront, and
//   only then a storefront password stops it (how to turn it off, then Check again).
import { lookPalette, lookCssVars, normHex, LOOK_DEFAULT_ACCENT } from './look.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const KIND_TYPE = { product: 'products', collection: 'collections', page: 'pages', faq: 'pages', help: 'pages', pdf: 'pages', blog: 'blog', policy: 'policies', answer: 'answers' };
const TYPE_COLOR = { products: 'var(--k-product)', collections: 'var(--k-collection)', pages: 'var(--k-page)', blog: 'var(--k-blog)', policies: 'var(--k-policy)', answers: 'var(--k-answer)' };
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
const show = (ids) => { for (const id of ['kb-plan', 'kb-scan', 'kb-locked', 'kb-run', 'kb-fail', 'kb-done', 'kb-try', 'kb-qs', 'kb-look', 'kb-phone-home', 'kb-stats-home', 'kb-kd', 'kb-status']) $(id).hidden = !ids.includes(id); };
// Folding: each section of the home shows its heading and one line; "Show more" opens the rest. Each section's
// open or closed state is remembered in this browser once the merchant toggles it. Until then a setup step that is
// not done yet (Go live, the questions check) starts OPEN, so onboarding is never hidden (Built for Shopify 4.2.2),
// and a finished one folds away by itself; the rest start closed so the page stays short.
const FOLDS = ['kb-done', 'kb-try', 'kb-qs', 'kb-look', 'kb-phone-home', 'kb-stats-home', 'kb-kd', 'kb-status'];
const CHEVRON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const foldSaved = (id) => { try { return localStorage.getItem(`kb-fold:${id}`); } catch { return null; } };
function setFold(id, open, save = true) {
  const btn = $(`${id}-fold`);
  if (!btn) return;
  $(id).classList.toggle('is-folded', !open);
  $(`${id}-body`).hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  btn.querySelector('.kb-fold-l').textContent = open ? 'Show less' : 'Show more';
  if (save) try { localStorage.setItem(`kb-fold:${id}`, open ? '1' : '0'); } catch { /* storage off: this visit only */ }
}
/** A section's default while the merchant has never toggled it: open while its step still needs doing. */
function foldAuto(id, open) { if (foldSaved(id) == null && $(`${id}-fold`)) setFold(id, !!open, false); }
/** Opens a section and brings it into view (a link elsewhere on the page that points into it). */
function openFold(id) {
  setFold(id, true);
  $(id).scrollIntoView({ block: 'start', behavior: 'smooth' });
  $(`${id}-fold`)?.focus({ preventScroll: true });
}
function foldSections() {
  for (const id of FOLDS) {
    const sec = $(id);
    const head = sec.querySelector(':scope > .kb-card-head');
    const body = el('div', { class: 'kb-fold-body', id: `${id}-body` });
    for (const n of [...sec.children]) if (n !== head && !n.hasAttribute('data-fold-keep')) body.append(n);
    const btn = el('button', { type: 'button', class: 'kb-fold-btn', id: `${id}-fold`, 'aria-controls': body.id, 'aria-expanded': 'false' },
      el('span', { class: 'kb-fold-l', text: 'Show more' }), el('span', { class: 'kb-sr', text: `: ${head.querySelector('h2').textContent}` }));
    btn.insertAdjacentHTML('beforeend', CHEVRON);
    btn.addEventListener('click', () => setFold(id, btn.getAttribute('aria-expanded') !== 'true'));
    // the heading area toggles too (a click that isn't on a link, button or field in it)
    head.classList.add('kb-fold-head');
    head.addEventListener('click', (ev) => { if (!ev.target.closest('a, button, input, select, textarea, summary, label')) btn.click(); });
    sec.append(el('div', { class: 'kb-fold-bar' }, btn), body);
    setFold(id, foldSaved(id) === '1', false);
  }
}
foldSections();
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
/** "$649" (whole amounts without cents), in the plan's own currency. */
function priceText(amount, currency = 'USD') {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  const d = Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2;
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(n); } catch { return `${n} ${currency}`; }
}
/** The plan on offer: "KnowBot: $649 per month or $6,490 per year, with a 30-day free trial." */
function offerText(o) {
  if (!o) return '';
  const opts = [o.monthly != null && `${priceText(o.monthly, o.currency)} per month`, o.yearly != null && `${priceText(o.yearly, o.currency)} per year`].filter(Boolean);
  if (!opts.length) return '';
  return `${o.name ? `${o.name}: ` : ''}${opts.join(' or ')}${o.trialDays ? `, with a ${o.trialDays}-day free trial` : ''}.`;
}
/** "$649 per month, " / "no charge, " (a plan this store gets free, such as on a development store) / "". */
function planPrice(pr) {
  if (!pr || !Number.isFinite(Number(pr.amount))) return '';
  return Number(pr.amount) === 0 ? 'no charge, ' : `${priceText(pr.amount, pr.currency)} per ${pr.interval === 'year' ? 'year' : 'month'}, `;
}
const shortDate = (v) => new Date(v).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
function planText(p) {
  if (!p?.active) return 'No plan';
  const now = planNow(p);
  // a change Shopify starts at the next billing cycle (a downgrade): the plan billed now, and the one that follows
  if (p.pending?.name) return `${now}. Changes to ${p.pending.name}${p.pending.price ? ` (${planPrice(p.pending.price).replace(/, $/, '')})` : ''}${p.pending.at ? ` on ${shortDate(p.pending.at)}` : ' at the end of this billing cycle'}`;
  return now;
}
function planNow(p) {
  const name = p.name ? `${p.name}, ` : '';
  const price = planPrice(p.price);
  if (p.status === 'trialing' && p.trialEndsAt) return `${name}${price}free trial until ${new Date(p.trialEndsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`;
  return `${name}${price}active${p.cancelAtEnd && p.periodEnd ? `, ends ${new Date(p.periodEnd).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}` : ''}`;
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
    const b = el('div', { class: 'kb-prog', role: 'progressbar', 'aria-label': `${t.label} read`, 'aria-valuemin': '0', 'aria-valuemax': '100', style: `--k:${TYPE_COLOR[t.type]}` }, el('span'));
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
  // the answers the merchant added in "Check your bot" are on the map too
  const added = imp.answers?.total ? [{ type: 'answers', label: 'Added by you', done: imp.answers.total }] : [];
  $('kb-map').setAttribute('aria-label', `Knowledge map: ${[...types, ...added].map((t) => `${fmt(t.done)} ${t.label.toLowerCase()}`).join(', ')}`);
  $('kb-legend').replaceChildren(...[...types, ...added].map((t) => el('li', {}, el('span', { class: 'kb-swatch', style: `--k:${TYPE_COLOR[t.type]}`, 'aria-hidden': 'true' }), t.label, el('span', { class: 'kb-mono', text: fmt(t.done) }))));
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
function item(label, done, text, action = null, todo = 'Needs setup', { doneText = 'Done', todoClass = 'is-todo', id = null, extra = null } = {}) {
  const small = el('small', { text });
  if (action?.href) small.append(' ', el('a', { href: action.href, target: action.target || '_top', text: action.text }));
  else if (action?.onClick) { const b = el('button', { type: 'button', class: 'kb-link-btn kb-inline-btn', text: action.text }); b.addEventListener('click', action.onClick); small.append(' ', b); }
  return el('li', { class: 'kb-item', id }, el('span', {}, el('b', { text: label }), small, extra), el('span', { class: `kb-chip ${done ? 'is-done' : todoClass}`, text: done ? doneText : todo }));
}
// the theme onboarding video (listing/make-onboarding.mjs): choose the theme, turn the app embed on and off, where it
// shows, its settings. Loaded only when opened.
const HOWTO_VIDEO = 'https://knowbot.knowdrive.ai/media/knowbot-theme-onboarding.mp4';
function howToVideo() {
  const box = el('details', { class: 'kb-howto' }, el('summary', { text: 'Watch how (2 min video)' }));
  box.addEventListener('toggle', () => {
    const v = box.querySelector('video');
    if (box.open && !v) {
      box.append(el('video', { src: HOWTO_VIDEO, poster: HOWTO_VIDEO.replace(/\.mp4$/, '.jpg'), controls: '', playsinline: '', preload: 'metadata', 'aria-label': 'Video: how to turn on KnowBot in your theme, where it shows and its settings' }));
    } else if (!box.open && v) v.pause();
  });
  return box;
}
const usd = (cents) => `$${(Number(cents) / 100).toFixed(2)}`;
/** The phone number line: on, ready to pick (in the Studio), or the plan to switch to (Shopify's plan page). */
function phoneItem(p) {
  const n = p.number;
  if (n) {
    const text = n.paused ? `${n.display}: paused until your phone plan's billing starts.` : n.out ? `${n.display}: this month's limit of ${usd(n.limitCents)} is reached. Raise it in KnowBot Studio.`
      : `${n.display} answers texts and calls. ${usd(n.spentCents)} of your ${usd(n.limitCents)} monthly limit used.`;
    return item('Phone number', !n.paused && !n.out, text, null, n.out ? 'Limit reached' : 'Paused', { doneText: 'On' });
  }
  if (p.ready) return item('Phone number', false, 'Your plan includes a phone number.', { text: 'Pick your number', onClick: () => openFold('kb-phone-home') }, 'Optional', { todoClass: 'is-private' });
  if (p.reason === 'switching') {
    const on = p.cycleEnd ? new Date(p.cycleEnd).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : null;
    return item('Phone number', false, on ? `Your switch to KnowBot + Phone is scheduled for ${on}, when your current billing cycle ends. Phone numbers open then.` : p.message, null, 'Scheduled', { todoClass: 'is-private' });
  }
  const skip = p.reason === 'trial';
  const action = ['plan', 'trial', 'yearly', 'ended'].includes(p.reason) && p.planUrl ? { href: p.planUrl, text: skip ? 'Skip the free trial and add a number' : 'Switch to KnowBot + Phone' } : null;
  return item('Phone number', false, p.message || 'Phone numbers come with the KnowBot + Phone plan.', action, 'Optional', { todoClass: 'is-private' });
}
// whether the KnowBot app embed is switched on in the published theme, as Shopify reports it (App Bridge
// app.extensions(), Built for Shopify 4.2.3): true / false, or null where App Bridge cannot say (the status then
// falls back to where the bot was seen answering). Read again when the merchant comes back from the theme editor.
let embedActive = null, embedReading = null;
function readEmbed() {
  const api = window.shopify && window.shopify.app && typeof window.shopify.app.extensions === 'function' ? window.shopify.app : null;
  if (!api || embedReading) return;
  embedReading = api.extensions().then((list) => {
    const theme = (list || []).filter((x) => x && x.type === 'theme_app_extension');
    const blocks = theme.flatMap((x) => x.activations || []);
    const embed = blocks.find((b) => b && b.handle === 'knowbot-embed') || null;
    const was = embedActive;
    embedActive = theme.length ? !!(embed && embed.status === 'active') : null;
    if (was !== embedActive && status) renderStatus(status);
  }).catch(() => {}).finally(() => { embedReading = null; });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) readEmbed(); });
function renderStatus(s) {
  readEmbed();
  $('kb-stats-customers').hidden = !s.leadsToCustomers;
  const embedOn = embedActive ?? !!s.embed?.on;
  foldAuto('kb-status', !(s.plan?.active && embedOn && !s.live?.private));
  const list = $('kb-list');
  // the storefront password: the bot is built and tested here, and answers shoppers once the store opens (by itself)
  const priv = !!s.live?.private;
  list.replaceChildren(...[
    priv ? item('Waiting for your store to open', false, 'Your bot goes live when you remove the password.', null, 'Private', { todoClass: 'is-private', id: 'kb-store-state' })
      : item('Your store is open', true, 'Your bot answers your shoppers.', null, '', { doneText: 'Live', id: 'kb-store-state' }),
    item('Turn on in your theme', embedOn, s.embed?.linkError ? s.embed.linkError
      : embedOn ? (priv ? 'The KnowBot app embed is on in your theme. Your bot answers shoppers once your store opens.' : s.embed?.seenOn ? `The KnowBot app embed is on. Your bot is answering on ${s.embed.seenOn}.` : 'The KnowBot app embed is on in your theme.')
      : 'In the theme editor, turn on the KnowBot "Chat and search" app embed, then press Save.',
      embedOn ? null : { href: s.embed?.editorUrl, text: 'Open the theme editor' }, 'Off', { extra: embedOn ? null : howToVideo() }),
    item('Plan and billing', !!s.plan?.active, s.plan?.active ? `${planText(s.plan)}. Billed through Shopify.` : 'Choose a plan to keep your bot answering.', { href: s.planUrl, text: 'Manage plan' }),
    // a phone number for texts and calls: the "KnowBot + Phone" plan (no free trial, so choosing it skips the trial)
    s.phone ? phoneItem(s.phone) : null,
    item('Sale tracking', !!s.pixel?.connected, s.pixel?.connected ? 'Connected. Orders after a chat are counted automatically.' : 'Not connected yet. Open this page again in a minute.'),
    item('Your bot', !!s.bot?.launched, s.bot?.launched ? `${s.bot.name} is live.` : `${s.bot?.name || 'Your bot'} is built. It goes live once its files are in your KnowDrive account.`,
      s.bot?.launched ? null : { text: 'Set up your account', onClick: () => openFold('kb-kd') }, 'Next'),
  ].filter(Boolean));
}
function stopPolling() { clearTimeout(timer); timer = null; clearInterval(tick); tick = null; }
function render(s) {
  status = s; fetchedAt = Date.now();
  document.querySelector('main').setAttribute('aria-busy', 'false');
  header(s);
  $('kb-plan-go').href = s.planUrl;
  $('kb-plan-offer').textContent = offerText(s.offer);
  $('kb-plan-offer').hidden = !offerText(s.offer);
  $('kb-locked-prefs').href = s.prefsUrl || '#';
  if (!s.plan?.active && !s.bot) {
    // what Shopify reported (support detail): seen when a plan was chosen but is not recognised
    $('kb-plan-check').textContent = s.planCheck ? `Plan check: ${s.planCheck}` : '';
    $('kb-plan-check').hidden = !s.planCheck;
    show(['kb-plan']); return;
  }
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
  show(['kb-done', 'kb-try', 'kb-qs', 'kb-look', ...(s.phone ? ['kb-phone-home'] : []), 'kb-stats-home', 'kb-kd', 'kb-status']);
  kdLoad();
  renderDone(s);
  if (s.phone) phoneLoad(s); else if (phone) { phone.destroy?.(); phone = null; }
  if (!stats) statsLoad(s);
  lookSample(s);
  if (!look) lookLoad();
  // the review keeps what the merchant is typing: the status polls never rebuild it
  if (!qs) qsLoad();
  if ((imp.files?.reading || 0) + (imp.files?.waiting || 0) > 0) poll(2000);
}
// ---- Stats & Leads: the Studio's own report (studio/statsview.js, served at ./studio/), its data from ./stats/* (the
// Studio's routes for this shop's bot, behind the session token). Leads, clicks, sales and questions stay in the
// merchant's admin (App Store requirement 5.1.5). Connect your CRM stays in the Studio.
let stats = null;
const statsQs = (p = {}) => { const sp = new URLSearchParams(); for (const [k, v] of Object.entries(p)) if (v != null && v !== '') sp.set(k, String(v)); return sp.toString(); };
const statsGet = (p) => call(`stats/${p}`, { method: 'GET' });
async function statsRaw(p) {
  const res = await fetch(`./stats/${p}`, { headers: { authorization: `Bearer ${await idToken()}` } });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res;
}
const STATS_API = {
  leads: (days = 30) => statsGet(`leads?days=${encodeURIComponent(days)}`),
  leadsCsv: (days = 30) => statsRaw(`leads.csv?days=${encodeURIComponent(days)}`),
  history: (params = {}) => statsGet(`history?${statsQs(params)}`),
  historyCsv: (params = {}) => statsRaw(`history.csv?${statsQs(params)}`),
  insights: () => statsGet('insights'),
  attribution: (days = 30, tz = -new Date().getTimezoneOffset()) => statsGet(`attribution?days=${encodeURIComponent(days)}&tz=${encodeURIComponent(tz)}`),
  clicksCsv: (days = 30, tz = -new Date().getTimezoneOffset()) => statsRaw(`clicks.csv?days=${encodeURIComponent(days)}&tz=${encodeURIComponent(tz)}`),
  salesCsv: (days = 30, tz = -new Date().getTimezoneOffset()) => statsRaw(`sales.csv?days=${encodeURIComponent(days)}&tz=${encodeURIComponent(tz)}`),
  setLeadTracking: (tracking) => call('stats/leads', { method: 'PATCH', body: { tracking: !!tracking } }),
};
const loadCss = (href) => new Promise((resolve) => {
  if (document.querySelector(`link[href="${href}"]`)) return resolve();
  const link = el('link', { rel: 'stylesheet', href });
  link.addEventListener('load', resolve, { once: true }); link.addEventListener('error', resolve, { once: true });
  document.head.append(link);
  setTimeout(resolve, 1500);
});
// ---- The KnowBot number: the Studio's own panel (studio/numbers.js, served at ./studio/), its data from ./number/* (the
// Studio's number routes for this shop's bot, behind the session token). Billed on the "KnowBot + Phone" plan: pick a
// number, add it, set the monthly limit for calls and texts, all here.
let phone = null, phoneKey = '';
const PHONE_ICONS = { phone: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
  warn: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m10.3 3.9-8.2 14A2 2 0 0 0 3.8 21h16.4a2 2 0 0 0 1.7-3.1l-8.2-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></svg>' };
const phoneRequest = (p, { method = 'GET', body } = {}) => call(`number${p}`, { method, ...(method === 'GET' ? {} : { body: body || {} }) });
async function phoneLoad(s) {
  // mounted once; mounted again only when the plan's phone state changes (a switch, a number added elsewhere)
  const key = `${s.phone?.reason}|${s.phone?.ready}|${s.phone?.number?.phoneNumber || ''}`;
  if (phone && phone !== 'loading' && key === phoneKey) return;
  if (phone === 'loading') return;
  const was = phone; phone = 'loading'; phoneKey = key;
  const box = $('kb-phone-box');
  try {
    const [mod] = await Promise.all([import('./studio/numbers.js'), loadCss('./studio/statskit.css'), loadCss('./studio/golive.css')]);
    was?.destroy?.();
    box.replaceChildren();
    phone = mod.mountNumbers(box, { request: phoneRequest, planTarget: '_top', icon: (n) => PHONE_ICONS[n] || '', announce: (t) => announce(t) });
  } catch (e) {
    phone = null; phoneKey = '';
    console.error('[phone]', e);
    box.replaceChildren(el('p', { class: 'kb-p', text: "Couldn't load your phone number. Reload this page to try again." }));
  }
}
async function statsLoad(s) {
  if (stats) return;
  stats = 'loading';
  const box = $('kb-stats-box');
  try {
    const mod = await import('./studio/statsview.js');
    await Promise.all([mod.ensureCss(), loadCss('./studio/statskit.css')]);
    // sale tracking is the app's own web pixel: nothing to paste (App Store requirement 5.1.1)
    const view = mod.createStatsView({ api: STATS_API, botName: s.bot?.name || s.name || '', inline: true,
      saleSetupText: 'No order has followed a click yet. The KnowBot app counts orders by itself with its pixel, so there is nothing to set up. Your store’s own analytics count these visits too (see “How clicks and sales are counted” below).' });
    box.replaceChildren(view.el);
    view.start();
    stats = view;
  } catch (e) {
    stats = null;
    console.error('[stats]', e);
    box.replaceChildren(el('p', { class: 'kb-p', text: "Couldn't load Stats & Leads. Reload this page to try again." }));
  }
}
function poll(ms) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (document.hidden) return poll(ms);
    try { render(await call('status', { method: 'GET' })); }
    catch (e) { if (e.code === 'rate_limited') poll(ms * 2); else { say("Couldn't refresh the progress. It keeps going; reload the page to check.", true); poll(ms * 2); } }
  }, ms);
}

// ---------------------------------------------------------------- your KnowDrive account (made here)
// KnowDrive's agent onboarding: KnowBot asks KnowDrive for a free account for the merchant's email; KnowDrive emails a
// claim link. The KEEP CODE shown here is what keeps the bot working: typed when claiming, KnowBot's key survives.
// Shown (with Copy) until the merchant says they claimed the account, or the claim window ends.
let kd = null, kdLoading = false;
let kdAt = 0;
async function kdLoad() {
  // read once, then again only while files are being copied (every 10 s): the status poll runs every 2 s
  if (kdLoading || (kd && !kd.moving) || Date.now() - kdAt < 10000) return;
  kdAt = Date.now();
  kdLoading = true;
  try { kdPaint(await call('kd', { method: 'GET' })); } catch { /* the card keeps its last state */ } finally { kdLoading = false; }
}
function kdPaint(v) {
  kd = v || { state: 'none' };
  const st = kd.state;
  $('kb-kd-form').hidden = st !== 'none';
  $('kb-kd-keep').hidden = st !== 'claim';
  const note = $('kb-kd-state');
  note.hidden = st === 'none' || st === 'claim';
  if (st === 'none') {
    $('kb-kd-sub').textContent = "Your bot's files live in a free KnowDrive account that you own. Create it here: it takes a moment.";
    if (!$('kb-kd-email').value && kd.suggestEmail) $('kb-kd-email').value = kd.suggestEmail;
  } else if (st === 'claim') {
    $('kb-kd-sub').textContent = kd.moving ? 'Your account is ready. Your bot\'s files are being copied into it.' : 'Your account is ready, and your bot\'s files are in it.';
    $('kb-kd-code').textContent = kd.claim?.keepCode || '';
    $('kb-kd-to').textContent = kd.claim?.sentTo || kd.email || 'you';
    $('kb-kd-by').textContent = kd.claim?.expiresAt ? ` by ${shortDate(kd.claim.expiresAt)}` : '';
  } else if (st === 'reconnect') {
    $('kb-kd-sub').textContent = 'KnowBot can no longer reach your bot\'s files.';
    note.textContent = 'This happens when the account is claimed without the keep code. Open KnowBot Studio (More settings, under Go live) to connect your KnowDrive account again.';
  } else {
    $('kb-kd-sub').textContent = `Your bot's files are in your KnowDrive account${kd.email ? ` (${kd.email})` : ''}.`;
    note.textContent = kd.moving ? 'Copying your bot\'s files into it…' : 'You own them there, and they stay yours.';
  }
  foldAuto('kb-kd', st === 'none' || st === 'claim' || st === 'reconnect');
}
function kdError(msg) {
  const e = $('kb-kd-err');
  e.textContent = msg || ''; e.hidden = !msg;
  $('kb-kd-email').setAttribute('aria-invalid', String(!!msg));
}
$('kb-kd-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const email = $('kb-kd-email').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { kdError('Enter an email address, like you@yourstore.com.'); $('kb-kd-email').focus(); return; }
  kdError('');
  const btn = $('kb-kd-go');
  btn.disabled = true; btn.textContent = 'Creating your account…';
  try { kdPaint(await call('kd', { body: { email } })); announce('Your KnowDrive account is ready. Save your keep code.'); $('kb-kd-code').focus?.(); }
  catch (e) { kdError(e.message || "Couldn't create the account. Try again in a minute."); $('kb-kd-email').focus(); }
  finally { btn.disabled = false; btn.textContent = 'Create my free account'; }
});
$('kb-kd-email').addEventListener('input', () => { if (!$('kb-kd-err').hidden) kdError(''); });
$('kb-kd-copy').addEventListener('click', async () => {
  const code = kd?.claim?.keepCode || '';
  try { await navigator.clipboard.writeText(code); $('kb-kd-copy').textContent = 'Copied'; announce('Keep code copied.'); setTimeout(() => { $('kb-kd-copy').textContent = 'Copy code'; }, 2000); }
  catch { const r = document.createRange(); r.selectNodeContents($('kb-kd-code')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); announce('Keep code selected. Copy it with your keyboard.'); }
});
$('kb-kd-done').addEventListener('click', async () => {
  try { kdPaint(await call('kd/claimed', { body: {} })); announce('Thanks. Your account is claimed.'); } catch { /* stays as it is */ }
});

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
      j.learning ? el('p', { class: 'kb-learn-note kb-a-learn' }, el('span', { class: 'kb-pulse-dot', 'aria-hidden': 'true' }), el('span', { text: 'Your answer to this is still being learned.' })) : null,
      ...(cites.length ? [el('ol', { class: 'kb-srcs', 'aria-label': 'Sources' }, ...cites.slice(0, 6).map((c, i) => {
        const t = `${c.title || c.file || 'Source'}${c.section ? `, "${c.section}"` : ''}`;
        return el('li', {}, el('span', { class: 'kb-n', text: String(c.n || i + 1) }), c.url ? el('a', { href: c.url, target: '_blank', rel: 'noopener', text: t }) : el('span', { class: 'kb-s-t', text: t }));
      }))] : [])].filter(Boolean));
  } catch (e) {
    out.replaceChildren(el('p', { class: 'kb-a-q', text: q }), el('p', { class: 'kb-a-text', text: e.message }));
  } finally { go.disabled = false; }
}
$('kb-ask').addEventListener('submit', (ev) => { ev.preventDefault(); ask($('kb-q').value); });

// ---------------------------------------------------------------- 4. Check your bot against the questions shoppers ask most
const QS_FILTERS = [['not_found', 'Not found'], ['answered', 'Answered'], ['approved', 'Added by you'], ['skipped', 'Skipped']];
const QS_STATUS = { not_found: ['Not found', 'is-todo'], answered: ['Answered', 'is-done'], approved: ['Added by you', 'is-mine'], skipped: ['Skipped', ''], pending: ['Not asked yet', ''] };
const BLANK_RE = /\[(?!\d{1,3}\])([^[\]\n]{1,120})\](?!\()/g;
const blanksOf = (t) => [...String(t || '').matchAll(BLANK_RE)].map((m) => m[0]);
const plain = (t) => String(t || '').replace(/\s*\[\d{1,3}\]/g, '').replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g, '$1').replace(/\*\*/g, '').trim();
const when = (iso) => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };
let qsFocusNext = null;
let qs = null, qsFilter = null, qsSearch = '', qsShown = 25, qsTimer = null, qsBusy = false, qsLoaded = false;
const qsEdits = new Map();    // item id -> the text in its editor (kept across re-renders)
const qsOpen = new Set();     // item ids whose editor is open (Write a better answer, Edit)
const qsAskOpen = new Set();  // item ids whose question editor is open
/** " · 3 ready, 2 learning" (and any that couldn't be learned) for the summary line. */
function qsAddedText(ad) {
  if (!ad?.total) return '';
  const parts = [];
  if (ad.ready) parts.push(`${fmt(ad.ready)} ready`);
  if (ad.learning) parts.push(`${fmt(ad.learning)} learning`);
  if (ad.failed) parts.push(`${fmt(ad.failed)} couldn't be learned`);
  return parts.length ? ` · ${parts.join(', ')}` : '';
}
function qsSummaryText(sm) {
  // the same count as the Answered tab: the bot's answers and the merchant's added ones
  const parts = [`${fmt((sm.answered || 0) + (sm.approved || 0))} answered`, `${fmt(sm.notFound)} to review`];
  if (sm.skipped) parts.push(`${fmt(sm.skipped)} skipped`);
  return parts.join(' · ');
}
async function qsLoad(force = false) {
  if (qsLoaded && !force) return;
  qsLoaded = true;
  try { qsApply(await call('questions', { method: 'GET' })); }
  catch (e) { qsLoaded = false; if (e.code !== 'no_bot') say("Couldn't load the question check. Reload the page to try again.", true); }
}
function qsApply(v, { full = true } = {}) {
  if (full) qs = v; else qs = { ...qs, ...v, items: qs?.items, categories: qs?.categories, setup: qs?.setup };
  qsRender();
  clearTimeout(qsTimer);
  if (qs.state === 'running') qsTimer = setTimeout(qsPoll, 2000);
  else qsLearnSoon();
}
// ---- learning: the added answers' stages, every 3 s while any is learning (paused while the tab is hidden)
const QS_LEARN_MS = 3000;
const qsLearning = () => (qs?.summary?.added?.learning || 0) > 0;
function qsLearnSoon() {
  clearTimeout(qsTimer);
  qsTimer = null;
  if (!qs || qs.state === 'running' || !qsLearning() || document.hidden) return;
  qsTimer = setTimeout(qsLearnPoll, QS_LEARN_MS);
}
async function qsLearnPoll() {
  qsTimer = null;
  if (document.hidden || !qs) return;
  let v;
  try { v = await call('questions?brief=1', { method: 'GET' }); }
  catch { qsTimer = setTimeout(qsLearnPoll, QS_LEARN_MS * 2); return; }
  if (v.state === 'running') return qsApply(v, { full: false });
  qsMergeAdded(v);
}
/** A brief view's added answers (their stages) folded into the review, keeping what the merchant is typing. */
function qsMergeAdded(v) {
  const by = new Map((v.added || []).map((a) => [a.id, a]));
  const was = new Map((qs.items || []).map((x) => [x.id, x.ingest?.stage || null]));
  const ready = [], failed = [];
  const items = (qs.items || []).map((x) => {
    const a = by.get(x.id);
    if (!a || x.status !== 'approved') return x;
    const before = was.get(x.id), now = a.ingest?.stage || null;
    if (before === 'learning' && now === 'ready') ready.push(x);
    if (before === 'learning' && now === 'failed') failed.push(x);
    return { ...x, ingest: a.ingest, check: a.check };
  });
  const changed = JSON.stringify(items.map((x) => x.ingest)) !== JSON.stringify((qs.items || []).map((x) => x.ingest)) || JSON.stringify(v.summary?.added) !== JSON.stringify(qs.summary?.added);
  qs = { ...qs, ...v, items, categories: qs.categories, setup: qs.setup };
  if (changed) keepFocus(() => qsRender());
  if (ready.length === 1) announce(`Ready: your bot can use your answer to "${ready[0].q}".`);
  else if (ready.length > 1) announce(`${fmt(ready.length)} of your answers are ready. Your bot can use them.`);
  if (failed.length) announce(failed.length === 1 ? `Your answer to "${failed[0].q}" couldn't be learned. Retry it.` : `${fmt(failed.length)} of your answers couldn't be learned. Retry them.`);
  qsLearnSoon();
}
/** Re-render without losing the merchant's place: the focused field (by id) gets its focus and caret back. */
function keepFocus(fn) {
  const a = document.activeElement;
  const id = a && a !== document.body ? a.id : null;
  const sel = a && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  fn();
  if (!id) return;
  const n = $(id);
  if (n && n !== document.activeElement) { n.focus({ preventScroll: true }); if (sel) try { n.setSelectionRange(sel[0], sel[1]); } catch { /* not a text field */ } }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && qs && !qsTimer && qs.state !== 'running' && qsLearning()) qsLearnPoll(); });
async function qsPoll() {
  if (document.hidden) { qsTimer = setTimeout(qsPoll, 2000); return; }
  try {
    const v = await call('questions?brief=1', { method: 'GET' });
    if (v.state === 'running') qsApply(v, { full: false });
    else qsApply(await call('questions', { method: 'GET' }));
  } catch { qsTimer = setTimeout(qsPoll, 5000); }
}
function qsRender() {
  if (!qs) return;
  const running = qs.state === 'running';
  const ran = qs.state !== 'none' && !!qs.items?.length;
  foldAuto('kb-qs', !ran || running);
  $('kb-qs-intro').hidden = running || ran;
  $('kb-qs-running').hidden = !running;
  $('kb-qs-review').hidden = running || !ran;
  const chip = $('kb-qs-chip');
  chip.hidden = !ran && !running;
  chip.className = `kb-chip ${running ? 'is-live' : qs.summary.notFound ? 'is-todo' : 'is-done'}`;
  chip.textContent = running ? 'Checking' : qs.summary.notFound ? `${fmt(qs.summary.notFound)} to review` : 'Checked';
  if (!running && !ran) qsRenderPick();
  if (running) qsRenderRun();
  if (ran && !running) qsRenderReview();
  qsRenderUndo();
}
// ---- choose the questions
function qsRenderPick() {
  const box = $('kb-qs-cats');
  if (box.dataset.ready === '1' || !qs.categories) return qsCount();
  box.dataset.ready = '1';
  const offCats = new Set(qs.setup?.offCats || []), off = new Set(qs.setup?.off || []);
  box.replaceChildren(...qs.categories.filter((c) => c.id !== 'custom').map((c) => {
    const all = el('input', { type: 'checkbox', id: `kb-qc-${c.id}`, 'data-cat': c.id, checked: !offCats.has(c.id) });
    const list = el('ul', { class: 'kb-qlist' }, ...c.questions.map((q) => el('li', {}, el('label', { class: 'kb-qpick' },
      el('input', { type: 'checkbox', 'data-q': q.id, 'data-of': c.id, checked: !offCats.has(c.id) && !off.has(q.id) }), el('span', { text: q.q })))));
    all.addEventListener('change', () => { for (const i of list.querySelectorAll('input')) i.checked = all.checked; all.indeterminate = false; qsCount(); });
    list.addEventListener('change', () => { const ins = [...list.querySelectorAll('input')]; const on = ins.filter((i) => i.checked).length; all.checked = on > 0; all.indeterminate = on > 0 && on < ins.length; qsCount(); });
    return el('li', { class: 'kb-cat' }, el('div', { class: 'kb-cat-top' }, el('label', { class: 'kb-qpick kb-qpick-cat', for: `kb-qc-${c.id}` }, all, el('b', { text: c.label })),
      el('span', { class: 'kb-mono kb-small', id: `kb-qc-${c.id}-n`, text: `${c.questions.length}` })),
    el('details', { class: 'kb-cat-more' }, el('summary', { text: `See the ${c.questions.length} questions`, 'aria-label': `See the ${c.label} questions` }), list));
  }));
  $('kb-qs-custom').value = (qs.setup?.custom || []).map((c) => c.q).join('\n');
  qsCount();
}
const customQs = () => [...new Set($('kb-qs-custom').value.split('\n').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean))];
function qsCount() {
  const n = document.querySelectorAll('#kb-qs-cats input[data-q]:checked').length + Math.min(50, customQs().length);
  $('kb-qs-pick-n').textContent = fmt(n);
  const c = customQs().length;
  $('kb-qs-custom-n').textContent = c > 50 ? `${c} of 50: remove ${c - 50} to start` : `${c} of 50`;
  $('kb-qs-custom-n').classList.toggle('is-bad', c > 50);
  for (const cat of document.querySelectorAll('#kb-qs-cats input[data-cat]')) {
    const ins = [...document.querySelectorAll(`#kb-qs-cats input[data-of="${cat.dataset.cat}"]`)];
    const k = $(`kb-qc-${cat.dataset.cat}-n`); if (k) k.textContent = `${ins.filter((i) => i.checked).length} of ${ins.length}`;
  }
  $('kb-qs-start').disabled = !n || c > 50 || qsBusy;
  $('kb-qs-start').textContent = n ? `Start with ${fmt(n)} ${n === 1 ? 'question' : 'questions'}` : 'Start';
}
$('kb-qs-custom').addEventListener('input', qsCount);
async function qsStart(btn, { again = false } = {}) {
  qsBusy = true; btn.disabled = true; const label = btn.textContent; btn.textContent = 'Starting…';
  try {
    if (!again) {
      const cats = [...document.querySelectorAll('#kb-qs-cats input[data-cat]')];
      const offCats = cats.filter((c) => !c.checked && !c.indeterminate).map((c) => c.dataset.cat);
      const off = [...document.querySelectorAll('#kb-qs-cats input[data-q]:not(:checked)')].filter((i) => !offCats.includes(i.dataset.of)).map((i) => i.dataset.q);
      await call('questions/setup', { method: 'PUT', body: { offCats, off, custom: customQs() } });
    }
    const v = await call('questions/run', { body: {} });
    announce('Checking your bot. You can leave this page.');
    qsApply(v, { full: false });
  } catch (e) {
    say(e.status === 429 || e.code === 'running' || e.code === 'too_many' ? e.message : "Couldn't start the check. Try again in a minute.", true);
  } finally { qsBusy = false; btn.disabled = false; btn.textContent = label; if (!again) qsCount(); }
}
$('kb-qs-start').addEventListener('click', (ev) => qsStart(ev.currentTarget));
$('kb-qs-again').addEventListener('click', (ev) => qsStart(ev.currentTarget, { again: true }));
// ---- running
function qsRenderRun() {
  const r = qs.run || {};
  $('kb-qs-run-t').textContent = r.again ? 'Asking your bot again' : 'Asking your bot';
  $('kb-qs-run-n').textContent = `${fmt(r.done)} / ${fmt(r.total)}`;
  const pct = bar($('kb-qs-bar'), r.done, r.total);
  $('kb-qs-run-sub').textContent = `Question ${fmt(Math.min(r.total, r.done + 1))} of ${fmt(r.total)}. So far: ${fmt(r.answered)} answered, ${fmt(r.notFound)} not found. You can leave this page; it keeps going.`;
  announce(`Checking your bot: ${Math.floor(pct / 25) * 25}% done.`);
}
$('kb-qs-cancel').addEventListener('click', async (ev) => {
  const b = ev.currentTarget; b.disabled = true;
  try { qsApply(await call('questions/run', { method: 'DELETE' }), { full: false }); await qsLoad(true); }
  catch (e) { say(e.code === 'not_running' ? '' : "Couldn't cancel the check. Try again.", e.code !== 'not_running'); await qsLoad(true); }
  finally { b.disabled = false; }
});
// ---- the review
function qsRenderReview() {
  const sm = qs.summary;
  if (!qsFilter) qsFilter = sm.notFound ? 'not_found' : 'answered';
  // the merchant's own answers answer their questions now: Answered lists them too (tagged), and "Added by you" only them
  const counts = { not_found: sm.notFound, answered: sm.answered + sm.approved, approved: sm.approved, skipped: sm.skipped };
  const ad = sm.added || null;
  $('kb-qs-tabs').replaceChildren(...QS_FILTERS.map(([k, label]) => {
    // "Added by you" also says how many are still being learned
    const learn = k === 'approved' && ad?.learning ? el('span', { class: 'kb-tab-learn', id: 'kb-qs-tab-learn' }, el('span', { class: 'kb-pulse-dot', 'aria-hidden': 'true' }), `${fmt(ad.learning)} learning`) : null;
    const b = el('button', { type: 'button', class: 'kb-tab', 'aria-pressed': String(qsFilter === k) }, label, el('span', { class: 'kb-tab-n kb-mono', text: fmt(counts[k] || 0) }), learn);
    b.addEventListener('click', () => qsSetFilter(k));
    return b;
  }));
  // a short pointer to the merchant's own answers (the list itself is the review below)
  const mine = $('kb-qs-mine');
  mine.hidden = !sm.approved || qsFilter === 'approved';
  $('kb-qs-mine-t').textContent = `${fmt(sm.approved)} ${sm.approved === 1 ? 'answer' : 'answers'} added by you${qsAddedText(ad)}`;
  const st = qs.run?.state;
  const stopped = $('kb-qs-stopped');
  stopped.textContent = st === 'cancelled' ? `The check was cancelled after ${fmt(qs.run.done)} of ${fmt(qs.run.total)} questions. Run it again to ask the rest.` : st === 'error' ? (qs.run.error?.message || 'The check stopped.') : `${qsSummaryText(sm)}.`;
  stopped.hidden = false;
  stopped.classList.toggle('is-error', st === 'error');
  const all = $('kb-qs-approve-all');
  all.hidden = qsFilter !== 'not_found' || !sm.clean;
  all.textContent = `Approve all without blanks (${fmt(sm.clean)})`;
  const q = qsSearch.toLowerCase();
  const items = qsVisible();
  const groups = [];
  for (const c of qs.categories || []) {
    const all = items.filter((it) => it.category === c.id);
    if (!all.length) continue;
    const limit = qsCatShown.get(c.id) || QS_PER_CAT;
    // the open item is always shown, even past the category's limit
    const its = all.filter((it, i) => i < limit || it.id === qsOpenId);
    const reviewable = all.filter((it) => it.status === 'not_found' || it.status === 'answered').length;
    const skipAll = reviewable && (qsFilter === 'not_found' || qsFilter === 'answered') ? el('button', { type: 'button', class: 'kb-link-btn', 'aria-label': `Skip all in ${c.label}`, text: 'Skip all in this category' }) : null;
    skipAll?.addEventListener('click', () => qsBulk({ action: 'skip_category', category: c.id }, skipAll));
    const more = all.length > its.length ? el('button', { type: 'button', class: 'kb-link-btn kb-qmore', text: `Show ${fmt(Math.min(QS_PER_CAT, all.length - its.length))} more`, 'aria-label': `Show more in ${c.label}` }) : null;
    more?.addEventListener('click', () => { qsCatShown.set(c.id, limit + QS_PER_CAT); qsRenderReview(); });
    // categories are collapsed except the first one with questions (and any the merchant opened, or a search matches)
    if (!qsCatInit) { qsCatInit = true; qsCatOpen.add(c.id); }
    const openCat = !!q || qsCatOpen.has(c.id) || (!!qsOpenId && all.some((it) => it.id === qsOpenId));
    const head = el('button', { type: 'button', class: 'kb-qcat', id: `kb-qg-${c.id}`, 'aria-expanded': String(openCat), 'aria-controls': `kb-qgl-${c.id}` },
      el('span', { class: 'kb-qrow-caret', 'aria-hidden': 'true' }), el('span', { class: 'kb-qcat-t', text: c.label }), el('span', { class: 'kb-count', text: fmt(all.length) }));
    head.addEventListener('click', () => { if (openCat) { qsCatOpen.delete(c.id); if (all.some((it) => it.id === qsOpenId)) qsOpenId = null; } else qsCatOpen.add(c.id); qsRenderReview(); $(`kb-qg-${c.id}`)?.focus(); });
    groups.push(el('section', { class: `kb-qgroup${openCat ? ' is-open' : ''}`, 'aria-labelledby': `kb-qg-${c.id}` },
      el('div', { class: 'kb-qgroup-top' }, el('h3', { class: 'kb-h3' }, head), openCat ? skipAll : null),
      openCat ? el('ul', { class: 'kb-qrows', id: `kb-qgl-${c.id}` }, ...its.map((it) => el('li', {}, qsItem(it)))) : null, openCat ? more : null));
  }
  const empty = { not_found: 'Nothing to review. Every question was answered, added or skipped.', answered: 'No answered questions here.', approved: 'No answers added by you yet. Approve a suggested answer to add it to your bot.', skipped: 'No skipped questions.' }[qsFilter];
  $('kb-qs-list').replaceChildren(...(groups.length ? groups : [el('p', { class: 'kb-empty-note', text: q ? 'No questions match your search.' : empty })]));
  $('kb-qs-more').hidden = true;
}
const QS_PER_CAT = 10;
const qsCatShown = new Map();   // category -> rows shown
const qsCatOpen = new Set();    // categories the merchant opened
let qsCatInit = false;
let qsOpenId = null;            // the one item open (expanded) in the review
function qsSetFilter(k) { qsFilter = k; qsCatShown.clear(); qsCatOpen.clear(); qsCatInit = false; qsOpenId = null; $('kb-qs-confirm').hidden = true; qsRenderReview(); }
$('kb-qs-mine-go').addEventListener('click', () => {
  qsSetFilter('approved');
  $('kb-qs-tabs').scrollIntoView({ block: 'start', behavior: 'smooth' });
  ($('kb-qs-list').querySelector('.kb-qrow') || [...$('kb-qs-tabs').children].find((b) => b.getAttribute('aria-pressed') === 'true'))?.focus({ preventScroll: true });
  announce(`Showing the ${fmt(qs.summary.approved)} ${qs.summary.approved === 1 ? 'answer' : 'answers'} added by you.`);
});
/** Does an item belong under the current filter? Answered also holds the answers the merchant added. */
const qsInFilter = (it) => it.status === qsFilter || (qsFilter === 'answered' && it.status === 'approved');
/** The items the review lists now (the filter and the search), in category order. */
function qsVisible() {
  const q = qsSearch.toLowerCase();
  const order = new Map((qs.categories || []).map((c, i) => [c.id, i]));
  return (qs.items || []).filter((it) => qsInFilter(it) && (!q || it.q.toLowerCase().includes(q)))
    .map((it, i) => [it, i]).sort((x, y) => (order.get(x[0].category) ?? 99) - (order.get(y[0].category) ?? 99) || x[1] - y[1]).map((x) => x[0]);
}
function qsToggle(id, { focus = 'row' } = {}) {
  qsOpenId = qsOpenId === id ? null : id;
  qsRenderReview();
  const row = $(`kb-qr-${id}`);
  if (focus === 'editor' && qsOpenId === id) ($(`kb-qa-${id}`) || row)?.focus(); else row?.focus();
  if (qsOpenId === id) row?.scrollIntoView({ block: 'nearest' });
}
$('kb-qs-search').addEventListener('input', (ev) => { qsSearch = ev.target.value.trim(); qsCatShown.clear(); qsRenderReview(); });
/** A textarea that shows its [blanks] highlighted (a mirror behind it), with a live note and an Approve that waits for them. */
function editor(it, text, { label, onInput } = {}) {
  const id = `kb-qa-${it.id}`;
  const back = el('div', { class: 'kb-ta-back', 'aria-hidden': 'true' });
  const ta = el('textarea', { id, class: 'kb-ta kb-ta-front', rows: '4', maxlength: String(qs.limits?.answer || 4000), 'aria-describedby': `${id}-blanks` });
  ta.value = text;
  const note = el('p', { class: 'kb-blanks', id: `${id}-blanks` });
  const paint = () => {
    const t = ta.value;
    back.replaceChildren();
    let at = 0;
    for (const m of t.matchAll(BLANK_RE)) { if (m.index > at) back.append(t.slice(at, m.index)); back.append(el('mark', { text: m[0] })); at = m.index + m[0].length; }
    back.append(`${t.slice(at)}\n`);
    back.scrollTop = ta.scrollTop;
    const b = blanksOf(t);
    note.replaceChildren(...(b.length ? [`Fill in ${b.length === 1 ? 'the blank' : `${b.length} blanks`} to approve: `, ...b.slice(0, 6).flatMap((x, i) => [i ? ', ' : '', el('mark', { text: x })])] : [t.trim() ? 'No blanks left. Check it reads right, then approve.' : 'Write the answer.']));
    note.classList.toggle('is-todo', !!b.length);
    onInput?.(t, b);
  };
  ta.addEventListener('input', () => { qsEdits.set(it.id, ta.value); paint(); });
  ta.addEventListener('scroll', () => { back.scrollTop = ta.scrollTop; });
  queueMicrotask(paint);
  return { node: el('div', { class: 'kb-editor' }, el('label', { class: 'kb-label', for: id, text: label }), el('div', { class: 'kb-ta-wrap' }, back, ta), note), ta, paint };
}
function srcList(sources, label) {
  if (!sources?.length) return null;
  return el('p', { class: 'kb-qsrc' }, `${label} `, ...sources.slice(0, 5).flatMap((s, i) => [i ? ', ' : '', s.url ? el('a', { href: s.url, target: '_blank', rel: 'noopener', text: s.title || 'Source' }) : el('span', { text: s.title || 'Source' })]));
}
function btn(text, cls, onClick, extra = {}) { const b = el('button', { type: 'button', class: cls, text, ...extra }); b.addEventListener('click', () => onClick(b)); return b; }
function history(it) {
  if (!it.audit?.length) return null;
  return el('details', { class: 'kb-audit' }, el('summary', { text: `History (${it.audit.length})` }),
    el('ul', {}, ...[...it.audit].reverse().map((a) => el('li', {}, el('b', { text: a.action.charAt(0).toUpperCase() + a.action.slice(1) }), ` ${a.by ? `by ${a.by}, ` : ''}${when(a.at)}${a.note ? `. ${a.note}` : ''}`))));
}
/** One line of preview for a row: the draft, the bot's answer or the added answer. */
function qsPreview(it) {
  const t = it.status === 'approved' ? it.file?.text : it.status === 'answered' ? plain(it.answer?.text) : qsEdits.get(it.id) ?? it.draft?.text ?? plain(it.answer?.text);
  return String(t || '').replace(/\s+/g, ' ').trim();
}
/** An added answer's chip: Added by you · Learning / Ready, or Couldn't be learned. */
function qsAddedChip(it) {
  const st = it.ingest?.stage;
  if (st === 'learning') return el('span', { class: 'kb-chip kb-chip-sm is-live', id: `kb-qst-${it.id}` }, el('span', { class: 'kb-pulse-dot', 'aria-hidden': 'true' }), 'Added by you · Learning');
  if (st === 'ready') return el('span', { class: 'kb-chip kb-chip-sm is-done', id: `kb-qst-${it.id}` }, 'Added by you · Ready');
  if (st === 'failed') return el('span', { class: 'kb-chip kb-chip-sm is-bad', id: `kb-qst-${it.id}`, text: "Couldn't be learned" });
  return el('span', { class: 'kb-chip kb-chip-sm is-mine', id: `kb-qst-${it.id}`, text: 'Added by you' });
}
function qsItem(it) {
  const [stLabel, stCls] = QS_STATUS[it.status] || ['', ''];
  const open = qsOpenId === it.id;
  const nb = it.status === 'not_found' ? blanksOf(qsEdits.get(it.id) ?? it.draft?.text).length : 0;
  const row = el('button', { type: 'button', class: 'kb-qrow', id: `kb-qr-${it.id}`, 'aria-expanded': String(open), 'aria-controls': `kb-qd-${it.id}` },
    el('span', { class: 'kb-qrow-main' }, el('span', { class: 'kb-qi-q', text: it.q }), el('span', { class: 'kb-qrow-prev', text: qsPreview(it) || ' ' })),
    el('span', { class: 'kb-qi-chips' },
      it.tailored ? el('span', { class: 'kb-chip kb-chip-sm', title: it.generic ? `Asked for your store. Usually: ${it.generic}` : 'Asked for your store', text: 'For your store' }) : null,
      it.custom ? el('span', { class: 'kb-chip kb-chip-sm', text: 'Your question' }) : null,
      it.decision === 'ok' ? el('span', { class: 'kb-chip kb-chip-sm is-done', text: 'Looks right' }) : null,
      nb ? el('span', { class: 'kb-chip kb-chip-sm is-draft', text: `${nb} ${nb === 1 ? 'blank' : 'blanks'}` }) : null,
      it.status === 'approved' ? qsAddedChip(it) : el('span', { class: `kb-chip kb-chip-sm ${stCls}`, text: stLabel })),
    el('span', { class: 'kb-qrow-caret', 'aria-hidden': 'true' }));
  row.addEventListener('click', () => qsToggle(it.id, { focus: 'row' }));
  const wrap = el('div', { class: `kb-qi is-${it.status}${open ? ' is-open' : ''}`, id: `kb-qi-${it.id}` }, row);
  if (open) wrap.append(el('div', { class: 'kb-qd', id: `kb-qd-${it.id}`, role: 'region', 'aria-label': it.q }, ...qsDetail(it)));
  return wrap;
}
function qsDetail(it) {
  const kids = [];
  // edit the question (asked again at once)
  if (qsAskOpen.has(it.id)) {
    const qid = `kb-qq-${it.id}`;
    const input = el('input', { id: qid, class: 'kb-input', type: 'text', maxlength: String(qs.limits?.question || 300) });
    input.value = it.q;
    kids.push(el('div', { class: 'kb-qedit' }, el('label', { class: 'kb-label', for: qid, text: 'Question' }), input,
      el('div', { class: 'kb-row kb-row-sm' }, btn('Save and ask again', 'kb-btn', (b) => qsAct(it, { action: 'edit_question', question: input.value }, b, { busy: 'Asking again…', after: () => qsAskOpen.delete(it.id) })),
        btn('Cancel', 'kb-btn kb-btn-2', () => { qsAskOpen.delete(it.id); qsRenderReview(); }))));
  }
  if (it.error) kids.push(el('p', { class: 'kb-note is-error', text: it.error }));
  if (it.status === 'not_found') {
    const d = it.draft || { text: '', sources: [] };
    kids.push(el('p', { class: 'kb-qi-why' }, el('span', { class: 'kb-chip kb-chip-sm is-draft', text: 'Draft' }), d.edited ? ' Your edited answer. It is not in your bot until you approve it.' : d.template ? " Your store's information doesn't cover this yet, so this is a template to complete." : ' Suggested from your store\'s information. Check it before you approve.'));
    let approve;
    const ed = editor(it, qsEdits.get(it.id) ?? d.text, { label: 'Suggested answer', onInput: (t, b) => { if (approve) approve.disabled = !!b.length || !t.trim(); } });
    approve = btn('Approve and add to your bot', 'kb-btn', (b) => qsAct(it, { action: 'approve', text: ed.ta.value }, b, { busy: 'Adding…', done: 'approve' }));
    kids.push(ed.node, srcList(d.sources, 'Drawn from:'),
      el('div', { class: 'kb-row kb-row-sm' }, approve, btn('Skip', 'kb-btn kb-btn-2', (b) => qsAct(it, { action: 'skip' }, b), { 'aria-label': `Skip: ${it.q}` }),
        btn('Edit question', 'kb-link-btn', () => { qsAskOpen.add(it.id); qsRenderReview(); $(`kb-qq-${it.id}`)?.focus(); }),
        qsEdits.has(it.id) && qsEdits.get(it.id) !== d.text ? btn('Save draft', 'kb-link-btn', (b) => qsAct(it, { action: 'save_draft', text: ed.ta.value }, b, { after: () => qsEdits.delete(it.id) })) : null));
  } else if (it.status === 'answered') {
    kids.push(el('div', { class: 'kb-qa-bot' }, el('span', { class: 'kb-small', text: 'Your bot answers:' }), richText(String(it.answer?.text || ''))), srcList(it.answer?.sources, 'Sources:'));
    if (qsOpen.has(it.id)) {
      let approve;
      const ed = editor(it, qsEdits.get(it.id) ?? plain(it.answer?.text), { label: 'Your answer', onInput: (t, b) => { if (approve) approve.disabled = !!b.length || !t.trim(); } });
      approve = btn('Approve and add to your bot', 'kb-btn', (b) => qsAct(it, { action: 'approve', text: ed.ta.value }, b, { busy: 'Adding…', after: () => qsOpen.delete(it.id) }));
      kids.push(ed.node, el('div', { class: 'kb-row kb-row-sm' }, approve, btn('Cancel', 'kb-btn kb-btn-2', () => { qsOpen.delete(it.id); qsEdits.delete(it.id); qsRenderReview(); })));
    } else {
      kids.push(el('div', { class: 'kb-row kb-row-sm' }, it.decision === 'ok' ? btn('Undo looks right', 'kb-btn kb-btn-2', (b) => qsAct(it, { action: 'unok' }, b)) : btn('Looks right', 'kb-btn kb-btn-2', (b) => qsAct(it, { action: 'ok' }, b), { 'aria-label': `Looks right: ${it.q}` }),
        btn('Write a better answer', 'kb-link-btn', () => { qsOpen.add(it.id); qsRenderReview(); $(`kb-qa-${it.id}`)?.focus(); }),
        btn('Skip', 'kb-link-btn', (b) => qsAct(it, { action: 'skip' }, b), { 'aria-label': `Skip: ${it.q}` })));
    }
  } else if (it.status === 'approved') {
    kids.push(...approvedBody(it));
  } else if (it.status === 'skipped') {
    kids.push(el('div', { class: 'kb-row kb-row-sm' }, btn('Un-skip', 'kb-btn kb-btn-2', (b) => qsAct(it, { action: 'unskip' }, b), { 'aria-label': `Un-skip: ${it.q}` })));
  }
  kids.push(history(it));
  return kids.filter(Boolean);
}
/** An answer the merchant added: its text, then Edit (a new version in place) and Remove. */
function approvedBody(it, { where = 'review' } = {}) {
  const text = it.file?.text ?? it.text ?? '';
  const key = `${where}:${it.id}`;
  const out = [];
  if (qsOpen.has(key)) {
    let save;
    const ed = editor({ ...it, id: `${where}-${it.id}` }, qsEdits.get(key) ?? text, { label: 'Answer', onInput: (t, b) => { qsEdits.set(key, t); if (save) save.disabled = !!b.length || !t.trim(); } });
    save = btn('Save', 'kb-btn', (b) => qsAct(it, { action: 'approve', text: ed.ta.value }, b, { busy: 'Saving…', after: () => { qsOpen.delete(key); qsEdits.delete(key); } }));
    out.push(ed.node, el('div', { class: 'kb-row kb-row-sm' }, save, btn('Cancel', 'kb-btn kb-btn-2', () => { qsOpen.delete(key); qsEdits.delete(key); qsRender(); })));
  } else {
    out.push(el('p', { class: 'kb-qa-text', text }));
    const learn = qsLearnNote(it);
    if (learn) out.push(learn);
    const st = it.ingest?.stage;
    out.push(el('div', { class: 'kb-row kb-row-sm' },
      st === 'failed' ? btn('Retry', 'kb-btn', (b) => qsAct(it, { action: 'retry' }, b, { busy: 'Retrying…' }), { 'aria-label': `Retry learning: ${it.q}`, id: `kb-qretry-${it.id}` }) : null,
      btn('Edit', 'kb-btn kb-btn-2', () => { qsOpen.add(key); qsRender(); $(`kb-qa-${where}-${it.id}`)?.focus(); }, { 'aria-label': `Edit the answer: ${it.q}` }),
      btn('Remove from your bot', 'kb-link-btn is-bad', (b) => qsAct(it, { action: 'remove' }, b, { busy: 'Removing…', done: 'remove' }), { 'aria-label': `Remove from your bot: ${it.q}` })));
  }
  return out;
}
/** Where an added answer is: learning (with how long), ready (and whether the last check used it), or couldn't be learned. */
function qsLearnNote(it) {
  const st = it.ingest?.stage;
  const id = `kb-qin-${it.id}`;
  if (st === 'learning') {
    // an edit is a new version of the file: the earlier one is gone at once, so the bot waits for this one
    const again = ['edited', 'undo (edit)', 'question edited', 'learning retried'].includes(it.audit?.at(-1)?.action);
    return el('p', { class: 'kb-learn-note', id }, el('span', { class: 'kb-pulse-dot', 'aria-hidden': 'true' }),
      el('span', { text: again ? 'Your bot can use this version once it\'s learned (usually in a moment).' : 'Your bot can use this answer once it\'s learned (usually in a moment).' }));
  }
  if (st === 'failed') return el('p', { class: 'kb-learn-note is-bad', id }, el('b', { text: "Couldn't be learned. " }), `${it.ingest.reason || 'Something went wrong while learning it.'} Retry to learn it again.`);
  if (st === 'ready' && it.check === 'not_found') return el('p', { class: 'kb-note is-todo-note', id, text: "Ready, but your bot didn't use it for this question on the last check. Try rewording the question or answer." });
  if (st === 'ready') return el('p', { class: 'kb-learn-note is-done', id }, el('span', { class: 'kb-learn-check', 'aria-hidden': 'true' }), el('span', { text: 'Ready. Your bot uses this answer.' }));
  return null;
}
async function qsAct(it, body, b, { busy = null, after = null } = {}) {
  if (b) { b.disabled = true; if (busy) { b.dataset.label = b.textContent; b.textContent = busy; } }
  try {
    const before = qsVisible().map((x) => x.id);
    const j = await call('questions/item', { body: { id: it.id, ...body } });
    after?.();
    if (qsOpenId === it.id && ['approve', 'skip'].includes(body.action) && it.status === 'not_found') {
      // the next question that needs review opens by itself
      const at = before.indexOf(it.id);
      const next = [...before.slice(at + 1), ...before.slice(0, Math.max(0, at))].find((id) => id !== it.id && (qs.items || []).find((x) => x.id === id)?.status === 'not_found');
      qsOpenId = next || null;
      qsFocusNext = next || null;
    }
    if (body.action === 'approve' || body.action === 'save_draft') qsEdits.delete(it.id);
    const items = (qs.items || []).map((x) => (x.id === j.item.id ? j.item : x));
    if (!items.some((x) => x.id === j.item.id)) items.push(j.item);
    qsApply({ ...qs, ...j, items }, { full: true });
    if (qsFocusNext) { const n = qsFocusNext; qsFocusNext = null; const r = $(`kb-qr-${n}`); r?.focus(); r?.scrollIntoView({ block: 'nearest' }); }
    if (['approve', 'remove', 'retry'].includes(body.action)) qsStatusSoon();
    const msg = { approve: 'Added. Your bot is learning it.', remove: 'Removed from your bot.', skip: 'Skipped.', unskip: 'Back in the list.', ok: 'Marked as right.', edit_question: 'Asked again.', retry: 'Learning it again.' }[body.action];
    if (msg) announce(msg);
    say('');
  } catch (e) {
    if (b && b.isConnected) { b.disabled = false; if (b.dataset.label) b.textContent = b.dataset.label; }
    say(e.code === 'placeholders' || e.status === 429 || e.status === 400 || e.status === 409 || e.status === 413 ? e.message : "Couldn't save that. Try again in a minute.", true);
  }
}
/** The summary's knowledge map and learning bar follow the answers added or removed (one status read, then its polling). */
let qsStatusT = null;
function qsStatusSoon() { clearTimeout(qsStatusT); qsStatusT = setTimeout(async () => { try { render(await call('status', { method: 'GET' })); } catch { /* the next poll */ } }, 600); }
async function qsBulk(body, b) {
  b.disabled = true;
  try {
    const j = await call('questions/bulk', { body });
    qsApply(j);
    if (body.action === 'approve_clean') qsStatusSoon();
    announce(body.action === 'approve_clean' ? `${fmt(j.approved)} answers added to your bot.` : `${fmt(j.skipped)} questions skipped.`);
    say('');
  } catch (e) {
    say(e.code === 'count_changed' || e.status === 429 || e.status === 409 ? e.message : "Couldn't do that. Try again in a minute.", true);
    if (e.code === 'count_changed') await qsLoad(true);
  } finally { if (b.isConnected) b.disabled = false; }
}
$('kb-qs-approve-all').addEventListener('click', () => {
  const n = qs.summary.clean;
  $('kb-qs-confirm-t').textContent = `Add ${fmt(n)} ${n === 1 ? 'answer' : 'answers'} to your bot?`;
  $('kb-qs-confirm-p').textContent = `The ${fmt(n)} suggested ${n === 1 ? 'answer' : 'answers'} with no blanks left ${n === 1 ? 'is' : 'are'} added as ${n === 1 ? 'it is' : 'they are'}. Your bot can use ${n === 1 ? 'it' : 'them'} once ${n === 1 ? 'it\'s' : 'they\'re'} learned (usually in a moment). You can edit or remove ${n === 1 ? 'it' : 'each one'} later.`;
  $('kb-qs-confirm-go').textContent = `Add ${fmt(n)} ${n === 1 ? 'answer' : 'answers'}`;
  $('kb-qs-confirm').hidden = false;
  $('kb-qs-confirm-go').focus();
});
$('kb-qs-confirm-no').addEventListener('click', () => { $('kb-qs-confirm').hidden = true; $('kb-qs-approve-all').focus(); });
$('kb-qs-confirm-go').addEventListener('click', async (ev) => { await qsBulk({ action: 'approve_clean', count: qs.summary.clean }, ev.currentTarget); $('kb-qs-confirm').hidden = true; });
function qsRenderUndo() {
  const u = qs.undo;
  $('kb-qs-undo').hidden = !u;
  if (!u) return;
  $('kb-qs-undo-t').textContent = `${{ approve: 'Added to your bot', edit: 'Answer saved', remove: 'Removed from your bot' }[u.action] || 'Saved'}: ${u.q || ''}`;
}
$('kb-qs-undo-go').addEventListener('click', async (ev) => {
  const b = ev.currentTarget; b.disabled = true;
  try {
    const j = await call('questions/undo', { body: {} });
    const items = (qs.items || []).map((x) => (x.id === j.item.id ? j.item : x));
    qsApply({ ...qs, ...j, items });
    qsStatusSoon();
    announce('Undone.');
  } catch (e) { say(e.code === 'nothing_to_undo' ? e.message : "Couldn't undo that. Try again.", true); await qsLoad(true); }
  finally { b.disabled = false; }
});

// ---------------------------------------------------------------- Chat appearance
let look = null;            // the saved look (GET look): text, colours, logo, defaults, limits, brand availability
let pendingLogo;            // undefined: no change · a data URL: a new logo to upload on Save · null: remove it on Save
const LOGO_BOX = 256, LOGO_MAX = 150 * 1024;
const lookSay = (t, bad = false) => { const n = $('kb-look-status'); n.textContent = t || ''; n.classList.toggle('is-bad', !!bad); };
const logoUrl = (path) => { try { return new URL(path, location.origin).href; } catch { return null; } };
/** The logo the preview shows now: a new one waiting for Save, else the saved one (none after Remove). */
const currentLogo = () => (pendingLogo === null ? null : pendingLogo || (look?.logo?.path ? logoUrl(look.logo.path) : null));
/** A logo file (or a data URL from the store's brand) → a PNG (else WebP) data URL fitted inside 256 × 256, at most 150 KB. */
async function fitLogo(src) {
  const isFile = typeof src !== 'string';
  if (isFile && !/^image\/(png|jpeg|webp|svg\+xml)$/.test(src.type)) throw new Error('Use a PNG, JPG, WebP or SVG image.');
  if (isFile && src.size > 5 * 1024 * 1024) throw new Error('That image is over 5 MB. Use a smaller file.');
  const url = isFile ? URL.createObjectURL(src) : src;
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    let w = img.naturalWidth || LOGO_BOX, h = img.naturalHeight || LOGO_BOX;
    if (w < 16 || h < 16) throw new Error('That image is too small. Use one at least 64 px wide.');
    const k = Math.min(1, LOGO_BOX / w, LOGO_BOX / h);
    w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    for (const [type, q] of [['image/png'], ['image/webp', 0.92], ['image/webp', 0.8]]) {
      const d = c.toDataURL(type, q);
      if (d.startsWith(`data:${type}`) && Math.floor((d.length - d.indexOf(',') - 1) * 3 / 4) <= LOGO_MAX) return d;
    }
    throw new Error('That image is too detailed to fit in 150 KB. Try a simpler logo.');
  } catch (e) {
    if (e instanceof Error && /Use|too/.test(e.message)) throw e;
    throw new Error("That image couldn't be read. Try a PNG or JPG.");
  } finally { if (isFile) URL.revokeObjectURL(url); }
}
/** The form's values as they would be saved. */
function lookForm() {
  return { title: $('kb-look-title').value.trim(), subtitle: $('kb-look-sub').value.trim(), greeting: $('kb-look-greet').value.trim(),
    accent: $('kb-look-accent').value.trim(), header: $('kb-look-header').value.trim(), launcherLogo: $('kb-look-launcher').checked };
}
/** A store product's title for the preview's sample card (from the import), else a neutral one. */
let sampleProduct = '';
function lookSample(s) {
  const p = (s?.import?.recent || []).find((r) => r.kind === 'product' && r.title);
  if (p && !sampleProduct) { sampleProduct = String(p.title).slice(0, 60); lookPreview(); }
}
/** The preview and the contrast notes, from the form as it is now (nothing is saved). */
// the admin's contextual save bar for Chat appearance: shown while the form differs from what is saved (Built for
// Shopify 4.1.5). Its Save saves; Discard puts the saved look back. Without App Bridge the form's own Save button stays.
const saveBar = () => (window.shopify && window.shopify.saveBar ? window.shopify.saveBar : null);
let lookSaved = null;
const lookSnap = () => JSON.stringify({ ...lookForm(), logo: pendingLogo === undefined ? 'same' : pendingLogo === null ? 'none' : 'new' });
function lookDirty() {
  const bar = saveBar();
  if (!bar || lookSaved == null) return;
  try { if (lookSnap() !== lookSaved) bar.show('kb-look-bar'); else bar.hide('kb-look-bar'); } catch { /* App Bridge not ready */ }
}
if (saveBar()) {
  $('kb-look-save').hidden = true;
  $('kb-look-bar-save').addEventListener('click', () => lookSave());
  $('kb-look-bar-discard').addEventListener('click', () => { if (look) lookFill(look); });
}
function lookPreview() {
  if (!look) return;
  queueMicrotask(lookDirty);
  const f = lookForm(), d = look.defaults || {};
  const accentOk = !f.accent || !!normHex(f.accent), headerOk = !f.header || !!normHex(f.header);
  $('kb-look-accent').setAttribute('aria-invalid', String(!accentOk));
  $('kb-look-header').setAttribute('aria-invalid', String(!headerOk));
  const p = lookPalette({ accent: normHex(f.accent) || LOOK_DEFAULT_ACCENT, header: normHex(f.header) });
  const box = $('kb-look-preview');
  for (const [k] of lookCssVars(lookPalette({ header: '#000000' }))) box.style.removeProperty(k);
  for (const [k, v] of lookCssVars(p)) box.style.setProperty(k, v);
  const title = f.title || d.title || 'KnowBot';
  $('kb-lk-title').textContent = title;
  $('kb-lk-sub').textContent = f.subtitle || d.subtitle || '';
  $('kb-lk-greet').textContent = f.greeting || d.greeting || '';
  $('kb-lk-prod').textContent = sampleProduct || 'Your product';
  $('kb-lk-prod2').textContent = sampleProduct || 'Your product';
  $('kb-look-greet-n').textContent = String($('kb-look-greet').value.length);
  const logo = currentLogo();
  const av = $('kb-lk-av');
  av.classList.toggle('has-logo', !!logo);
  if (logo) av.replaceChildren(el('img', { src: logo, alt: '' })); else av.textContent = title.slice(0, 1);
  const launch = $('kb-lk-launch');
  const chat = '<svg viewBox="0 0 24 24"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.6 3.8c-.5.4-1.4.1-1.4-.6z" fill="currentColor"/></svg>';
  if (logo && f.launcherLogo) launch.replaceChildren(el('span', { class: 'lk-lg' }, el('img', { src: logo, alt: '' }))); else launch.innerHTML = chat;
  $('kb-look-launcher').disabled = !logo;
  // the logo tile in the form
  const tile = $('kb-look-tile');
  tile.replaceChildren(logo ? el('img', { src: logo, alt: 'Your logo' }) : el('span', { text: 'No logo' }));
  $('kb-look-rm').hidden = !logo;
  $('kb-look-pick').textContent = logo ? 'Replace logo' : 'Choose a logo';
  // contrast: the pairs that read poorly, and a note when links use a deeper shade of the accent
  const notes = [];
  if (!accentOk) notes.push(['is-weak', 'Accent: use a hex colour like #1a7f5a.']);
  if (!headerOk) notes.push(['is-weak', 'Header: use a hex colour like #0f172a, or leave it empty.']);
  for (const w of p.warnings) notes.push(['is-weak', `${w.field === 'header' ? 'Header' : 'Accent'}: ${w.message}`]);
  if (!p.warnings.length && accentOk && p.adjusted) notes.push(['is-info', 'Links and source numbers use a deeper shade of the accent so they stay easy to read.']);
  $('kb-look-warn').replaceChildren(...notes.map(([c, t]) => el('p', { class: c, text: t })));
  if (normHex(f.accent)) $('kb-look-accent-pick').value = normHex(f.accent);
  if (normHex(f.header)) $('kb-look-header-pick').value = normHex(f.header);
}
/** The saved look into the form (what the server keeps). */
function lookFill(v) {
  look = v;
  const d = v.defaults || {};
  $('kb-look-title').value = v.title || ''; $('kb-look-title').placeholder = d.title || 'KnowBot';
  $('kb-look-sub').value = v.subtitle || ''; $('kb-look-sub').placeholder = d.subtitle || '';
  $('kb-look-greet').value = v.greeting || ''; $('kb-look-greet').placeholder = d.greeting || '';
  $('kb-look-accent').value = v.accent || ''; $('kb-look-accent').placeholder = d.accent || LOOK_DEFAULT_ACCENT;
  $('kb-look-accent-pick').value = v.accent || d.accent || LOOK_DEFAULT_ACCENT;
  $('kb-look-header').value = v.header || '';
  $('kb-look-header-pick').value = v.header || '#ffffff';
  $('kb-look-launcher').checked = !!v.launcherLogo;
  $('kb-look-brand').hidden = !v.brand?.available;
  pendingLogo = undefined;
  lookSaved = lookSnap();
  lookPreview();
}
async function lookLoad() {
  try { lookFill(await call('look', { method: 'GET' })); }
  catch (e) { lookSay(e.code === 'rate_limited' ? e.message : "Couldn't load your chat's look. Reload the page to try again.", true); }
}
const LOOK_FIELD = { title: 'kb-look-title', subtitle: 'kb-look-sub', greeting: 'kb-look-greet', accent: 'kb-look-accent', header: 'kb-look-header', logo: 'kb-look-pick' };
async function lookSave() {
  const f = lookForm();
  for (const k of ['accent', 'header']) if (f[k] && !normHex(f[k])) { lookSay(`${k === 'accent' ? 'Accent' : 'Header'}: use a hex colour like #1a7f5a.`, true); $(LOOK_FIELD[k]).focus(); return; }
  const btn = $('kb-look-save');
  btn.disabled = true; lookSay('Saving…');
  try {
    let v = null;
    if (pendingLogo === null) v = await call('look/logo', { method: 'DELETE' });
    else if (typeof pendingLogo === 'string') v = await call('look/logo', { body: { logo: pendingLogo } });
    const accent = normHex(f.accent);
    v = await call('look', { method: 'PUT', body: { title: f.title || null, subtitle: f.subtitle || null, greeting: f.greeting || null,
      accent: accent && accent !== (look?.defaults?.accent || LOOK_DEFAULT_ACCENT) ? accent : null, header: normHex(f.header) || null, launcherLogo: !!(f.launcherLogo && (v || look)?.logo) } });
    lookFill(v);
    lookSay('Saved. Your store\'s chat shows it the next time a page opens.');
    announce('Chat appearance saved.');
  } catch (e) {
    const field = e.data?.field;
    lookSay(e.code === 'rate_limited' ? e.message : field ? e.message.replace(/^(\w)/, (c) => c.toUpperCase()) : "Couldn't save. Try again in a minute.", true);
    if (field && LOOK_FIELD[field]) $(LOOK_FIELD[field]).focus();
  } finally { btn.disabled = false; }
}
async function lookPick(file) {
  if (!file) return;
  lookSay('Preparing your logo…');
  try { pendingLogo = await fitLogo(file); lookPreview(); lookSay('Logo ready. Press Save to use it.'); }
  catch (e) { lookSay(e.message, true); }
}
$('kb-look-form').addEventListener('submit', (ev) => { ev.preventDefault(); lookSave(); });
$('kb-look-form').addEventListener('input', (ev) => { if (ev.target.type !== 'file') lookPreview(); });
$('kb-look-accent-pick').addEventListener('input', (ev) => { $('kb-look-accent').value = ev.target.value; lookPreview(); });
$('kb-look-header-pick').addEventListener('input', (ev) => { $('kb-look-header').value = ev.target.value; lookPreview(); });
$('kb-look-header-clear').addEventListener('click', () => { $('kb-look-header').value = ''; lookPreview(); $('kb-look-header').focus(); });
$('kb-look-pick').addEventListener('click', () => $('kb-look-file').click());
$('kb-look-file').addEventListener('change', (ev) => { const f = ev.target.files?.[0]; ev.target.value = ''; lookPick(f); });
$('kb-look-rm').addEventListener('click', () => { pendingLogo = null; $('kb-look-launcher').checked = false; lookPreview(); lookSay('Logo removed. Press Save to keep this.'); $('kb-look-pick').focus(); });
{
  const drop = $('kb-look-drop');
  for (const t of ['dragenter', 'dragover']) drop.addEventListener(t, (ev) => { ev.preventDefault(); drop.classList.add('is-over'); });
  for (const t of ['dragleave', 'dragend']) drop.addEventListener(t, () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (ev) => { ev.preventDefault(); drop.classList.remove('is-over'); lookPick(ev.dataTransfer?.files?.[0]); });
}
$('kb-look-reset').addEventListener('click', async (ev) => {
  const b = ev.currentTarget; b.disabled = true; lookSay('Resetting…');
  try { lookFill(await call('look', { method: 'PUT', body: { reset: true } })); lookSay('Back to the defaults. Your store\'s chat shows them the next time a page opens.'); announce('Chat appearance reset.'); }
  catch (e) { lookSay(e.code === 'rate_limited' ? e.message : "Couldn't reset. Try again in a minute.", true); }
  finally { b.disabled = false; }
});
$('kb-look-brand').addEventListener('click', async (ev) => {
  const b = ev.currentTarget; b.disabled = true; lookSay('Reading your store\'s brand…');
  try {
    const r = await call('look/brand', { body: {} });
    if (!r.available) { lookSay("Your store's brand settings can't be read yet. Choose your colours and logo here instead."); return; }
    if (!r.found) { lookSay("Your store's brand settings have no colours or logo yet. Add them in Shopify under Settings > Brand, or choose them here."); return; }
    if (r.accent) $('kb-look-accent').value = r.accent;
    if (r.header) $('kb-look-header').value = r.header;
    let logoNote = '';
    if (r.logo) { try { pendingLogo = await fitLogo(r.logo); } catch { logoNote = ' Your logo could not be used; choose one below.'; } }
    else if (r.logoSkipped) logoNote = ' Your logo could not be used; choose one below.';
    lookPreview();
    lookSay(`Filled from your store's brand.${logoNote} Press Save to use it.`);
  } catch (e) { lookSay(e.code === 'rate_limited' ? e.message : "Couldn't read your store's brand. Try again in a minute.", true); }
  finally { b.disabled = false; }
});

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
