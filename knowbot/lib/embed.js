// One-line loader:
// <script type="module" src=".../lib/embed.js" data-api="http://localhost:8787" data-mode="widget|inline|fullpage|voice"
//         data-target="#id" data-engine="server|webllm" data-org="..." data-name="KnowBot" data-starters="Q1|Q2"
//         data-instance="acme"></script>   (data-instance: answer only from that chat instance's knowDrive folder)
//
// The Website tool (KnowBot Studio, Set up → Website): ONE line turns on the website features the owner switched on.
// <script type="module" src=".../lib/embed.js" data-api="https://host" data-bot="acme"
//         data-chat="on|off" data-voice="on|off" data-homepage="on|off" data-key="kb_trial_…"></script>
//   data-chat      the chat bubble (the widget above)
//   data-voice     voice mode with the orb: the chat bubble always has a mic (data-voice="off" removes it); with the chat
//                  off, data-voice="on" (or the saved Voice switch) shows the round voice button
//   data-homepage  the homepage search over this page (../site/overlay.js)
//   data-sales     "off": do not look for completed orders on this site (../site/sale.js; on unless switched off)
//   data-dev       "on": the chat shows developer details (its engine, each answer's time and source files); visitors
//                  never see these otherwise
// The chat's look (title, subtitle, greeting, accent and header colours, logo) comes with the same config (→ look,
// chosen in the Shopify app home's "Chat appearance"); data-title, data-subtitle, data-greeting, data-accent and
// data-header on the line win over it. Colours are applied as validated CSS custom properties (lib/widget.js applyLook,
// lib/look.js lookCssVars for the light launcher).
// A feature attribute left out follows the bot's saved switches (GET <api>/api/v1/channels/:bot → website), so the
// owner can switch features on and off in the Studio without touching the page. Without data-mode and without any of
// these attributes, a bot whose switches can't be read keeps the old behaviour (the chat bubble). Old snippets
// (data-mode="voice", data-mode="inline", data-voice="on" in the chat) work as before.
// Only what the page needs before the shopper opens the chat is imported here: the chat itself (./widget.js and
// ./knowbot.js, most of the bytes) loads when the shopper reaches for the bubble (lazyWidget below), so the one line
// costs a store's page speed (Lighthouse) almost nothing.
import { resolveLook, lookCssVars } from './look.js';
import { apiForScriptHost } from './site-config.js';
import { rememberClickId, privacySignal, loadShopifyConsent } from './track.js';

// A visitor who arrived from a link in the chat (…?kb_cid=<click id>): the id is kept in this site's own localStorage
// (not a cookie) so the order page can report the sale. Nothing is sent from here. On a Shopify store only once the
// store's consent (Customer Privacy API, loaded here if the theme hasn't) allows analytics, now or when the visitor decides.
const consentReady = loadShopifyConsent();
consentReady.then(() => rememberClickId());
try { document.addEventListener('visitorConsentCollected', () => rememberClickId()); } catch { /* no consent events */ }

// Sale tracking rides on this same line, with nothing else to install: once the page has loaded and the browser is
// idle, ../site/sale.js is fetched (small, cached, async). On whatever page this line runs it spots a completed order
// (the store's own purchase event, a WooCommerce order page, …) and reports it for the stored click id; on a Shopify
// storefront it puts the click id in the cart. data-sales="off" on the line turns it off; so do Global Privacy
// Control and Do Not Track.
/* sales:begin: the same lines in lib/embed.js and site/overlay.js (server/test/sale-detect.test.mjs keeps them in step) */
function loadSales(src, bot, api) {
  const go = () => {
    try {
      if (!bot || window.knowbotSale || document.querySelector('script[data-knowbot-sale], script[src*="site/sale.js"]')) return;
      const s = document.createElement('script');
      s.src = src; s.async = true; s.dataset.bot = bot; s.dataset.knowbotSale = '1';
      if (api) s.dataset.api = api;
      (document.head || document.documentElement).append(s);
    } catch { /* sale tracking never breaks the page */ }
  };
  const idle = () => (window.requestIdleCallback ? window.requestIdleCallback(go, { timeout: 4000 }) : setTimeout(go, 200));
  try { if (document.readyState === 'complete') idle(); else window.addEventListener('load', idle, { once: true }); } catch { /* same */ }
}
/* sales:end */

const me = new URL(import.meta.url);
const script = [...document.querySelectorAll('script[src]')].find((s) => s.src === me.href)
  || [...document.querySelectorAll('script[src*="embed.js"]')].find((s) => s.dataset.api || s.dataset.mode)
  || document.querySelector('script[src*="embed.js"]');
const d = script?.dataset || {};
const q = new URLSearchParams(location.search);

