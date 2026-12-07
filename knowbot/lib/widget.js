// KnowBot UI: floating widget, inline panel, full-page chat. Plain ESM, imports the core library.
import { KnowBot, safeHttpUrl, isSoldOut } from './knowbot.js';
import { trackLinks } from './track.js';
import { lookCssVars, resolveLook } from './look.js';
import { E, frag, toHtml, toDom, setTree, svg, escapeHtml as esc } from './markup.js';

const CSS_URL = new URL('./knowbot.css', import.meta.url).href;
let uid = 0;

/* ---------- tiny safe markdown ---------- */
// Built as nodes (./markup.js), never as an HTML string the page parses: a model's answer, a source title or a product
// name can't become markup, whatever it contains. renderMarkdown() serializes the same tree, for tests.

export const escapeHtml = esc;

const PH = 0xE000;   // nodes stand in a rule's text as one private-use character each
/**
 * Runs one formatting rule over a run of text and nodes. A node is one opaque character to the rule, so a rule matches
 * across nodes made by an earlier rule (**bold around a [link](…)**), as the old string rules matched across their tags.
 */
function pass(parts, re, make) {
  const nodes = [];
  const s = parts.map((x) => (typeof x === 'string' ? x : String.fromCharCode(PH + nodes.push(x) - 1))).join('');
  const back = (str) => {
    const out = []; let buf = '';
    for (const ch of str) {
      const c = ch.charCodeAt(0);
      if (c >= PH && c < PH + nodes.length) { if (buf) { out.push(buf); buf = ''; } out.push(nodes[c - PH]); } else buf += ch;
    }
    if (buf) out.push(buf);
    return out;
  };
  const out = []; let last = 0;
  for (const m of s.matchAll(re)) { out.push(...back(s.slice(last, m.index)), ...make(m, back)); last = m.index + m[0].length; }
  out.push(...back(s.slice(last)));
  return out;
}

