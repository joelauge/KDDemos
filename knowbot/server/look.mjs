// The chat's look, per bot (T.spec.look, beside the Homepage search's T.spec.site): the title shown in the chat's header,
// its subtitle and greeting, the accent and header colours, and a logo. Edited in the Shopify app home's "Chat appearance"
// card (server/shopify.mjs /api/shopify/look*), served to the storefront with the channels config the website line
// already reads (GET /v1/channels/:bot → look; server/devapi.mjs), applied by lib/embed.js and lib/widget.js.
//
// Stored: { title?, subtitle?, greeting?, accent?, header?, launcherLogo?, logo?: {type, data (base64), v}, updatedAt }.
// Validation is strict (400 with the field): text one line and within LOOK_LIMITS, colours hex only (#rgb or #rrggbb,
// kept as #rrggbb), the logo through the Homepage search's own logo pipeline (server/site.mjs parseLogo: a PNG, JPEG or
// WebP data URL of at most LOGO_MAX_BYTES whose bytes are that image; SVG is never stored: the app turns it into a PNG
// first, so no script or foreign object can ride along). The logo is served from our own origin, as bytes, at
// GET /api/site/:id/look-logo?v=<digest>; a URL given by anyone is never stored or shown.
import { parseLogo, LOGO_MAX_BYTES } from './site.mjs';
import { LOOK_LIMITS, LOOK_DEFAULT_TITLE, LOOK_DEFAULT_ACCENT, lookPalette, normHex } from '../lib/look.js';

export { LOOK_LIMITS, LOOK_DEFAULT_TITLE, LOOK_DEFAULT_ACCENT, LOGO_MAX_BYTES };
const TEXT_FIELDS = ['title', 'subtitle', 'greeting'];
const FIELDS = new Set([...TEXT_FIELDS, 'accent', 'header', 'launcherLogo', 'logo', 'reset']);
const oneLine = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** What a shopper sees before the owner changes anything (the chat's own defaults). */
export function lookDefaults(store = '') {
  const org = oneLine(store) || 'this store';
  return { title: LOOK_DEFAULT_TITLE, subtitle: `Answers from ${org}`.slice(0, LOOK_LIMITS.subtitle),
    greeting: `Hi! Ask me anything about ${org}. Every answer shows where it came from.`.slice(0, LOOK_LIMITS.greeting), accent: LOOK_DEFAULT_ACCENT, header: null };
}

/**
 * A change to the look → the next stored look, or throws { status: 400, code: 'bad_request', field }.
 * body: { title?, subtitle?, greeting?, accent?, header?, launcherLogo?, logo? (an image data URL, or null), reset? }.
 * null or '' clears a field (its default shows). reset: true clears everything, the logo too.
 */
export function validateLook(body, current = {}) {
  const bad = (field, message) => { const e = new Error(`${field}: ${message}`); e.status = 400; e.code = 'bad_request'; e.field = field; throw e; };
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('body', 'must be a JSON object');
  for (const k of Object.keys(body)) if (!FIELDS.has(k)) bad(k, 'unknown field');
  if (body.reset !== undefined && body.reset !== true && body.reset !== false) bad('reset', 'must be true or false');
  const next = body.reset === true ? {} : { ...(current || {}) };
  for (const k of TEXT_FIELDS) {
    const v = body[k];
    if (v === undefined) continue;
    if (v === null || v === '') { delete next[k]; continue; }
    if (typeof v !== 'string') bad(k, 'must be a string');
    const t = oneLine(v);
    if (!t) { delete next[k]; continue; }
    if (t.length > LOOK_LIMITS[k]) bad(k, `must be ${LOOK_LIMITS[k]} characters or fewer`);
    next[k] = t;
  }
  for (const k of ['accent', 'header']) {
    const v = body[k];
    if (v === undefined) continue;
    if (v === null || v === '') { delete next[k]; continue; }
    if (typeof v !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim())) bad(k, 'must be a hex colour like #1a7f5a');
    next[k] = normHex(v);
  }
  if (body.launcherLogo !== undefined) {
    if (typeof body.launcherLogo !== 'boolean') bad('launcherLogo', 'must be true or false');
    if (body.launcherLogo) next.launcherLogo = true; else delete next.launcherLogo;
  }
  if (body.logo !== undefined) {
    if (body.logo === null || body.logo === '') delete next.logo;
    else next.logo = parseLogo(body.logo, bad);
  }
  return next;
}

/** True when the owner has changed anything (else the chat shows its defaults and nothing is served). */
export const hasLook = (look) => !!look && ['title', 'subtitle', 'greeting', 'accent', 'header', 'logo', 'launcherLogo'].some((k) => look[k] != null);
const logoPath = (botId, look) => (look?.logo?.v && /^[0-9a-f]{12}$/.test(look.logo.v) ? `/api/site/${encodeURIComponent(botId)}/look-logo?v=${look.logo.v}` : null);

/** The look without the logo's bytes: what the editor is sent (with the palette and its contrast warnings). */
export function lookView(look = {}, { botId, store = '' } = {}) {
  const l = look || {};
  const path = logoPath(botId, l);
  return {
    title: l.title || null, subtitle: l.subtitle || null, greeting: l.greeting || null, accent: l.accent || null, header: l.header || null,
    launcherLogo: !!l.launcherLogo, logo: path ? { path, v: l.logo.v, type: l.logo.type } : null,
    palette: lookPalette({ accent: l.accent, header: l.header }), defaults: lookDefaults(store), limits: { ...LOOK_LIMITS, logoBytes: LOGO_MAX_BYTES },
    updatedAt: l.updatedAt || null,
  };
}

/**
 * What the storefront gets (GET /v1/channels/:bot → look): the owner's text, the computed palette (hex colours only), and
 * the logo's path on our own origin. null when the owner changed nothing. Never a key, a token or the logo's bytes.
 */
export function publicLook(look, { botId } = {}) {
  if (!hasLook(look)) return null;
  const p = lookPalette({ accent: look.accent, header: look.header });
  const path = logoPath(botId, look);
  return {
    title: look.title || null, subtitle: look.subtitle || null, greeting: look.greeting || null,
    colors: look.accent || look.header ? { accent: p.accent, onAccent: p.onAccent, ink: p.ink, inkDark: p.inkDark, citeDark: p.citeDark, header: p.header, onHeader: p.onHeader } : null,
    logo: path ? { path } : null, launcherLogo: !!(path && look.launcherLogo),
  };
}

/** The stored logo as bytes, or null. */
export function lookLogo(look) {
  const l = look?.logo;
  if (!l || typeof l.data !== 'string' || !/^image\/(?:png|jpeg|webp)$/.test(l.type)) return null;
  return { type: l.type, v: l.v, bytes: Buffer.from(l.data, 'base64') };
}