// ?api= on the host page would let anyone craft a link that repoints this site's assistant at their own server
// (phishing answers, exfiltrated questions). Honour it only for loopback dev servers or when the host opts in.
const apiParam = (() => {
  const v = q.get('api');
  if (!v) return null;
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) return null;
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) || 'allowApiParam' in d ? u.href.replace(/\/+$/, '') : null;
  } catch { return null; }
})();
// no data-api: the hosted script finds its own API (lib/site-config.js), so the website line never names the server
const apiBase = apiParam || d.api || apiForScriptHost(me.hostname) || (me.port === '8787' ? me.origin : location.port === '8787' ? location.origin : 'http://localhost:8787');
// The Shopify theme editor's preview (data-preview, printed by the theme embed only in the editor): requests to the
// KnowBot API from this page carry the store's preview key, so a bot kept private by the store's password still
// answers here, for the merchant, and nowhere else (server/devapi.mjs resolveTarget checks the key).
const preview = /^[A-Za-z0-9_-]{16,64}$/.test(d.preview || '') && window.Shopify?.designMode === true ? d.preview : null;
if (preview) {
  const apiOrigin = (() => { try { return new URL(apiBase).origin; } catch { return null; } })();
  const ours = (u) => { try { return new URL(u, location.href).origin === apiOrigin; } catch { return false; } };
  const f0 = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    if (!apiOrigin || !ours(url)) return f0.call(this, input, init);
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('x-knowbot-preview', preview);
    return f0.call(this, input, { ...init, headers });
  };
  const WS0 = window.WebSocket;
  const wsOrigin = apiOrigin && apiOrigin.replace(/^http/, 'ws');
  window.WebSocket = class extends WS0 {
    constructor(u, ...rest) {
      try { const x = new URL(String(u)); if (x.origin === wsOrigin) { x.searchParams.set('kbp', preview); u = x.href; } } catch { /* as given */ }
      super(u, ...rest);
    }
  };
}
const engine = d.engine === 'webllm' ? { type: 'webllm', ...(d.model ? { model: d.model } : {}) } : d.engine === 'openai'
  ? { type: 'openai', baseUrl: d.llm, model: d.model } : { type: 'server' };