function inline(text, cite) {
  let p = [String(text).replace(/[-]/g, '�')];
  p = pass(p, /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()[\]]+)\)/g, (m, back) => [E('a', { href: m[2], target: '_blank', rel: 'noopener noreferrer nofollow' }, back(m[1]), E('span', { class: 'kb-sr' }, ' (opens in a new tab)'))]);
  p = pass(p, /\[([^\]\n]{1,200})\]\(mailto:([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\)/g, (m, back) => [E('a', { href: `mailto:${m[2]}` }, back(m[1]))]);
  p = pass(p, /`([^`\n]+)`/g, (m, back) => [E('code', null, back(m[1]))]);
  p = pass(p, /\*\*([^*\n]+)\*\*/g, (m, back) => [E('strong', null, back(m[1]))]);
  p = pass(p, /(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, (m, back) => [...back(m[1]), E('em', null, back(m[2]))]);
  p = pass(p, /\s?\[(\d{1,2})\](?!\()([.,;:!?)]*)/g, (m) => [E('span', { class: 'kb-cw' }, cite(+m[1]), m[2])]);
  return p;
}

const pendingCite = (n) => E('sup', { class: 'kb-cite kb-cite--pending' }, String(n));
/** Escape-safe Markdown as nodes: **bold**, *em*, `code`, [text](http(s) or mailto only), - / 1. lists, # headings, line breaks, [n] chips. */
export function mdTree(text, cite = pendingCite) {
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) out.push(E('p', null, para.flatMap((x, i) => (i ? [E('br'), ...x] : x)))); para = []; };
  const flushList = () => { if (list) out.push(E(list.tag, null, list.items.map((i) => E('li', null, i)))); list = null; };
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(?:([-*•])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    if (m) {
      flushPara();
      const tag = m[1] ? 'ul' : 'ol';
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push(inline(m[3], cite));
    } else if (!line.trim()) { flushPara(); flushList(); }
    else {
      flushList();
      const h = /^\s*#{1,6}\s+(.*)$/.exec(line);
      if (h) { flushPara(); out.push(E('p', { class: 'kb-h' }, inline(h[1], cite))); } else para.push(inline(line.trim(), cite));
    }
  }
  flushPara(); flushList();
  return out;
}
/** The same Markdown as an HTML string (escaped), for tests and anything that needs a string. */
export function renderMarkdown(text, cite = pendingCite) { return toHtml(mdTree(text, cite)); }

/* ---------- helpers ---------- */

function h(tag, attrs = {}, kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
  }
  if (kids != null) el.appendChild(toDom(kids));
  return el;
}

export function ensureCss(href = CSS_URL) {
  if (typeof document === 'undefined' || href === false) return;
  if (document.querySelector('link[data-knowbot-css]')) return;
  document.head.appendChild(h('link', { rel: 'stylesheet', href, 'data-knowbot-css': '' }));
}

const ICON = {
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.6 3.8c-.5.4-1.4.1-1.4-.6z" fill="currentColor"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg>',
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9zm2 9h8.3a2 2 0 0 0 2-1.6l1.2-6A2 2 0 0 0 18.5 10H14l.7-3.6A1.8 1.8 0 0 0 11.4 5L9 10.5z" fill="currentColor"/></svg>',
};
ICON.down = ICON.up.replace('<svg ', '<svg style="transform:scaleY(-1)" ');
// the same icons as trees (./markup.js svg(): the code's own constants, parsed once)
const ICO = Object.fromEntries(Object.entries(ICON).map(([k, v]) => [k, svg(v)]));

const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);

/* ---------- product cards ---------- */

/** A price in the visitor's locale: "$1,899", "€24.50"; plain digits when the currency is unknown. */
export function formatPrice(v, cur) {
  const n = Number(v);
  if (v == null || v === '' || !Number.isFinite(n)) return '';
  const d = Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2;
  try { if (cur) return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, minimumFractionDigits: d, maximumFractionDigits: d }).format(n); } catch { /* unknown code */ }
  return n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: 2 });
}
/** Cards in one row (a category answer lists up to 8; the row scrolls sideways). */
export const PRODUCT_ROW_MAX = 8;
const BAG = svg('<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8h12l-1 12H7L6 8z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/></svg>');
/**
 * The products an answer links or lists (answer.products, at most 8) as a row of small cards, shown above the answer's
 * text: photo, two-line title, price with the compare-at price struck through, "Out of stock" only when it is. Each card
 * is one link to its product page, named by its title. Every value is escaped; only http(s) URLs are used.
 */
export function productCardsTree(products) {
  const cards = (Array.isArray(products) ? products : []).slice(0, 12).map((p) => {
    const url = safeHttpUrl(p?.url), title = String(p?.title ?? '').trim();
    if (!url || !title) return null;
    const price = formatPrice(p.price, p.currency), was = p.compareAt != null && Number(p.compareAt) > Number(p.price) ? formatPrice(p.compareAt, p.currency) : '';
    const out = isSoldOut(p.availability), img = safeHttpUrl(p.image);
    const name = [title, price && (was ? `${price}, was ${was}` : price), out && 'out of stock'].filter(Boolean).join(', ');
    const media = img ? E('img', { src: img, alt: title, width: '144', height: '108', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' }) : BAG;
    return E('li', null, E('a', { class: `kb-prod${out ? ' kb-prod-out' : ''}`, href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${name} (opens in a new tab)` },
      E('span', { class: 'kb-prod-media' }, media),
      E('span', { class: 'kb-prod-body' }, E('span', { class: 'kb-prod-t' }, title),
        price ? E('span', { class: 'kb-prod-p' }, E('b', null, price), was ? E('s', null, was) : null) : null,
        out ? E('span', { class: 'kb-prod-chip' }, 'Out of stock') : null)));
  }).filter(Boolean).slice(0, PRODUCT_ROW_MAX);
  return cards.length ? E('ul', { class: 'kb-products', 'aria-label': cards.length === 1 ? 'Product' : 'Products' }, cards) : null;
}
/** The same cards as an HTML string (escaped), for tests. */
export const productCardsHtml = (products) => toHtml(productCardsTree(products));
/** A card photo that fails to load: the quiet bag placeholder, never a broken image. */
export function cardPhotoFallback(root) {
  root.querySelectorAll('.kb-prod-media img').forEach((img) => img.addEventListener('error', () => { img.replaceWith(toDom(BAG)); }, { once: true }));
}

/* ---------- the owner's look (title, subtitle, greeting, colours, logo) ---------- */

