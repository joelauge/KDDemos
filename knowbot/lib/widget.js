// KnowBot UI: floating widget, inline panel, full-page chat. Plain ESM, imports the core library.
import { KnowBot, safeHttpUrl, isSoldOut } from './knowbot.js';
import { trackLinks } from './track.js';
import { lookPalette, lookCssVars, lookText, normHex, LOOK_LIMITS } from './look.js';

const CSS_URL = new URL('./knowbot.css', import.meta.url).href;
let uid = 0;

/* ---------- tiny safe markdown ---------- */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

function inline(s, cite) {
  return escapeHtml(s)
    .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()[\]]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$1<span class="kb-sr"> (opens in a new tab)</span></a>')
    .replace(/\[([^\]\n]{1,200})\]\(mailto:([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\)/g, '<a href="mailto:$2">$1</a>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\s?\[(\d{1,2})\](?!\()([.,;:!?)]*)/g, (_, n, p) => `<span class="kb-cw">${cite(+n)}${p}</span>`);
}

/** Escape first, then: **bold**, *em*, `code`, [text](http(s) only), - / 1. lists, # headings, line breaks, [n] chips. */
export function renderMarkdown(text, cite = (n) => `<sup class="kb-cite kb-cite--pending">${n}</sup>`) {
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; };
  const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.tag}>`); list = null; };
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
      if (h) { flushPara(); out.push(`<p class="kb-h">${inline(h[1], cite)}</p>`); } else para.push(inline(line.trim(), cite));
    }
  }
  flushPara(); flushList();
  return out.join('');
}

/* ---------- helpers ---------- */

function h(tag, attrs = {}, html) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
  }
  if (html != null) el.innerHTML = html;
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
const BAG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8h12l-1 12H7L6 8z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/></svg>';
/**
 * The products an answer links or lists (answer.products, at most 8) as a row of small cards, shown above the answer's
 * text: photo, two-line title, price with the compare-at price struck through, "Out of stock" only when it is. Each card
 * is one link to its product page, named by its title. Every value is escaped; only http(s) URLs are used.
 */
export function productCardsHtml(products) {
  const cards = (Array.isArray(products) ? products : []).slice(0, 12).map((p) => {
    const url = safeHttpUrl(p?.url), title = String(p?.title ?? '').trim();
    if (!url || !title) return '';
    const price = formatPrice(p.price, p.currency), was = p.compareAt != null && Number(p.compareAt) > Number(p.price) ? formatPrice(p.compareAt, p.currency) : '';
    const out = isSoldOut(p.availability), img = safeHttpUrl(p.image), t = escapeHtml(title);
    const name = escapeHtml([title, price && (was ? `${price}, was ${was}` : price), out && 'out of stock'].filter(Boolean).join(', '));
    const media = img ? `<img src="${escapeHtml(img)}" alt="${t}" width="144" height="108" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : BAG;
    return `<li><a class="kb-prod${out ? ' kb-prod-out' : ''}" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="${name} (opens in a new tab)"><span class="kb-prod-media">${media}</span><span class="kb-prod-body"><span class="kb-prod-t">${t}</span>${price ? `<span class="kb-prod-p"><b>${escapeHtml(price)}</b>${was ? `<s>${escapeHtml(was)}</s>` : ''}</span>` : ''}${out ? '<span class="kb-prod-chip">Out of stock</span>' : ''}</span></a></li>`;
  }).filter(Boolean).slice(0, PRODUCT_ROW_MAX);
  return cards.length ? `<ul class="kb-products" aria-label="${cards.length === 1 ? 'Product' : 'Products'}">${cards.join('')}</ul>` : '';
}

/* ---------- the owner's look (title, subtitle, greeting, colours, logo) ---------- */

/** Only our own server's logo path for the bot (server/look.mjs), never a URL from anywhere else. */
const LOOK_LOGO_PATH = /^\/api\/site\/[A-Za-z0-9_-]{1,64}\/look-logo\?v=[0-9a-f]{12}$/;
/**
 * The look the chat shows: the bot's saved look (GET /v1/channels/:bot → look, server/look.mjs) with the page's own
 * data-* attributes on top (data-title, data-subtitle, data-greeting, data-accent, data-header). Text is one line within
 * the limits; colours are hex or dropped, and the whole palette is computed here again from the two hex colours (the
 * served text colours are never trusted as they are); the logo only from our API's own logo path.
 * → { title, subtitle, greeting, palette | null, logo | null, launcherLogo } (every field may be null).
 */