const instance = /^[a-z0-9-]{1,40}$/.test(d.instance || '') ? d.instance : null;
const botId = /^[a-z0-9_-]{1,64}$/i.test(d.bot || '') ? d.bot : instance;
// the widget's API is the origin (it adds /api/…); voice and the channel config live under <origin>/api/v1
const apiRoot = String(apiBase).replace(/\/+$/, '').replace(/\/api$/, '');
const v1Base = `${apiRoot}/api`;
// sale tracking only for a visitor who may be tracked (on a Shopify store: once its consent allows it, now or later)
let salesLoaded = false;
const salesIfAllowed = () => {
  try {
    if (salesLoaded || !botId || d.sales === 'off' || privacySignal()) return;
    salesLoaded = true;
    loadSales(new URL('../site/sale.js', me).href, botId, new URL(apiRoot).origin);
  } catch { /* sale tracking never breaks the page */ }
};
consentReady.then(salesIfAllowed);
try { document.addEventListener('visitorConsentCollected', salesIfAllowed); } catch { /* no consent events */ }
// An instance's name, greeting and starter questions come from the server unless the page sets them.
const instanceConfig = async () => {
  if (!instance) return null;
  try { return (await (await fetch(`${apiRoot}/api/config?instance=${encodeURIComponent(instance)}`)).json()).instance || null; } catch { return null; }
};
/** The site's name as the page declares it (<meta property="og:site_name">), or ''. */
const siteName = () => { try { return (document.querySelector('meta[property="og:site_name"]')?.content || '').trim().slice(0, 80); } catch { return ''; } };
/** on/off attribute -> true/false; absent or anything else -> null (follow the bot's saved switch). */
const flag = (v) => (v == null ? null : /^(?:on|true|1|yes)$/i.test(v) ? true : /^(?:off|false|0|no)$/i.test(v) ? false : null);
/** The bot's public channels config (GET <api>/api/v1/channels/:bot), read once per page; null when it can't be read. */
let configOnce = null;
const channelConfig = () => {
  if (!botId) return Promise.resolve(null);
  configOnce ||= fetch(`${v1Base}/v1/channels/${encodeURIComponent(botId)}`, { credentials: 'omit' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return configOnce;
};
/** The bot's saved Website switches ({ chat, voice, homepage }), or null when they can't be read. */
const savedSwitches = async () => {
  const w = (await channelConfig())?.website;
  return w && typeof w === 'object' ? { chat: !!w.chat, voice: !!w.voice, homepage: !!w.homepage } : null;
};
/** The chat's look: the bot's saved one with this line's data-* attributes on top (lib/widget.js resolveLook). */
const savedLook = async () => resolveLook((await channelConfig())?.look || null, { title: d.title, subtitle: d.subtitle, greeting: d.greeting, accent: d.accent, header: d.header }, apiRoot);

// data-mode="voice": the web voice assistant: a round button in the bot's orb colour that opens voice mode (the
// audio-reactive orb, lib/voice-launcher.js). data-bot (or data-instance) names the bot, data-key a trial key when the bot
// is a Studio trial, data-orb a colour (else the bot's own choice from the Studio), data-target to place it inline,
// data-position="left". data-legacy="on": the older mic widget (lib/voice-widget.js).
const startVoice = async () => {
  const inst = await instanceConfig();
  const common = { apiBase, endpoint: d.endpoint || undefined, bot: d.bot || instance || '', key: d.key || undefined,
    name: d.name || inst?.botName || inst?.name || 'KnowBot', position: d.position, open: d.open === 'true' };
  if (d.legacy === 'on') {
    const { mountVoice } = await import('./voice-widget.js');
    window.knowbotVoice = mountVoice(d.target || null, { ...common, talk: d.talk === 'hold' ? 'hold' : 'toggle', lang: d.lang || undefined, engine: d.engine === 'text' ? 'text' : 'auto' });
    return;
  }
  const { mountVoiceLauncher } = await import('./voice-launcher.js');
  window.knowbotVoice = mountVoiceLauncher(d.target || null, { ...common, orb: d.orb || undefined });
};
/** The chat's stylesheet, once (lib/widget.js ensureCss looks for the same marker, so it is never added twice). */
const ensureCss = (href) => {
  if (document.querySelector('link[data-knowbot-css]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = href; l.dataset.knowbotCss = '';
  document.head.append(l);
};
const CHAT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.6 3.8c-.5.4-1.4.1-1.4-.6z" fill="currentColor"/></svg>';
/**
 * The chat bubble, light: the same launcher button as lib/widget.js mountWidget (same classes, so lib/knowbot.css draws
 * it in the same place with the owner's colours and logo; it is position: fixed, so it never moves the page), but none of
 * the chat's code. The chat (./widget.js, which brings ./knowbot.js) is fetched when the shopper shows intent (pointer
 * over the bubble, a touch on it, keyboard focus) and mounted, open, on the click: the light button is swapped for the
 * real one in the same task, so nothing flickers. Until then window.knowbot.open() / .ask(q) load the chat first.
 */
const lazyWidget = (opts, look) => {
  const root = document.createElement('div');
  root.className = `kb-root kb-mode-widget${opts.position === 'left' ? ' kb-left' : ''}`;
  const vars = lookCssVars(look?.palette);
  for (const [k, v] of vars) root.style.setProperty(k, v);
  if (vars.length) { root.classList.add('kb-look'); if (look.palette.header) root.classList.add('kb-look-head'); }
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'kb-launcher';
  b.setAttribute('aria-expanded', 'false');
  b.setAttribute('aria-haspopup', 'dialog');
  b.setAttribute('aria-label', `Open ${opts.title || opts.persona.name} chat`);
  if (look?.launcherLogo && look.logo) {
    // the owner's logo (our own server's path only: resolveLook), falling back to the chat icon if it fails to load
    const span = document.createElement('span');
    span.className = 'kb-launcher-logo';
    const img = document.createElement('img');
    Object.assign(img, { src: look.logo, alt: '', width: 36, height: 36, decoding: 'async', referrerPolicy: 'no-referrer' });
    img.addEventListener('error', () => { b.classList.remove('kb-launcher--logo'); b.innerHTML = CHAT_ICON; }, { once: true });
    span.append(img);
    b.classList.add('kb-launcher--logo');
    b.append(span);
  } else b.innerHTML = CHAT_ICON;
  root.append(b);
  let loading = null, real = null;
  const load = () => (loading ||= import('./widget.js').catch((e) => { loading = null; throw e; }));
  const warm = () => { load().catch(() => { /* tried again on the click */ }); };
  for (const ev of ['pointerenter', 'touchstart', 'focus']) b.addEventListener(ev, warm, { once: true, passive: true });
  const open = async () => {
    if (real) return real;
    b.setAttribute('aria-busy', 'true');
    b.style.cursor = 'progress';
    try {
      const { mount } = await load();
      if (!real) {
        root.remove();
        real = window.knowbot = mount('widget', null, { ...opts, open: true });
      }
      return real;
    } catch (e) {
      b.removeAttribute('aria-busy'); b.style.cursor = '';
      throw e;
    }
  };
  b.addEventListener('click', () => { open().catch(() => { /* the bubble stays; the next click tries again */ }); });
  document.body.append(root);
  window.knowbot = { el: root, lazy: true, open: () => open(), toggle: () => open(), close: () => {}, ask: async (q) => (await open()).ask(q) };
};
const startChat = async ({ voice = null } = {}) => {
  ensureCss(d.css || new URL('./knowbot.css', me).href);
  const [inst, look] = await Promise.all([instanceConfig(), savedLook()]);
  const mode = d.mode || 'widget';
  const opts = {
    apiBase,
    voice: voice && voice.bot ? voice : undefined,
    engine,
    instance,
    // answers come from the server's answer pipeline for this bot (the same as the Studio's); data-key for a trial bot
    botId: botId || undefined,
    key: d.key || undefined,
    guards: inst?.guards,
    // the business's name: the page's own og:site_name (a Shopify theme prints the store's name there) before the
    // page title, which on a product page is "<product> – <store>"
    persona: { name: d.name || look.title || inst?.botName || 'KnowBot', org: d.org || inst?.org || inst?.name || siteName() || document.title || 'this organization' },
    dev: flag(d.dev) === true,
    title: look.title || undefined,
    subtitle: look.subtitle || inst?.subtitle || undefined,
    greeting: look.greeting || inst?.greeting || undefined,
    look,
    starters: d.starters ? d.starters.split('|').map((s) => s.trim()).filter(Boolean) : inst?.starters || [],
    open: d.open === 'true',
    position: d.position,
    // usage events (sessions, questions asked) are analytics: off when the visitor may not be tracked
    telemetry: d.telemetry === 'false' || privacySignal() ? false : true,
    k: d.k ? +d.k : undefined,
    minScore: d.minScore ? +d.minScore : undefined,
  };
  // the bubble (the default, and what the Shopify app embed prints) waits for the shopper; an inline or full-page chat,
  // a chat placed in data-target, or one that opens by itself (data-open="true") is on screen at once, as before
  if (mode === 'widget' && !d.target && !opts.open) return lazyWidget(opts, look);
  const { mount } = await import('./widget.js');
  window.knowbot = mount(mode, d.target || null, opts);
};
/** The homepage search (../site/overlay.js, a classic script that reads its own data-* attributes) over this page. */
// beside: the corner a chat bubble or voice button already holds ('left' | 'right'), so the search's "Ask" pill takes the other one
const startHomepage = (beside) => {
  if (!botId || document.querySelector('knowbot-overlay, script[data-knowbot-overlay]')) return;
  const s = document.createElement('script');
  s.src = new URL('../site/overlay.js', me).href;
  s.async = true;
  s.dataset.bot = botId;
  s.dataset.knowbotOverlay = '1';
  try { s.dataset.api = new URL(apiRoot).origin; } catch { /* the overlay finds its API from its own address */ }
  if (d.theme) s.dataset.theme = d.theme;
  if (beside) s.dataset.beside = beside;
  if (preview) s.dataset.preview = '1';
  document.body.append(s);
};

const start = async () => {
  if (d.mode === 'voice') return startVoice();
  // data-voice="on" (with data-bot, or data-instance): a mic button in the chat that opens voice mode (lib/voice-mode.js);
  // data-key for a trial bot, data-orb="ocean|violet|sunset|mint|ruby|midnight|silver" (else the bot's own choice from the Studio).
  const voiceOpts = { apiBase: v1Base, bot: botId || '', key: d.key || undefined, orb: d.orb || undefined };
  const want = { chat: flag(d.chat), voice: flag(d.voice), homepage: flag(d.homepage) };
  // the chat bubble always offers voice mode (a mic beside Send) unless the page says data-voice="off"; it needs the bot id
  const chatVoice = flag(d.voice) === false || !voiceOpts.bot ? null : voiceOpts;
  // an explicit mode (inline, fullpage, widget) is the chat, as before, with its mic
  if (d.mode) return startChat({ voice: chatVoice });
  if (want.chat == null || want.voice == null || want.homepage == null) {
    const saved = await savedSwitches();
    if (saved) { for (const k of Object.keys(want)) if (want[k] == null) want[k] = saved[k]; }
  }
  // switches unreadable (an old one-line snippet, a bot without saved switches): the chat bubble, as before
  if (want.chat == null) want.chat = want.homepage !== true;
  if (want.chat) await startChat({ voice: chatVoice });
  else if (want.voice) {
    const { mountVoiceLauncher } = await import('./voice-launcher.js');
    window.knowbotVoice = mountVoiceLauncher(d.target || null, { apiBase: v1Base, bot: botId || '', key: d.key || undefined, orb: d.orb || undefined,
      name: d.name || (await savedLook()).title || 'KnowBot', position: d.position, open: d.open === 'true', endpoint: d.endpoint || undefined });
  }
  if (want.homepage) startHomepage(want.chat || want.voice ? (d.position === 'left' ? 'left' : 'right') : null);
};
document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', start, { once: true }) : start();