// resolveLook lives in ./look.js (pure) so lib/embed.js can style the chat's launcher without loading this module.
export { resolveLook };
/** Puts a look's colours on the chat's root as CSS custom properties (lib/knowbot.css .kb-look); never any other style. */
export function applyLook(el, look) {
  const vars = lookCssVars(look?.palette);
  if (!el || !vars.length) return [];
  for (const [k, v] of vars) el.style.setProperty(k, v);
  el.classList.add('kb-look');
  if (look.palette.header) el.classList.add('kb-look-head');
  return vars;
}
/** The header's avatar: the owner's logo (from our own server) or the title's first letter. */
export function avatarTree(title, logo) {
  return logo ? E('div', { class: 'kb-avatar kb-avatar--logo', 'aria-hidden': 'true' }, E('img', { src: logo, alt: '', width: '34', height: '34', decoding: 'async', referrerpolicy: 'no-referrer' }))
    : E('div', { class: 'kb-avatar', 'aria-hidden': 'true' }, String(title || 'K').slice(0, 1));
}
export const avatarHtml = (title, logo) => toHtml(avatarTree(title, logo));

/* ---------- chat view (shared by all surfaces) ---------- */

/**
 * What a shopper reads in the chat, in one place (the storefront, any website). Plain words about the business, never
 * how it works inside: no store or engine names, no timings, no file names. `dev: true` (the demo pages, data-dev="on"
 * on the embed line) adds the developer details back: the engine footer, each answer's time and source files.
 */
export const SHOPPER_TEXT = Object.freeze({
  subtitle: (org) => `Answers from ${org}`,
  greeting: (org) => `Hi! Ask me anything about ${org}. Every answer shows where it came from.`,
  searching: 'Looking that up',
  writing: 'Writing an answer',
  private: 'Chat opens when the store opens.',
});