export function resolveLook(saved, attrs = {}, apiRoot = '') {
  const s = saved && typeof saved === 'object' ? saved : {};
  const txt = (k) => lookText(attrs[k] || s[k] || '', LOOK_LIMITS[k]) || null;
  const accent = normHex(attrs.accent) || normHex(s.colors?.accent);
  const header = normHex(attrs.header) || normHex(s.colors?.header);
  let logo = null;
  const path = typeof s.logo?.path === 'string' ? s.logo.path : '';
  if (LOOK_LOGO_PATH.test(path)) {
    try { const u = new URL(path, String(apiRoot || '').replace(/\/+$/, '') + '/'); if (/^https?:$/.test(u.protocol)) logo = u.href; } catch { logo = null; }
  }
  return { title: txt('title'), subtitle: txt('subtitle'), greeting: txt('greeting'), palette: accent || header ? lookPalette({ accent, header }) : null,
    logo, launcherLogo: !!(logo && s.launcherLogo === true) };
}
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
export function avatarHtml(title, logo) {
  return logo ? `<div class="kb-avatar kb-avatar--logo" aria-hidden="true"><img src="${escapeHtml(logo)}" alt="" width="34" height="34" decoding="async" referrerpolicy="no-referrer"></div>`
    : `<div class="kb-avatar" aria-hidden="true">${escapeHtml(String(title || 'K').slice(0, 1))}</div>`;
}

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
    const foot = this.dev ? 'Grounded answers from the knowDrive · <span class="kb-engine"></span>'
      : this.bot.engine.type === 'webllm' ? 'Runs in your browser' : '';
    this.el = h('section', { class: `kb-panel kb-panel--${kind}`, role: kind === 'widget' ? 'dialog' : 'region', 'aria-label': `${title} chat`, id: `${this.id}-panel` });
    this.el.innerHTML = `
      <header class="kb-head">
        ${avatarHtml(title, o.look?.logo)}
        <div class="kb-head-text"><div class="kb-title">${escapeHtml(title)}</div><div class="kb-sub">${escapeHtml(sub)}</div></div>
      </header>
      <div class="kb-progress" hidden><div class="kb-bar" role="progressbar" aria-label="Model download" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div><div class="kb-progress-text"></div></div>
      <div class="kb-log" role="log" aria-live="polite" aria-relevant="additions" tabindex="0" aria-label="Conversation"></div>
      <div class="kb-starters" role="group" aria-label="Suggested questions"></div>
      <form class="kb-form" autocomplete="off">
        <label class="kb-sr" for="${this.id}-in">Ask ${escapeHtml(title)} a question</label>
        <textarea id="${this.id}-in" class="kb-input" rows="1" maxlength="2000" placeholder="${escapeHtml(o.placeholder || 'Ask a question…')}"></textarea>
        ${o.voice?.bot ? `<button class="kb-mic" type="button" aria-label="Talk instead (voice mode)" title="Voice mode">${ICON.mic}</button>` : ''}
        <button class="kb-send" type="submit" aria-label="Send">${ICON.send}</button>
      </form>
      ${foot ? `<div class="kb-foot">${foot}</div>` : ''}`;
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
    msg.innerHTML = `<div class="kb-bubble"><div class="kb-md">${renderMarkdown(text)}</div></div>`;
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
    u.innerHTML = `<div class="kb-bubble"></div>`;
    u.firstChild.textContent = question;
    this.log.appendChild(u);
    const msg = this.addBot('', 'kb-pending');
    const md = msg.querySelector('.kb-md');
    md.innerHTML = `<span class="kb-status">${SHOPPER_TEXT.searching}</span><span class="kb-dots" aria-hidden="true"><i></i><i></i><i></i></span>`;
    this.log.setAttribute('aria-busy', 'true');
    let raf = 0, latest = '';
    const paint = () => { raf = 0; md.innerHTML = renderMarkdown(latest) + '<span class="kb-caret" aria-hidden="true"></span>'; this.scroll(); };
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
      md.innerHTML = renderMarkdown(err?.code === 'bot_private' ? SHOPPER_TEXT.private : `Sorry, something went wrong: ${err?.message || err}`);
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
      return c ? `<sup><a class="kb-cite" href="#${mid}-s${n}" data-n="${n}" aria-label="Source ${n}: ${escapeHtml(c.title)}">${n}</a></sup>` : '';
    };
    // a refusal says so in its own words ("Looks like we don't have that in our files."): the badge naming where the
    // bot looked, and how its sources were matched, are for developers only
    const badge = a.refused ? (this.dev ? '<div class="kb-badge">Not in the knowDrive</div>' : '') : !a.grounded ? '<div class="kb-badge">No supporting source</div>'
      : a.fallback && this.dev ? '<div class="kb-badge">Sources matched automatically</div>' : '';
    // product answers show the products first (photo, title, price: each card opens its product page), then the
    // answer's text, then its sources
    let html = !a.refused && a.products?.length ? productCardsHtml(a.products) : '';
    html += `<div class="kb-bubble">${badge}<div class="kb-md">${renderMarkdown(a.text, cite)}</div></div>`;
    if (a.citations.length) {
      html += `<div class="kb-sources"><div class="kb-sources-h" id="${mid}-sh">Sources</div><ol aria-labelledby="${mid}-sh">${a.citations.map((c) => {
        const url = safeUrl(c.url), t = escapeHtml(c.title);
        // where in the document: "p. 17 · Oil filter" (only what the citation really carries, never guessed)
        const page = Number.isInteger(Number(c.page)) && Number(c.page) > 0 ? Number(c.page) : null;
        const loc = [page && `p. ${page}`, typeof c.section === 'string' && c.section.trim()].filter(Boolean).map(escapeHtml).join(' · ');
        const pdf = url && /\.pdf(?:[?#]|$)/i.test(url);
        const head = `${url ? `<a class="kb-src-title" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${t}<span class="kb-sr"> (opens in a new tab)</span></a>` : `<span class="kb-src-title">${t}</span>`}${loc ? ` <span class="kb-src-loc" style="color:var(--kb-mute);font-size:12px">${loc}</span>` : ''}`;
        // a PDF is offered as a download; the link's name starts with its visible text (WCAG 2.5.3)
        const dl = pdf ? ` <a class="kb-src-dl" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="Download ${t} (PDF, opens in a new tab)" style="font-size:12px;font-weight:600;color:var(--kb-accent-text)">Download</a>` : '';
        return `<li id="${mid}-s${c.n}" tabindex="-1"><span class="kb-src-n">${c.n}</span><div class="kb-src-body"><span>${head}${dl}</span>${this.dev ? `<code class="kb-src-file">${escapeHtml(c.filename)}</code>` : ''}${c.snippet ? `<p class="kb-src-snip">${escapeHtml(c.snippet)}</p>` : ''}</div></li>`;
      }).join('')}</ol></div>`;
    }
    // how long the answer took is a developer detail (dev: true); a visitor sees how many sources it has
    const nSrc = `${a.citations.length} source${a.citations.length === 1 ? '' : 's'}`;
    const meta = this.dev ? `${(Number(a.latencyMs?.total || 0) / 1000).toFixed(1)}s · ${nSrc}` : a.citations.length ? nSrc : '';
    html += `<div class="kb-actions"><button type="button" class="kb-fb" data-r="up" aria-pressed="false" aria-label="Helpful">${ICON.up}</button><button type="button" class="kb-fb" data-r="down" aria-pressed="false" aria-label="Not helpful">${ICON.down}</button>${meta ? `<span class="kb-meta">${meta}</span>` : ''}</div>`;
    msg.innerHTML = html;
    // links out of the chat (product cards, source links, links in the answer) carry the owner's campaign tags and report
    // their click (lib/track.js); the answer carries `track` only when the owner's "Track links" switch is on
    if (a.track && this.bot.botId) {
      trackLinks(msg, a.track, { endpoint: `${this.bot.apiRoot()}/api/v1/bots/${encodeURIComponent(this.bot.botId)}/click`,
        kinds: [['a.kb-prod', 'product'], ['.kb-sources a.kb-src-title, .kb-sources a.kb-src-dl', 'source'], ['.kb-md a[href]', 'link']] });
    }
    // a photo that fails to load leaves the card's quiet placeholder, never a broken image
    msg.querySelectorAll('.kb-prod-media img').forEach((img) => img.addEventListener('error', () => { img.outerHTML = BAG; }, { once: true }));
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
  const logoIn = o.look?.launcherLogo && o.look.logo ? `<span class="kb-launcher-logo"><img src="${escapeHtml(o.look.logo)}" alt="" width="36" height="36" decoding="async" referrerpolicy="no-referrer"></span>` : '';
  const launch = h('button', { type: 'button', class: `kb-launcher${logoIn ? ' kb-launcher--logo' : ''}`, 'aria-expanded': 'false', 'aria-controls': view.el.id,
    'aria-label': `Open ${o.title || view.bot.persona.name} chat` }, (logoIn || ICON.chat) + ICON.close);
  launch.querySelector('.kb-launcher-logo img')?.addEventListener('error', (e) => { e.target.parentElement.outerHTML = ICON.chat; launch.classList.remove('kb-launcher--logo'); }, { once: true });
  const close = h('button', { type: 'button', class: 'kb-close', 'aria-label': 'Close chat' }, ICON.close);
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
