// The chat's look (title, subtitle, greeting, accent and header colours, logo): the colour rules shared by the server
// (server/look.mjs validates and serves the look), the chat bubble (lib/widget.js applies it) and the Shopify app home's
// editor and live preview (integrations/shopify-app/web/app.js). Pure: no DOM, no network.
//
// Every colour is a 6-digit hex string (#rrggbb) or it is dropped. Text colours are computed, never chosen: on the accent
// (launcher, user bubbles, Send) white when it reads at WCAG AA 4.5:1, else dark text; links and citation chips use the
// accent darkened (light theme) or lightened (dark theme) until they read at 4.5:1 on the bot's bubble. A pair that still
// reads poorly comes back as a warning the editor shows.

export const LOOK_LIMITS = Object.freeze({ title: 40, subtitle: 60, greeting: 200 });
export const LOOK_DEFAULT_ACCENT = '#4f46e5';
export const LOOK_DEFAULT_TITLE = 'KnowBot';
const WHITE = '#ffffff', DARK = '#111827';
// the surfaces the colours sit on (lib/knowbot.css): the page under the launcher, the bot bubble (--kb-raise), light and dark
const PAGE = '#ffffff', RAISE = '#f1f5f9', RAISE_DARK = '#111a31';
const AA = 4.5;

/** "#ABC", "#a1b2c3", "a1b2c3" → "#a1b2c3"; anything else → null. */
export function normHex(c) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  return `#${h.toLowerCase()}`;
}
/** True only for "#rrggbb" (what every stored or served colour is). */
export const isHex6 = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/.test(c);
const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (a) => `#${a.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
const lum = (h) => { const [r, g, b] = rgbOf(h).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** WCAG contrast ratio of two hex colours (1 to 21). */
export function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
/** a mixed toward b by t (0..1). */
export const mix = (a, b, t) => { const x = rgbOf(a), y = rgbOf(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
const rgba = (h, a) => { const [r, g, b] = rgbOf(h); return `rgba(${r}, ${g}, ${b}, ${a})`; };
const round = (x) => Math.round(x * 100) / 100;

/** The text colour for a fill: white when it reads at 4.5:1, else dark text (whichever reads better when neither does). */
export function textOn(bg) {
  if (contrast(bg, WHITE) >= AA) return WHITE;
  return contrast(bg, DARK) >= contrast(bg, WHITE) ? DARK : WHITE;
}
/** The colour moved toward `to` in small steps until text in it reads at 4.5:1 on `bg` (and on `chipOf(colour)` when given). */
function readableShade(c, to, bg, chip = null) {
  let x = c;
  const ok = (v) => contrast(v, bg) >= AA + 0.1 && (!chip || contrast(v, chip(v)) >= AA + 0.1);
  for (let i = 0; i < 40 && !ok(x); i++) x = mix(x, to, 0.06);
  return x;
}

/**
 * The full palette for a look: { accent, onAccent, ink, inkDark, citeDark, header, onHeader, warnings: [{field, ratio, message}] }.
 * accent: the chosen accent (or the default); header: the chosen header colour or null (the theme's own header).
 */
export function lookPalette({ accent = null, header = null } = {}) {
  const a = normHex(accent) || LOOK_DEFAULT_ACCENT;
  const hd = normHex(header);
  const onAccent = textOn(a);
  const ink = readableShade(a, '#000000', RAISE, (v) => mix(RAISE, v, 0.12));
  const inkDark = readableShade(a, '#ffffff', RAISE_DARK);
  const citeDark = readableShade(mix(inkDark, '#ffffff', 0.55), '#ffffff', mix(RAISE_DARK, inkDark, 0.3));
  const warnings = [];
  const r1 = contrast(a, onAccent);
  if (r1 < AA) warnings.push({ field: 'accent', ratio: round(r1), message: `Text on this accent colour is hard to read (${round(r1)}:1, it needs 4.5:1). Try a darker or a lighter shade.` });
  const r2 = contrast(a, PAGE);
  if (r2 < 3) warnings.push({ field: 'accent', ratio: round(r2), message: `The chat button is hard to see on a white page (${round(r2)}:1, it needs 3:1). Try a deeper colour.` });
  let onHeader = null;
  if (hd) {
    onHeader = textOn(hd);
    const r3 = contrast(hd, onHeader);
    if (r3 < AA) warnings.push({ field: 'header', ratio: round(r3), message: `The title is hard to read on this header colour (${round(r3)}:1, it needs 4.5:1). Try a darker or a lighter shade.` });
  }
  return { accent: a, onAccent, ink, inkDark, citeDark, header: hd, onHeader, warnings, adjusted: ink !== a };
}

/**
 * The CSS custom properties that carry a palette onto the chat (.kb-root, see lib/knowbot.css .kb-look): [[name, value]].
 * Every value is built here from validated hex colours, never copied from input.
 */
export function lookCssVars(p) {
  if (!p || !isHex6(p.accent)) return [];
  const all = [p.accent, p.onAccent, p.ink, p.inkDark, p.citeDark];
  if (!all.every(isHex6)) return [];
  const out = [
    ['--kb-accent', p.accent], ['--kb-accent-2', p.accent], ['--kb-on-accent', p.onAccent],
    ['--kb-look-ink', p.ink], ['--kb-look-ink-dark', p.inkDark], ['--kb-look-cite-dark', p.citeDark],
    ['--kb-look-soft', rgba(p.ink, 0.1)], ['--kb-look-soft-dark', rgba(p.inkDark, 0.24)],
    ['--kb-look-line', rgba(p.ink, 0.35)], ['--kb-look-line-dark', rgba(p.inkDark, 0.45)],
    ['--kb-launcher-shadow', `0 10px 30px ${rgba(p.accent, 0.35)}`],
  ];
  if (isHex6(p.header) && isHex6(p.onHeader)) out.push(['--kb-head-bg', p.header], ['--kb-head-fg', p.onHeader]);
  return out;
}

/** One line of plain text, at most n characters (control characters and runs of spaces collapsed). */
export function lookText(s, n) {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
}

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