class ChatView {
  constructor(container, kind, o) {
    this.o = o;
    this.id = `kb${++uid}`;
    this.dev = o.dev === true;
    const persona = { name: 'KnowBot', org: 'this organization', ...o.persona };
    this.bot = o.bot || new KnowBot({ ...o, persona, surface: { ...(o.surface || {}), kind } });
    this.busy = false;
    if (o.look) applyLook(container, o.look);
    const title = o.title || persona.name;
    const sub = o.subtitle || SHOPPER_TEXT.subtitle(persona.org);
    // the footer: the engine for developers; for everyone else only "Runs in your browser" (the in-browser model, a
    // privacy fact a visitor can use), else none
    const foot = this.dev ? ['Grounded answers from the knowDrive · ', E('span', { class: 'kb-engine' })]
      : this.bot.engine.type === 'webllm' ? 'Runs in your browser' : '';
    this.el = h('section', { class: `kb-panel kb-panel--${kind}`, role: kind === 'widget' ? 'dialog' : 'region', 'aria-label': `${title} chat`, id: `${this.id}-panel` });
    setTree(this.el, frag(
      E('header', { class: 'kb-head' }, avatarTree(title, o.look?.logo),
        E('div', { class: 'kb-head-text' }, E('div', { class: 'kb-title' }, title), E('div', { class: 'kb-sub' }, sub))),
      E('div', { class: 'kb-progress', hidden: true }, E('div', { class: 'kb-bar', role: 'progressbar', 'aria-label': 'Model download', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, E('span')), E('div', { class: 'kb-progress-text' })),
      E('div', { class: 'kb-log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions', tabindex: '0', 'aria-label': 'Conversation' }),
      E('div', { class: 'kb-starters', role: 'group', 'aria-label': 'Suggested questions' }),
      E('form', { class: 'kb-form', autocomplete: 'off' },
        E('label', { class: 'kb-sr', for: `${this.id}-in` }, `Ask ${title} a question`),
        E('textarea', { id: `${this.id}-in`, class: 'kb-input', rows: '1', maxlength: '2000', placeholder: o.placeholder || 'Ask a question…' }),
        o.voice?.bot ? E('button', { class: 'kb-mic', type: 'button', 'aria-label': 'Talk instead (voice mode)', title: 'Voice mode' }, ICO.mic) : null,
        E('button', { class: 'kb-send', type: 'submit', 'aria-label': 'Send' }, ICO.send)),
      foot ? E('div', { class: 'kb-foot' }, foot) : null));
    container.appendChild(this.el);
    const $ = (s) => this.el.querySelector(s);
    Object.assign(this, { log: $('.kb-log'), input: $('.kb-input'), form: $('.kb-form'), sendBtn: $('.kb-send'),
      starters: $('.kb-starters'), prog: $('.kb-progress'), head: $('.kb-head') });
    // a logo that fails to load leaves the title's first letter
    $('.kb-avatar--logo img')?.addEventListener('error', (e) => { const a = e.target.parentElement; a.className = 'kb-avatar'; a.textContent = title.slice(0, 1); }, { once: true });
    if (this.dev) $('.kb-engine').textContent = this.bot.engine.type === 'webllm' ? 'runs in your browser' : `engine: ${this.bot.engine.type}`;
    this.form.addEventListener('submit', (e) => { e.preventDefault(); this.submit(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.submit(); }
    });
    this.input.addEventListener('input', () => this.autosize());
    this.log.addEventListener('click', (e) => this.onCite(e));
    this.micBtn = $('.kb-mic');
    this.micBtn?.addEventListener('click', () => this.openVoice());
    if (o.greeting !== false) this.addBot(o.greeting || SHOPPER_TEXT.greeting(persona.org), 'kb-greet');
    for (const q of o.starters || []) {
      this.starters.appendChild(h('button', { type: 'button', class: 'kb-starter', onclick: () => this.ask(q) })).textContent = q;
    }
    this.starters.hidden = !(o.starters || []).length;
    if (o.preload && this.bot.engine.type === 'webllm') this.loadModel().catch(() => {});
  }

  /** Voice mode (./voice-mode.js) in place of the conversation: an orb, captions, sources; End or Esc comes back. */
  async openVoice() {
    if (this.voiceBox) return;
    const v = this.o.voice || {};
    const box = h('div', { class: 'kb-voice' });
    const hide = [this.log, this.starters, this.form, this.prog];
    const wasHidden = hide.map((x) => x.hidden);
    hide.forEach((x) => { x.hidden = true; });
    this.head.after(box);
    this.voiceBox = box;
    const done = () => {
      if (this.voiceBox !== box) return;
      this.voiceBox = null; this.voice = null;
      box.remove();
      hide.forEach((x, i) => { x.hidden = wasHidden[i]; });
      this.micBtn?.focus();
    };
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!this.voice) done(); } });
    box.textContent = 'Starting voice mode…';
    const api = String(v.apiBase || location.origin).replace(/\/+$/, '');
    const bot = encodeURIComponent(v.bot);
    try {
      const [{ openVoiceMode }, orb] = await Promise.all([
        import('./voice-mode.js'),
        v.orb ? v.orb : fetch(`${api}/v1/channels/${bot}`, { credentials: 'omit' }).then((r) => (r.ok ? r.json() : null)).then((j) => j?.channels?.webVoice?.orb).catch(() => null),
      ]);
      if (this.voiceBox !== box) return;
      box.textContent = '';
      this.voice = openVoiceMode(box, {
        endpoint: v.endpoint || `${api.replace(/^http/, 'ws')}/v1/bots/${bot}/voice/live`, key: v.key || undefined,
        name: this.o.title || this.bot.persona.name, orb, size: 'min(200px, 40vh, 60vw)', theme: v.theme || 'auto', onClose: done,
      });
      this.voice.focus();
    } catch {
      if (this.voiceBox === box) { box.textContent = "Voice mode couldn't start. Press Esc to go back to the chat."; box.tabIndex = -1; box.focus(); }
    }
  }

  autosize() { this.input.style.height = 'auto'; this.input.style.height = Math.min(this.input.scrollHeight, 140) + 'px'; }
  focus() { this.input.focus({ preventScroll: true }); }
  scroll() { this.log.scrollTop = this.log.scrollHeight; }

  submit() {
    const q = this.input.value.trim();
    if (!q || this.busy) return;
    this.input.value = '';
    this.autosize();
    this.ask(q);
  }

  addBot(text, cls = '') {
    const msg = h('article', { class: `kb-msg kb-bot ${cls}`, 'aria-label': `${this.bot.persona.name} says` });
    setTree(msg, E('div', { class: 'kb-bubble' }, E('div', { class: 'kb-md' }, mdTree(text))));
    this.log.appendChild(msg);
    this.scroll();
    return msg;
  }

  progress(p) {
    if (!p) { this.prog.hidden = true; return; }
    this.prog.hidden = false;
    const pct = Math.round((p.progress || 0) * 100);
    this.prog.querySelector('span').style.width = pct + '%';
    this.prog.querySelector('.kb-bar').setAttribute('aria-valuenow', pct);
    this.prog.querySelector('.kb-progress-text').textContent = p.text || `Loading model… ${pct}%`;
    if (p.progress >= 1) setTimeout(() => this.progress(null), 600);
  }

  async loadModel() {
    if (this.bot.engine.loaded) return;
    const gpu = typeof navigator !== 'undefined' && navigator.gpu;
    if (!gpu || !(await gpu.requestAdapter().catch(() => null))) {
      this.progress({ progress: 0, text: 'No WebGPU adapter in this browser, so the in-browser model cannot run. Try desktop Chrome or Edge.' });
      throw new Error('WebGPU is not available in this browser.');
    }
    this.progress({ progress: 0, text: 'Downloading the model (first visit only)…' });
    await this.bot.load((p) => this.progress(p));
  }

  async ask(question) {
    if (this.busy) return;
    this.busy = true;
    this.sendBtn.disabled = true;
    this.starters.hidden = true;
    const u = h('article', { class: 'kb-msg kb-user', 'aria-label': 'You said' });
    setTree(u, E('div', { class: 'kb-bubble' }, question));
    this.log.appendChild(u);
    const msg = this.addBot('', 'kb-pending');
    const md = msg.querySelector('.kb-md');
    setTree(md, [E('span', { class: 'kb-status' }, SHOPPER_TEXT.searching), E('span', { class: 'kb-dots', 'aria-hidden': 'true' }, E('i'), E('i'), E('i'))]);
    this.log.setAttribute('aria-busy', 'true');
    let raf = 0, latest = '';
    const paint = () => { raf = 0; setTree(md, [...mdTree(latest), E('span', { class: 'kb-caret', 'aria-hidden': 'true' })]); this.scroll(); };
    try {
      if (this.bot.engine.type === 'webllm' && !this.bot.engine.loaded) await this.loadModel();
      const answer = await this.bot.ask(question, {
        onStatus: (s) => { if (s.phase === 'generating' && !latest) md.querySelector('.kb-status') && (md.querySelector('.kb-status').textContent = SHOPPER_TEXT.writing); },
        onToken: (_, full) => { latest = full; if (!raf) raf = requestAnimationFrame(paint); },
        onProgress: (p) => this.progress(p),
      });
      cancelAnimationFrame(raf);
      this.renderAnswer(msg, answer);
      this.o.onAnswer?.(answer);
    } catch (err) {
      cancelAnimationFrame(raf);
      // a bot that is not open to visitors yet: a plain, neutral line (not an error)
      msg.className = `kb-msg kb-bot ${err?.code === 'bot_private' ? 'kb-private' : 'kb-error'}`;
      setTree(md, mdTree(err?.code === 'bot_private' ? SHOPPER_TEXT.private : `Sorry, something went wrong: ${err?.message || err}`));
      this.o.onError?.(err);
    } finally {
      this.busy = false;
      this.sendBtn.disabled = false;
      this.log.setAttribute('aria-busy', 'false');
      this.scroll();
      // an answer taller than the log shows from its start: its product cards (when it has them), then its text
      const over = msg.getBoundingClientRect().top - this.log.getBoundingClientRect().top - 8;
      if (over < 0) this.log.scrollTop += over;
    }
  }

  renderAnswer(msg, a) {
    const mid = `${this.id}-${a.turnId.replace(/[^\w-]/g, '_')}`;
    msg.className = `kb-msg kb-bot${a.refused ? ' kb-refused' : !a.grounded ? ' kb-ungrounded' : ''}`;
    msg.dataset.turn = a.turnId;
    const byN = new Map(a.citations.map((c) => [c.n, c]));
    const cite = (n) => {
      const c = byN.get(n);
      return c ? E('sup', null, E('a', { class: 'kb-cite', href: `#${mid}-s${n}`, 'data-n': String(n), 'aria-label': `Source ${n}: ${c.title}` }, String(n))) : null;
    };
    // a refusal says so in its own words ("Looks like we don't have that in our files."): the badge naming where the
    // bot looked, and how its sources were matched, are for developers only
    const badgeText = a.refused ? (this.dev ? 'Not in the knowDrive' : '') : !a.grounded ? 'No supporting source'
      : a.fallback && this.dev ? 'Sources matched automatically' : '';
    // product answers show the products first (photo, title, price: each card opens its product page), then the
    // answer's text, then its sources
    const parts = [!a.refused && a.products?.length ? productCardsTree(a.products) : null,
      E('div', { class: 'kb-bubble' }, badgeText ? E('div', { class: 'kb-badge' }, badgeText) : null, E('div', { class: 'kb-md' }, mdTree(a.text, cite)))];
    if (a.citations.length) {
      parts.push(E('div', { class: 'kb-sources' }, E('div', { class: 'kb-sources-h', id: `${mid}-sh` }, 'Sources'),
        E('ol', { 'aria-labelledby': `${mid}-sh` }, a.citations.map((c) => {
          const url = safeUrl(c.url), t = String(c.title ?? '');
          // where in the document: "p. 17 · Oil filter" (only what the citation really carries, never guessed)
          const page = Number.isInteger(Number(c.page)) && Number(c.page) > 0 ? Number(c.page) : null;
          const loc = [page && `p. ${page}`, typeof c.section === 'string' && c.section.trim()].filter(Boolean).join(' · ');
          const pdf = url && /\.pdf(?:[?#]|$)/i.test(url);
          const head = [url ? E('a', { class: 'kb-src-title', href: url, target: '_blank', rel: 'noopener noreferrer' }, t, E('span', { class: 'kb-sr' }, ' (opens in a new tab)')) : E('span', { class: 'kb-src-title' }, t),
            loc ? [' ', E('span', { class: 'kb-src-loc', style: 'color:var(--kb-mute);font-size:12px' }, loc)] : null];
          // a PDF is offered as a download; the link's name starts with its visible text (WCAG 2.5.3)
          const dl = pdf ? [' ', E('a', { class: 'kb-src-dl', href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Download ${t} (PDF, opens in a new tab)`, style: 'font-size:12px;font-weight:600;color:var(--kb-accent-text)' }, 'Download')] : null;
          return E('li', { id: `${mid}-s${c.n}`, tabindex: '-1' }, E('span', { class: 'kb-src-n' }, String(c.n)),
            E('div', { class: 'kb-src-body' }, E('span', null, head, dl), this.dev ? E('code', { class: 'kb-src-file' }, String(c.filename ?? '')) : null,
              c.snippet ? E('p', { class: 'kb-src-snip' }, String(c.snippet)) : null));
        }))));
    }
    // how long the answer took is a developer detail (dev: true); a visitor sees how many sources it has
    const nSrc = `${a.citations.length} source${a.citations.length === 1 ? '' : 's'}`;
    const meta = this.dev ? `${(Number(a.latencyMs?.total || 0) / 1000).toFixed(1)}s · ${nSrc}` : a.citations.length ? nSrc : '';
    parts.push(E('div', { class: 'kb-actions' },
      E('button', { type: 'button', class: 'kb-fb', 'data-r': 'up', 'aria-pressed': 'false', 'aria-label': 'Helpful' }, ICO.up),
      E('button', { type: 'button', class: 'kb-fb', 'data-r': 'down', 'aria-pressed': 'false', 'aria-label': 'Not helpful' }, ICO.down),
      meta ? E('span', { class: 'kb-meta' }, meta) : null));
    setTree(msg, parts);
    // links out of the chat (product cards, source links, links in the answer) carry the owner's campaign tags and report
    // their click (lib/track.js); the answer carries `track` only when the owner's "Track links" switch is on
    if (a.track && this.bot.botId) {
      trackLinks(msg, a.track, { endpoint: `${this.bot.apiRoot()}/api/v1/bots/${encodeURIComponent(this.bot.botId)}/click`,
        kinds: [['a.kb-prod', 'product'], ['.kb-sources a.kb-src-title, .kb-sources a.kb-src-dl', 'source'], ['.kb-md a[href]', 'link']] });
    }
    // a photo that fails to load leaves the card's quiet placeholder, never a broken image
    cardPhotoFallback(msg);
    msg.querySelectorAll('.kb-fb').forEach((b) => b.addEventListener('click', () => {
      msg.querySelectorAll('.kb-fb').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      this.bot.feedback(a, b.dataset.r);
    }));
  }

  onCite(e) {
    const a = e.target.closest?.('.kb-cite[href]');
    if (!a) return;
    e.preventDefault();
    const li = this.el.querySelector(a.getAttribute('href'));
    if (!li) return;
    li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    li.classList.remove('kb-flash');
    void li.offsetWidth;
    li.classList.add('kb-flash');
    li.focus({ preventScroll: true });
  }
}

/* ---------- public mounts ---------- */

function root(kind, extra = '') {
  return h('div', { class: `kb-root kb-mode-${kind} ${extra}`.trim() });
}

function resolveEl(el) {
  const t = typeof el === 'string' ? document.querySelector(el) : el;
  if (!t) throw new Error(`KnowBot: mount target not found: ${el}`);
  return t;
}

function controller(view, r, extra = {}) {
  return { bot: view.bot, el: r, view, ask: (q) => view.ask(q), destroy: () => { r.remove(); view.bot.telemetry.close(); }, ...extra };
}

/** Floating launcher bubble + panel. Surface kind 'widget'. */
export function mountWidget(o = {}) {
  ensureCss(o.css);
  const r = root('widget', o.position === 'left' ? 'kb-left' : '');
  const view = new ChatView(r, 'widget', o);
  // the owner's logo inside the launcher when they asked for it (it falls back to the chat icon if it fails to load)
  const logoIn = o.look?.launcherLogo && o.look.logo ? E('span', { class: 'kb-launcher-logo' }, E('img', { src: o.look.logo, alt: '', width: '36', height: '36', decoding: 'async', referrerpolicy: 'no-referrer' })) : null;
  const launch = h('button', { type: 'button', class: `kb-launcher${logoIn ? ' kb-launcher--logo' : ''}`, 'aria-expanded': 'false', 'aria-controls': view.el.id,
    'aria-label': `Open ${o.title || view.bot.persona.name} chat` }, [logoIn || ICO.chat, ICO.close]);
  launch.querySelector('.kb-launcher-logo img')?.addEventListener('error', (e) => { e.target.parentElement.replaceWith(toDom(ICO.chat)); launch.classList.remove('kb-launcher--logo'); }, { once: true });
  const close = h('button', { type: 'button', class: 'kb-close', 'aria-label': 'Close chat' }, ICO.close);
  view.head.appendChild(close);
  view.el.hidden = true;
  r.insertBefore(launch, view.el);
  const setOpen = (open, focusBack = true) => {
    view.el.hidden = !open;
    r.classList.toggle('kb-open', open);
    launch.setAttribute('aria-expanded', String(open));
    launch.setAttribute('aria-label', `${open ? 'Close' : 'Open'} ${o.title || view.bot.persona.name} chat`);
    if (open) { view.bot.start(); view.focus(); view.scroll(); } else if (focusBack) launch.focus();
  };
  launch.addEventListener('click', () => setOpen(view.el.hidden));
  close.addEventListener('click', () => setOpen(false));
  r.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !view.el.hidden) { e.stopPropagation(); setOpen(false); } });
  resolveEl(o.container || document.body).appendChild(r);
  if (o.open) setOpen(true, false);
  return controller(view, r, { open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(view.el.hidden) });
}

/** Embedded panel inside a host element. Surface kind 'inline'. */
export function mountInline(el, o = {}) {
  ensureCss(o.css);
  const r = root('inline');
  const view = new ChatView(r, 'inline', o);
  resolveEl(el).appendChild(r);
  view.bot.start();
  return controller(view, r);
}

/** Full-page chat filling the host element (or body). Surface kind 'fullpage'. */
export function mountFullpage(el, o = {}) {
  ensureCss(o.css);
  const r = root('fullpage');
  const view = new ChatView(r, 'fullpage', o);
  resolveEl(el || document.body).appendChild(r);
  view.bot.start();
  if (o.autofocus !== false) view.focus();
  return controller(view, r);
}

export function mount(mode = 'widget', el, o = {}) {
  return mode === 'inline' ? mountInline(el, o) : mode === 'fullpage' ? mountFullpage(el, o) : mountWidget({ container: el || undefined, ...o });
}

export { KnowBot };
