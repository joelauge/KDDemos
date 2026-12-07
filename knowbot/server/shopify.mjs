// The KnowBot Shopify app (integrations/shopify-app/): the embedded app home, its API, the webhooks, and the plan.
//
// Shopify docs relied on (read 2026-12):
//   https://shopify.dev/docs/apps/build/authentication-authorization/id-tokens                    ID (session) token claims
//   https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens                token exchange, lifetimes
//   https://shopify.dev/docs/apps/build/authentication-authorization/implement-token-exchange?lang=node   exchange + refresh
//   https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing                               plans, no billing webhooks
//   https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing/redirect-plan-selection-page  plan page URL, Partner API
//   https://shopify.dev/docs/api/partner/2026-10/objects/ActiveSubscription                        activeSubscription fields
//   https://shopify.dev/docs/apps/build/metafields                                                 app-data metafields
//   https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/webPixelCreate                    pixel activation, scopes
//   https://shopify.dev/docs/apps/build/online-store/theme-app-extensions/configuration            app embed deep link
//   https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance                          compliance webhooks, 401
//   https://shopify.dev/docs/apps/build/security/app-server/set-up-iframe-protection               frame-ancestors
//   https://shopify.dev/docs/api/app-home/v1.1/app-bridge-web-components                           App Bridge script + meta
//   https://shopify.dev/docs/api/admin-graphql/2026-10/queries/onlineStore                        storefront password
//   https://shopify.dev/docs/api/admin-graphql/2026-10/objects/OnlineStorePasswordProtection      (passwordProtection.enabled)
//   https://shopify.dev/docs/api/usage/limits#rate-limits                                         query cost, THROTTLED
//
// How it fits together
//   App home   GET /api/shopify/app (the app's application_url). A small page with App Bridge; it asks App Bridge for an
//              ID token and calls the routes below with `Authorization: Bearer <ID token>`. Every HTML response carries
//              `Content-Security-Policy: frame-ancestors https://<shop> https://admin.shopify.com`.
//   Session    POST /api/shopify/session: the ID token is verified (HS256 with the client secret; aud = client id; exp,
//              nbf; iss and dest on the same shop), then exchanged once for an EXPIRING offline token (expiring=1; App
//              Store requirement 3.1.2), refreshed before it lapses. Tokens are sealed (AES-256-GCM, providers.mjs
//              sealKey) in the shop's record and never logged or sent to the browser.
//   Plan       Shopify App Pricing (managed pricing): plans live in the listing, Shopify hosts the plan page
//              (https://admin.shopify.com/store/<store>/charges/<app handle>/pricing_plans). There are no billing
//              webhooks: the active plan is read from the Partner API's activeSubscription(appId, shopId) on every app
//              open and on the hourly sweep. Without Partner API credentials the Admin API's
//              currentAppInstallation.activeSubscriptions is read instead (a development fallback). A failed read never
//              changes what is on record (a paying merchant is never paused by an outage).
//   Build      POST /api/shopify/build: with an active plan, a KnowBot bot is made from the store (read from the Admin
//              API by server/shopifyimport.mjs, run as the Studio's website import job: same files, stages, progress,
//              product cards; every item cites its storefront URL on the primary domain; an install without the read
//              scopes reads the storefront instead, as before), linked to the shop, its id written into the app's
//              app-data metafields (knowbot.bot_id, knowbot.api_base) for the theme app embed, and the web pixel
//              connected (webPixelCreate with {botId, apiBase}). The answer carries a signed Studio link.
//   Plan       GET /api/shopify/plan: before Build, what the import will read, by type: Admin API counts with the
//   (import)   import's own filters (so step 1 and the imported totals agree), else the storefront finder (planOnly);
//              `locked` only when the import must read the storefront and it is behind its password. Cached per shop.
//   Private    While the store has its storefront password (Admin API onlineStore.passwordProtection.enabled, read on
//              every app open, on Build, every 5 minutes while it is on, and when a visitor's request finds the state
//              older than 5 minutes), the bot is private: its public endpoints refuse (server/devapi.mjs resolveTarget,
//              403 bot_private, "Chat opens when the store opens."). It goes live by itself when the password comes off.
//   Try        POST /api/shopify/try {question}: the app home's Try your bot, with the ID token (works while private).
//   Status     GET /api/shopify/status: the app home's live view, polled every 2 s while the import runs: the session's
//              status plus the bot's import (per-kind done/total, files by stage, atoms, recent pages, failures, error;
//              read from the Studio's persisted job, so a reload or a server restart picks it up) and `ask`, the app's
//              own route for "Try your bot" (POST /api/shopify/try).
//   Import     POST /api/shopify/import {types?}: imports the store again into its bot (Admin API again; the new
//              import replaces the bot's earlier store files once its first batch is in). Build and Import take {types}: the types the merchant ticked.
//              Both routes take the same ID token as the others and are limited per shop.
//   Webhooks   POST /api/shopify/webhooks (X-Shopify-Hmac-Sha256 over the raw body with the client secret; 401 when it
//              does not verify): app/uninstalled, customers/data_request, customers/redact, shop/redact.
//
// State: one record per shop in KnowBot's knowDrive store (`state` adapter, server/trials.mjs), never searchable:
//   { v, shop, shopId, name, storefront, currency, botId, lastBotId, token (sealed), scope, installedAt, uninstalledAt, plan,
//     planCheckedAt, pixelId, metafieldAt, linkedAt, private: {on, at}, importVia: admin|storefront, dataRequests: [{id, at, count}] }
// The bot side (the Studio's T.flags.shopify and T.flags.billing {via:'shopify'}) is written through the `bots` hooks.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sealKey, openKey } from './providers.mjs';
import { importShopifyAdmin, countAll, kindsAllowed, ADMIN_KINDS, AdminImportError } from './shopifyimport.mjs';
import { createQuestionsCheck } from './shopifyqs.mjs';
import { normHex } from '../lib/look.js';
import { phoneMetersOf } from './appevents.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.resolve(__dirname, '..', 'integrations', 'shopify-app', 'web');
const LOOK_JS = path.resolve(__dirname, '..', 'lib', 'look.js');
/**
 * The Studio's Stats & Leads view, served to the app home as it is (the same files the Studio loads): the view, its
 * two small helpers, its styles, and the kit of Studio styles it leans on outside the Studio.
 */
const STUDIO_DIR = path.resolve(__dirname, '..', 'studio');
export const STATS_FILES = Object.freeze({ 'statsview.js': 'text/javascript', 'icons.js': 'text/javascript', 'salesnippets.js': 'text/javascript',
  'leads.css': 'text/css', 'statskit.css': 'text/css',
  // the Studio's phone number panel (studio/numbers.js) and its styles (all nb-/gl-/co- prefixed)
  'numbers.js': 'text/javascript', 'golive.css': 'text/css' });
/** What the app home's Stats & Leads may ask for (server/trials.mjs statsRoute), all for the shop's own bot. */
const STATS_SUBS = new Set(['leads', 'leads.csv', 'attribution', 'clicks.csv', 'sales.csv', 'history', 'history.csv', 'insights']);
/** What the app home's phone panel may ask for (server/trials.mjs numberRoute): billed by Shopify, so no checkout. */
const NUMBER_SUBS = new Set(['', 'search', 'activate', 'limit']);
export const API_VERSION = '2026-10';
export const PARTNER_API_VERSION = '2026-10';
export const METAFIELD_NS = 'knowbot';
export const SHOP_RE = /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/;
const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const DAY = 86400000;
/** What the app home offers to read from a store, by type (the merchant ticks them), and the import's page kinds each covers. */
export const TYPES = Object.freeze([
  { type: 'products', label: 'Products', kinds: ['product'] },
  { type: 'collections', label: 'Collections', kinds: ['collection'] },
  { type: 'pages', label: 'Pages', kinds: ['page', 'faq', 'help', 'pdf'] },
  { type: 'blog', label: 'Blog posts', kinds: ['blog'] },
  { type: 'policies', label: 'Policies', kinds: ['policy'] },
]);
/** A ShopPolicy type (REFUND_POLICY) → "Refund". */
export const policyName = (t) => ({ REFUND_POLICY: 'Returns', SHIPPING_POLICY: 'Shipping', PRIVACY_POLICY: 'Privacy', TERMS_OF_SERVICE: 'Terms', TERMS_OF_SALE: 'Terms of sale',
  CONTACT_INFORMATION: 'Contact', LEGAL_NOTICE: 'Legal notice', SUBSCRIPTION_POLICY: 'Subscriptions' }[t] || String(t).toLowerCase().replace(/_policy$/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()));

export class ShopifyError extends Error {
  constructor(status, code, message, extra = {}, headers = {}) { super(message); this.status = status; this.code = code; this.extra = extra; this.headers = headers; }
}
const fail = (status, code, message, extra, headers) => { throw new ShopifyError(status, code, message, extra, headers); };

/** KnowBot's public support and privacy pages (knowbot/support/, knowbot/privacy/ on the site). */
export const SUPPORT_URL = 'https://knowbot.knowdrive.ai/support/';
export const PRIVACY_URL = 'https://knowbot.knowdrive.ai/privacy/';
/** KnowBot's data processing terms for merchants, and the version a store accepts by building its bot. */
export const TERMS_URL = 'https://knowbot.knowdrive.ai/terms/';
export const TERMS_VERSION = '2026-12-07';
/** An https URL from the environment, else the fallback (unset, or not a plain https URL). */
const httpsUrlOr = (v, fallback) => (/^https:\/\/[^\s"'<>]+$/.test(String(v || '').trim()) ? String(v).trim() : fallback);

/**
 * The plan merchants choose on Shopify's plan page (defined in the Partner Dashboard's Shopify App Pricing), shown
 * on the app home before and after they choose. KNOWBOT_SHOPIFY_PLAN (JSON, same shape) overrides it.
 */
export const PLAN_OFFER = Object.freeze({ name: 'KnowBot', currency: 'USD', monthly: 649, yearly: 6490, trialDays: 30 });
export function planOfferOf(env = {}) {
  try {
    const o = env.KNOWBOT_SHOPIFY_PLAN ? JSON.parse(env.KNOWBOT_SHOPIFY_PLAN) : null;
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
    if (o && typeof o === 'object') return { name: String(o.name || PLAN_OFFER.name).slice(0, 80), currency: /^[A-Z]{3}$/.test(String(o.currency || '')) ? o.currency : PLAN_OFFER.currency,
      monthly: num(o.monthly), yearly: num(o.yearly), trialDays: num(o.trialDays) ?? 0 };
  } catch { /* a malformed value: the default */ }
  return { ...PLAN_OFFER };
}

/** What this server is configured for (environment). `on` = the app's client id and secret are both set. */
export function shopifyConfigOf(env = {}) {
  const clientId = String(env.KNOWBOT_SHOPIFY_CLIENT_ID || '').trim();
  const clientSecret = String(env.KNOWBOT_SHOPIFY_CLIENT_SECRET || '').trim();
  const installUrl = String(env.KNOWBOT_SHOPIFY_INSTALL_URL || '').trim();
  return {
    on: !!(clientId && clientSecret), clientId, clientSecret,
    appHandle: String(env.KNOWBOT_SHOPIFY_APP_HANDLE || 'knowbot').trim(),
    embedHandle: String(env.KNOWBOT_SHOPIFY_EMBED_HANDLE || 'knowbot-embed').trim(),
    installUrl: /^https:\/\/[^\s"'<>]+$/.test(installUrl) ? installUrl : '',
    offer: planOfferOf(env),
    // the app home's Support and Privacy links: the site's pages unless the environment names others
    supportUrl: httpsUrlOr(env.KNOWBOT_SHOPIFY_SUPPORT_URL, SUPPORT_URL),
    privacyUrl: httpsUrlOr(env.KNOWBOT_SHOPIFY_PRIVACY_URL, PRIVACY_URL),
    termsUrl: httpsUrlOr(env.KNOWBOT_SHOPIFY_TERMS_URL, TERMS_URL),
    apiVersion: String(env.KNOWBOT_SHOPIFY_API_VERSION || API_VERSION),
    // the store's brand settings (Shop.brand) are only in the Admin API's unstable version so far, behind read_brand
    brandApiVersion: String(env.KNOWBOT_SHOPIFY_BRAND_API_VERSION || 'unstable'),
    // the "KnowBot + Phone" plan's usage meters (Partner Dashboard handles; server/appevents.mjs sends the usage)
    meters: phoneMetersOf(env),
    apiBase: String(env.KNOWBOT_PUBLIC_URL || 'https://agent.knowbot.app').replace(/\/+$/, ''),
    partner: { orgId: String(env.KNOWBOT_SHOPIFY_PARTNER_ORG_ID || '').trim(), token: String(env.KNOWBOT_SHOPIFY_PARTNER_TOKEN || '').trim(), appGid: String(env.KNOWBOT_SHOPIFY_APP_GID || '').trim(),
      base: String(env.KNOWBOT_SHOPIFY_PARTNER_BASE || 'https://partners.shopify.com').replace(/\/+$/, '') },
    // tests point the admin and token endpoints at a fake (never set in production)
    adminBase: env.KNOWBOT_SHOPIFY_ADMIN_BASE ? String(env.KNOWBOT_SHOPIFY_ADMIN_BASE).replace(/\/+$/, '') : null,
    graceMs: (Number.isFinite(Number(env.KNOWBOT_BILLING_GRACE_DAYS)) && Number(env.KNOWBOT_BILLING_GRACE_DAYS) >= 0 ? Number(env.KNOWBOT_BILLING_GRACE_DAYS) : 3) * DAY,
  };
}

/** "Example.myshopify.com", "https://example.myshopify.com/admin" → "example.myshopify.com"; anything else → null. */
export function normalizeShop(raw) {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/\.$/, '');
  return SHOP_RE.test(s) ? s : null;
}
/** A store's own domain (a custom domain or the myshopify one) for links the owner follows: host only, or null. */
export function normalizeDomain(raw) {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, '').split(/[/?#:]/)[0].replace(/\.$/, '');
  return s.length <= 253 && DOMAIN_RE.test(s) && !/^\d+(?:\.\d+){3}$/.test(s) ? s : null;
}
export const storeHandleOf = (shop) => String(shop).replace(/\.myshopify\.com$/, '');
/** Shopify's hosted plan page for this app (Shopify App Pricing): choose, change or cancel a plan. */
export const planPageUrl = (shop, appHandle) => `https://admin.shopify.com/store/${encodeURIComponent(storeHandleOf(shop))}/charges/${encodeURIComponent(appHandle)}/pricing_plans`;
/** The theme editor's App embeds panel, with the KnowBot embed switched on for preview when the app's id is known. */
export function themeEditorUrl(domain, { clientId = '', embedHandle = 'knowbot-embed' } = {}) {
  const d = normalizeDomain(domain);
  if (!d) return null;
  const u = `https://${d}/admin/themes/current/editor?context=apps`;
  return clientId ? `${u}&template=index&activateAppId=${encodeURIComponent(clientId)}/${encodeURIComponent(embedHandle)}` : u;
}

// ---------------------------------------------------------------- ID (session) tokens
const b64json = (s) => { try { return JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8')); } catch { return null; } };
/**
 * Verifies an App Bridge ID token (a JWT, HS256 with the app's client secret). → { shop, sub, sid, dest }.
 * Throws ShopifyError 401 (invalid_session) for a bad signature, wrong audience, expiry, not-yet-valid, or a shop mismatch.
 */
export function verifySessionToken(token, { clientId, clientSecret, nowMs = Date.now(), leewaySec = 10 } = {}) {
  const bad = (why) => fail(401, 'invalid_session', `Session token rejected: ${why}.`, {}, { 'x-shopify-retry-invalid-session-request': '1' });
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) bad('malformed');
  const head = b64json(parts[0]);
  if (!head || head.alg !== 'HS256') bad('unexpected algorithm');
  const want = createHmac('sha256', String(clientSecret)).update(`${parts[0]}.${parts[1]}`).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (!clientSecret || got.length !== want.length || !timingSafeEqual(got, want)) bad('bad signature');
  const c = b64json(parts[1]);
  if (!c || typeof c !== 'object') bad('malformed');
  const t = Math.floor(nowMs / 1000);
  if (!(Number(c.exp) > t - leewaySec)) bad('expired');
  if (Number(c.nbf) > t + leewaySec) bad('not yet valid');
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!clientId || !aud.includes(clientId)) bad('wrong audience');
  let destHost = '', issHost = '';
  try { destHost = new URL(String(c.dest)).hostname.toLowerCase(); issHost = new URL(String(c.iss)).hostname.toLowerCase(); } catch { bad('malformed issuer'); }
  const shop = normalizeShop(destHost);
  if (!shop || issHost !== destHost) bad('issuer and destination differ');
  return { shop, sub: c.sub == null ? null : String(c.sub), sid: c.sid == null ? null : String(c.sid), dest: destHost };
}

// ---------------------------------------------------------------- webhooks
/** X-Shopify-Hmac-Sha256: base64 HMAC-SHA256 of the raw body with the client secret (constant-time compare). */
export function webhookHmacValid(raw, header, secret) {
  if (!secret || !header) return false;
  const want = createHmac('sha256', String(secret)).update(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ''))).digest();
  let got;
  try { got = Buffer.from(String(header), 'base64'); } catch { return false; }
  return got.length === want.length && timingSafeEqual(got, want);
}

// ---------------------------------------------------------------- the plan
/** A meter item's price for one unit, in cents (FlatRatePrice amount, or a TieredPrice's first tier), else null. */
function unitCents(item) {
  const p = item?.price;
  const t = Array.isArray(p?.tiers) ? p.tiers[0] : null;
  const n = Number(p?.amount ?? t?.amountPerUnit ?? t?.amount);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100 * 10000) / 10000 : null;
}
/**
 * The phone part of a Partner API subscription (the "KnowBot + Phone" plan: its usage meters, matched by handle), or
 * null when the plan has none of them. `billing`: a paid billing cycle is running (no free trial), the only time
 * Shopify bills usage. Prices are what the plan says (for the Studio to show); Shopify bills from its own copy.
 * → { metered, billing, rates: {numberCents, minuteCents, textCents}, cycleStart, cycleEnd }
 */
export function phonePlanOf(sub, meters = phoneMetersOf(), { nowMs = Date.now() } = {}) {
  const items = Array.isArray(sub?.items) ? sub.items : [];
  const by = (h) => items.find((i) => i?.handle === h) || null;
  const n = by(meters.number), m = by(meters.minute), t = by(meters.text);
  if (!n && !m && !t) return null;
  const trialing = !!sub.trialEndsAt && Date.parse(sub.trialEndsAt) > nowMs;
  const start = Date.parse(sub.currentBillingCycle?.startTime), end = Date.parse(sub.currentBillingCycle?.endTime);
  const cycle = Number.isFinite(start) && Number.isFinite(end) && end > nowMs;
  return { metered: !!(n && m && t), billing: !trialing && cycle, rates: { numberCents: unitCents(n), minuteCents: unitCents(m), textCents: unitCents(t) },
    cycleStart: cycle ? new Date(start).toISOString() : null, cycleEnd: cycle ? new Date(end).toISOString() : null };
}
/**
 * A subscription as read (Partner API ActiveSubscription, or an Admin API AppSubscription) → the plan on record:
 * { active, status: 'trialing'|'active'|'none', name, interval, trialEndsAt, periodEnd, cancelAtEnd, source, phone }.
 */
export function planStateOf(sub, { nowMs = Date.now(), source = 'partner', meters = phoneMetersOf() } = {}) {
  if (!sub) return { active: false, status: 'none', name: null, interval: null, trialEndsAt: null, periodEnd: null, cancelAtEnd: false, source, phone: null };
  const iso = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
  if (source === 'admin') {
    const ok = String(sub.status || '').toUpperCase() === 'ACTIVE';
    const created = Date.parse(sub.createdAt) || 0, trialEnd = sub.trialDays ? created + Number(sub.trialDays) * DAY : 0;
    const status = !ok ? 'none' : trialEnd > nowMs ? 'trialing' : 'active';
    const periodEnd = iso(sub.currentPeriodEnd);
    // the Admin API does not show the meters themselves: the phone plan is known by its name or its usage line item
    // (Shopify App Pricing's usage meters), and billed at KnowBot's own rates (server/numbers.mjs shopifyRates)
    const usage = (sub.lineItems || []).some((li) => li?.plan?.pricingDetails?.__typename === 'AppUsagePricing');
    const isPhone = ok && (usage || /phone/i.test(String(sub.name || '')));
    // its billing cycle: the 30 days to the period's end; with no period end shown, the calendar month (UTC)
    let end = Date.parse(periodEnd), start = end - 30 * DAY;
    if (!(Number.isFinite(end) && end > nowMs)) { const d = new Date(nowMs); start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); }
    const cycle = status === 'active';
    const phone = isPhone ? { metered: true, billing: cycle, rates: { numberCents: null, minuteCents: null, textCents: null },
      cycleStart: cycle ? new Date(start).toISOString() : null, cycleEnd: cycle ? new Date(end).toISOString() : null } : null;
    return { active: ok, status, name: sub.name ? String(sub.name).slice(0, 80) : null, interval: null,
      trialEndsAt: trialEnd ? new Date(trialEnd).toISOString() : null, periodEnd, cancelAtEnd: false, source, phone };
  }
  const trialEndsAt = iso(sub.trialEndsAt);
  const intervalOf = (v) => { const x = String(v || '').toUpperCase(); return x === 'ANNUAL' || x === 'EVERY_365_DAYS' || x === 'YEARLY' ? 'year' : x ? 'month' : null; };
  // the plan's own item: the subscription also lists its usage meters (the phone plan), which are not the plan
  const meterSet = new Set([meters.number, meters.minute, meters.text]);
  const planItemOf = (items) => { const list = Array.isArray(items) ? items.filter(Boolean) : []; return list.find((i) => !meterSet.has(i.handle)) || list[0] || null; };
  const nameOf = (i) => (i?.description || i?.handle ? String(i.description || i.handle).slice(0, 80) : null);
  const priceOfItem = (i, interval) => { const a = Number(i?.price?.amount); return i?.price?.__typename === 'FlatRatePrice' && Number.isFinite(a) ? { amount: a, currency: /^[A-Z]{3}$/.test(String(i.price.currency || '')) ? i.price.currency : 'USD', interval: interval || 'month' } : null; };
  const item = planItemOf(sub.items);
  const interval = intervalOf(sub.billingPeriod);
  // a change Shopify starts at the next billing cycle (a downgrade, yearly to monthly): the merchant keeps paying for the
  // current plan until then, and the app home says which plan comes next and when
  const nextItem = sub.pendingUpdate ? planItemOf(sub.pendingUpdate.items) : null;
  const nextInterval = intervalOf(sub.pendingUpdate?.billingPeriod) || interval;
  const pending = nextItem ? { name: nameOf(nextItem), handle: nextItem.handle || null, price: priceOfItem(nextItem, nextInterval), interval: nextInterval, at: iso(sub.currentBillingCycle?.endTime) || trialEndsAt } : null;
  return { active: true, status: trialEndsAt && Date.parse(trialEndsAt) > nowMs ? 'trialing' : 'active',
    name: nameOf(item), handle: item?.handle || null, listPrice: priceOfItem(item, interval), interval, pending,
    trialEndsAt, periodEnd: iso(sub.currentBillingCycle?.endTime), cancelAtEnd: sub.cancelAtEndOfCycle === true, source, phone: phonePlanOf(sub, meters, { nowMs }),
    // a switch to the phone plan that Shopify starts at the next billing cycle (sub.pendingUpdate)
    phonePending: !!(sub.pendingUpdate?.items || []).some((i) => [meters.number, meters.minute, meters.text].includes(i?.handle)) };
}

// ---------------------------------------------------------------- the app
/**
 * @param {object} o
 * @param {object} o.env
 * @param {string} o.secret                  seals the shop's tokens (the server secret)
 * @param {object} o.state                   { get(shop), put(rec), del(shop), list() }: durable shop records
 * @param {object} o.bots                    the Studio's side (server/trials.mjs shopifyBots)
 * @param {Function} [o.fetch]               fetch (tests: a fake Shopify)
 */
export function createShopify({ env = {}, log = () => {}, now = () => Date.now(), secret = 'knowbot-local-dev', state, questionsState = null, questionsOpts = {}, bots, fetch: fetchImpl = globalThis.fetch,
  storefrontUrl = (host) => `https://${host}`, sleep = (ms, signal) => new Promise((resolve) => { const t = setTimeout(resolve, ms); signal?.addEventListener?.('abort', () => { clearTimeout(t); resolve(); }, { once: true }); }) } = {}) {
  const cfg = shopifyConfigOf(env);
  const adminUrl = (shop, p) => `${cfg.adminBase ? `${cfg.adminBase}/${shop}` : `https://${shop}`}${p}`;

  // ---- per-shop lock (a refresh and an app open never race)
  const locks = new Map();
  function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => {});
    locks.set(key, settled);
    settled.finally(() => { if (locks.get(key) === settled) locks.delete(key); });
    return next;
  }

  // ---- tokens (sealed; never logged)
  const tokensOf = (rec) => { if (!rec?.token) return null; try { return JSON.parse(openKey(rec.token, secret)); } catch { return null; } };
  const sealTokens = (rec, j) => {
    const t = now();
    const tok = { a: String(j.access_token || ''), r: j.refresh_token ? String(j.refresh_token) : null,
      e: Number(j.expires_in) > 0 ? t + Number(j.expires_in) * 1000 : null, re: Number(j.refresh_token_expires_in) > 0 ? t + Number(j.refresh_token_expires_in) * 1000 : null };
    rec.token = sealKey(JSON.stringify(tok), secret);
    if (j.scope != null) rec.scope = String(j.scope).slice(0, 300);
    return tok;
  };
  async function tokenCall(shop, params) {
    let res;
    try {
      res = await fetchImpl(adminUrl(shop, '/admin/oauth/access_token'), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }).toString(), signal: AbortSignal.timeout(15000) });
    } catch (e) { fail(502, 'upstream', `Shopify did not answer the token request (${e.name === 'TimeoutError' ? 'timed out' : 'network'}).`); }
    const text = await res.text();
    let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, ok: res.ok, j };
  }
  /** Token exchange: the ID token for an expiring offline token. */
  async function exchange(rec, idToken) {
    const r = await tokenCall(rec.shop, { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: idToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:id_token', requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token', expiring: '1' });
    if (r.status === 400) fail(401, 'invalid_session', 'Session token rejected by Shopify.', {}, { 'x-shopify-retry-invalid-session-request': '1' });
    if (!r.ok || !r.j?.access_token) fail(502, 'upstream', `Token exchange failed (HTTP ${r.status}).`);
    log(`[shopify] ${rec.shop}: offline token issued (expiring)`);
    return sealTokens(rec, r.j);
  }
  async function refresh(rec, tok) {
    const r = await tokenCall(rec.shop, { grant_type: 'refresh_token', refresh_token: tok.r });
    if (!r.ok || !r.j?.access_token) { log(`[shopify] ${rec.shop}: token refresh failed (HTTP ${r.status})`); return null; }
    log(`[shopify] ${rec.shop}: offline token refreshed`);
    return sealTokens(rec, r.j);
  }
  const fresh = (tok) => !!tok?.a && (!tok.e || tok.e - 60000 > now());
  /** A usable access token for this shop (refreshed when it is about to lapse), else null. Saves a refresh at once. */
  async function accessToken(rec, idToken = null) {
    let tok = tokensOf(rec);
    if (fresh(tok)) return tok.a;
    if (tok?.r && (!tok.re || tok.re > now())) {
      const n = await refresh(rec, tok);
      if (n) { await state.put(rec); return n.a; }
    }
    if (idToken) { tok = await exchange(rec, idToken); await state.put(rec); return tok.a; }
    return null;
  }

  // ---- Admin GraphQL
  async function admin(rec, query, variables = {}, idToken = null, version = cfg.apiVersion) {
    const token = await accessToken(rec, idToken);
    if (!token) fail(409, 'no_token', 'Open the KnowBot app in your Shopify admin again to reconnect it.');
    let res;
    try {
      res = await fetchImpl(adminUrl(rec.shop, `/admin/api/${version}/graphql.json`), { method: 'POST', headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
        body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(20000) });
    } catch (e) { fail(502, 'upstream', `Shopify did not answer (${e.name === 'TimeoutError' ? 'timed out' : 'network'}).`); }
    if (res.status === 401) { rec.token = null; await state.put(rec); fail(409, 'no_token', 'Open the KnowBot app in your Shopify admin again to reconnect it.'); }
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || j.errors) fail(502, 'upstream', `Shopify Admin API error (HTTP ${res.status}).`);
    return j.data;
  }

  /**
   * One Admin GraphQL read for the import, throttle-aware (https://shopify.dev/docs/api/usage/limits#rate-limits): a
   * THROTTLED answer waits until the bucket has the query's cost again (extensions.cost.throttleStatus: restoreRate per
   * second), up to 6 tries; an answer that leaves the bucket below the last query's cost waits before the next one.
   * Each try runs under the shop's lock with its record read fresh (a token refresh is never raced). ACCESS_DENIED (a
   * scope the shop has not granted) → AdminImportError access_denied.
   */
  async function gql(shop, query, variables = {}, { signal } = {}) {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new AdminImportError('aborted', 'aborted');
      const j = await withLock(shop, async () => {
        const rec = await state.get(shop);
        if (!rec || rec.uninstalledAt) throw new AdminImportError('no_shop', 'The app is not installed on this store.');
        const token = await accessToken(rec);
        if (!token) throw new AdminImportError('no_token', 'Open the KnowBot app in your Shopify admin again to reconnect it.');
        let res;
        try {
          res = await fetchImpl(adminUrl(shop, `/admin/api/${cfg.apiVersion}/graphql.json`), { method: 'POST', headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
            body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) });
        } catch (e) { throw new AdminImportError('upstream', `Shopify did not answer (${e.name === 'TimeoutError' ? 'timed out' : 'network'}).`); }
        if (res.status === 401) { rec.token = null; await state.put(rec); throw new AdminImportError('no_token', 'Open the KnowBot app in your Shopify admin again to reconnect it.'); }
        if (res.status === 429 || res.status >= 500) return { retry: true, status: res.status, wait: Math.min(10000, (Number(res.headers.get('retry-after')) || 1) * 1000) };
        const body = await res.json().catch(() => null);
        if (!res.ok || !body) throw new AdminImportError('upstream', `Shopify Admin API error (HTTP ${res.status}).`);
        return body;
      });
      const cost = j?.extensions?.cost, ts = cost?.throttleStatus;
      const errs = Array.isArray(j?.errors) ? j.errors : j?.errors ? [{ message: String(j.errors) }] : [];
      const throttled = j?.retry || errs.some((e) => e?.extensions?.code === 'THROTTLED');
      if (throttled) {
        if (attempt >= 5) throw new AdminImportError('upstream', 'Shopify is busy. Try again in a minute.');
        const need = Number(cost?.requestedQueryCost) || 50, have = Number(ts?.currentlyAvailable) || 0, rate = Number(ts?.restoreRate) || 50;
        const wait = j?.retry ? j.wait : Math.min(10000, Math.max(100, Math.ceil(((need - have) / rate) * 1000)));
        log(`[shopify] ${shop}: throttled, waiting ${wait} ms`);
        await sleep(wait, signal);
        continue;
      }
      if (errs.some((e) => e?.extensions?.code === 'ACCESS_DENIED' || /access denied/i.test(String(e?.message || '')))) throw new AdminImportError('access_denied', 'The app has not been granted the access this needs.');
      if (errs.length) throw new AdminImportError('upstream', `Shopify Admin API error: ${String(errs[0]?.message || '').slice(0, 160)}`);
      // the bucket is low: let it refill to this query's cost before the next one
      if (ts && Number(ts.currentlyAvailable) < Number(cost.requestedQueryCost || 0) && Number(ts.restoreRate) > 0) {
        await sleep(Math.min(10000, Math.ceil(((Number(cost.requestedQueryCost) - Number(ts.currentlyAvailable)) / Number(ts.restoreRate)) * 1000)), signal);
      }
      return j.data;
    }
  }

  /** The import reads from the Admin API when the shop granted every scope the ticked kinds need (else the storefront). */
  function adminCovers(rec, kinds) {
    const allowed = new Set(kindsAllowed(rec?.scope));
    return ADMIN_KINDS.filter((k) => !kinds || kinds.includes(k)).every((k) => allowed.has(k));
  }
  const sourceFor = (rec, kinds) => (adminCovers(rec, kinds) ? { type: 'shopify-admin', shop: rec.shop } : null);
  /**
   * The bot's import reader for this shop (trials.mjs runs it as the website import job: importStore's contract). It
   * reads the Admin API; a scope the shop never granted (an install from before the read scopes) falls back to the
   * storefront import (`fallback`, importStore) before anything is written, and says so on the shop's record.
   */
  function adminReader(shop, { fallback }) {
    return async (url, opts = {}) => {
      const rec = await state.get(shop);
      if (!rec || rec.uninstalledAt) throw Object.assign(new Error('The app is not installed on this store.'), { code: 'upstream' });
      const base = storefrontUrl(rec.storefront || rec.shop);
      const citeBase = `https://${rec.storefront || rec.shop}`;
      let wrote = false;
      const onFiles = opts.onFiles ? async (b) => { wrote = true; return opts.onFiles(b); } : null;
      const note = async (via) => withLock(shop, async () => { const r = await state.get(shop); if (r && r.importVia !== via) { r.importVia = via; await state.put(r); } });
      try {
        const r = await importShopifyAdmin({ gql: (q, v) => gql(shop, q, v, { signal: opts.signal }), base: citeBase, name: rec.name || null, currency: rec.currency || null,
          scope: rec.scope, kinds: opts.kinds ? [...opts.kinds] : null, signal: opts.signal, onEvent: opts.onEvent, onFiles, remainingBytes: opts.remainingBytes ?? Infinity,
          skip: opts.skip || null, batchFiles: opts.batchFiles || 40 });
        await note('admin').catch(() => {});
        return r;
      } catch (e) {
        if (e?.code !== 'access_denied' || wrote || typeof fallback !== 'function') throw e;
        log(`[shopify] ${shop}: Admin API read refused (scope missing); importing from the storefront instead`);
        await note('storefront').catch(() => {});
        return fallback(base, opts);
      }
    };
  }

  // ---- the store's password (private until the store opens)
  // https://shopify.dev/docs/api/admin-graphql/2026-10/queries/onlineStore: onlineStore.passwordProtection.enabled
  const PRIVATE_TTL = 5 * 60000;
  async function readPassword(rec) {
    try {
      const d = await admin(rec, '{ onlineStore { passwordProtection { enabled } } }');
      const v = d?.onlineStore?.passwordProtection?.enabled;
      return typeof v === 'boolean' ? v : null;
    } catch (e) { log(`[shopify] ${rec.shop}: password check failed: ${e.message}`); return null; }
  }
  /**
   * The store's password state on record (rec.private {on, at}) and on its bot (flags.shopify.private): read from the
   * Admin API when older than 5 minutes (or forced). A failed read keeps what is on record; with nothing on record the
   * storefront is checked once instead (its home page goes to /password).
   */
  async function checkPrivate(rec, { force = false } = {}) {
    const p = rec.private;
    if (!force && p?.at && now() - Date.parse(p.at) < PRIVATE_TTL) return !!p.on;
    let on = await readPassword(rec);
    if (on == null) on = p ? !!p.on : await bots.locked(storefrontUrl(rec.storefront || rec.shop)).catch(() => false);
    rec.private = { on: !!on, at: new Date(now()).toISOString() };
    if (!p || !!p.on !== rec.private.on) log(`[shopify] ${rec.shop}: storefront ${rec.private.on ? 'has a password: the bot stays private' : 'is open: the bot is live'}`);
    if (rec.botId) await bots.setPrivate(rec.botId, rec.private).catch((e) => log(`[shopify] ${rec.shop}: password state not applied to its bot: ${e.message}`));
    return rec.private.on;
  }
  const privateRuns = new Map(); // shop -> { at, promise }
  /** Reads the store's password again now (a request for a private bot whose state is stale, the 5-minute sweep). → on */
  function refreshPrivate(shop) {
    const r = privateRuns.get(shop);
    if (r && (r.promise || now() - r.at < 60000)) return r.promise || Promise.resolve(r.on);
    const promise = withLock(shop, async () => {
      const rec = await state.get(shop);
      if (!rec || rec.uninstalledAt || !rec.botId) return false;
      const on = await checkPrivate(rec, { force: true });
      await state.put(rec);
      return on;
    }).then((on) => { privateRuns.set(shop, { at: now(), on }); return on; }, (e) => { privateRuns.set(shop, { at: now(), on: null }); throw e; });
    privateRuns.set(shop, { at: now(), promise });
    return promise;
  }
  /** Every linked shop whose store still has its password: read again (the store opening makes its bot live). */
  async function privateSweep() {
    if (!cfg.on || typeof state.list !== 'function') return { checked: 0, opened: 0 };
    let n = 0, opened = 0;
    for (const shop of await state.list().catch(() => [])) {
      try {
        const rec = await state.get(shop);
        if (!rec?.botId || rec.uninstalledAt || !rec.private?.on) continue;
        n++;
        if (!(await refreshPrivate(shop))) opened++;
      } catch (e) { log(`[shopify] password sweep ${shop}: ${e.message}`); }
    }
    return { checked: n, opened };
  }

  // ---- the plan (Partner API activeSubscription; Admin API fallback)
  const partnerOn = () => !!(cfg.partner.orgId && cfg.partner.token && cfg.partner.appGid);
  async function readPlan(rec) {
    // what each source reported, kept on the shop and shown under "Choose a plan" (for support): no ids or secrets
    const diag = [];
    const done = (p) => { rec.planCheck = { at: new Date(now()).toISOString(), text: diag.join(' · ').slice(0, 400) }; return p; };
    if (!partnerOn()) diag.push(`Partner API off (${['orgId', 'token', 'appGid'].filter((k) => !cfg.partner[k]).join(', ')} missing)`);
    else if (!rec.shopId) diag.push('Partner API skipped (no shop id)');
    if (partnerOn() && rec.shopId) {
      try {
        const PRICE = 'price { __typename ... on FlatRatePrice { amount currency } ... on TieredPrice { tiers { upTo amountPerUnit amount } } }';
        const q = `query ($appId: ID!, $shopId: ID!) { activeSubscription(appId: $appId, shopId: $shopId) { billingPeriod cancelAtEndOfCycle trialEndsAt currentBillingCycle { startTime endTime } items { handle description ${PRICE} } pendingUpdate { billingPeriod items { handle description ${PRICE} } } } }`;
        const res = await fetchImpl(`${cfg.partner.base}/${encodeURIComponent(cfg.partner.orgId)}/api/${PARTNER_API_VERSION}/graphql.json`, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-shopify-access-token': cfg.partner.token }, body: JSON.stringify({ query: q, variables: { appId: cfg.partner.appGid, shopId: rec.shopId } }),
          signal: AbortSignal.timeout(15000) });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j || j.errors) throw new Error(`HTTP ${res.status}${j?.errors ? `: ${String(j.errors.map?.((x) => x?.message).join('; ') || JSON.stringify(j.errors)).slice(0, 160)}` : ''}`);
        const sub = j.data?.activeSubscription || null;
        const p = planStateOf(sub, { nowMs: now(), source: 'partner', meters: cfg.meters });
        // what Shopify reports, logged when it changes: which plan items (and meters) the shop has, and any switch it has scheduled
        const seen = `${(sub?.items || []).map((i) => i?.handle || '?').join(',') || '-'} | pending ${(sub?.pendingUpdate?.items || []).map((i) => i?.handle || '?').join(',') || '-'} | trial ${sub?.trialEndsAt || '-'} | cycle ${sub?.currentBillingCycle?.startTime || '-'}..${sub?.currentBillingCycle?.endTime || '-'}`;
        if (rec.planSeen !== seen) { log(`[shopify] ${rec.shop}: subscription items ${seen}`); rec.planSeen = seen; }
        diag.push(sub ? `Partner API: ${seen}` : 'Partner API: no subscription');
        if (p.active) {
          // the Admin API names the plan as the merchant chose it on Shopify's plan page; while a change waits for the next
          // billing cycle it already shows the NEW plan (the Partner API keeps the one billed now)
          const a = await readAdminActive(rec);
          if (p.pending) { if (a?.name) p.pending.name = a.name; }
          else if (a?.name) p.name = a.name;
          // the price Shopify bills: the plan's contract price, else what the Admin API shows
          p.price = p.listPrice || a?.price || null;
          delete p.listPrice;
          diag.push(`Admin API: ${a ? `${a.name || '?'}${a.test ? ' (test)' : ''}` : 'no subscription'}`);
          return done(p);
        }
        // no managed pricing contract seen for the shop: a plan the Admin API shows still counts (a subscription from
        // before App Pricing, or one the Partner API does not report yet), so a merchant who chose a plan is never sent back
      } catch (e) { diag.push(`Partner API failed: ${e.message}`); log(`[shopify] ${rec.shop}: Partner API plan read failed (${e.message}); reading the Admin API`); }
    }
    let d;
    try { d = await admin(rec, `{ currentAppInstallation { activeSubscriptions { id name status trialDays createdAt currentPeriodEnd test ${ADMIN_PLAN_FIELDS} } } }`); }
    catch (e) { diag.push(`Admin API failed: ${String(e.message).slice(0, 160)}`); done(null); throw e; }
    const subs = d?.currentAppInstallation?.activeSubscriptions || [];
    diag.push(`Admin API: ${subs.length ? subs.map((x) => `${x.name || '?'} (${x.status || '?'}${x.test ? ', test' : ''})`).join(', ') : 'no subscription'}`);
    const sub = subs.find((s) => String(s.status).toUpperCase() === 'ACTIVE') || null;
    const p = planStateOf(sub, { nowMs: now(), source: 'admin' });
    if (p.active) p.price = priceOf(sub);
    return done(p);
  }
  /** The recurring price of the shop's active subscription, as Shopify bills it: { amount, currency, interval } or null. */
  const PRICE_FIELDS = 'lineItems { plan { pricingDetails { __typename ... on AppRecurringPricing { interval price { amount currencyCode } } } } }';
  const ADMIN_PLAN_FIELDS = 'lineItems { plan { pricingDetails { __typename ... on AppRecurringPricing { interval price { amount currencyCode } } ... on AppUsagePricing { terms } } } }';
  function priceOf(sub) {
    for (const li of sub?.lineItems || []) {
      const pd = li?.plan?.pricingDetails;
      const amount = Number(pd?.price?.amount);
      if (pd?.__typename === 'AppRecurringPricing' && Number.isFinite(amount)) {
        return { amount, currency: /^[A-Z]{3}$/.test(String(pd.price.currencyCode || '')) ? pd.price.currencyCode : 'USD', interval: String(pd.interval || '').toUpperCase() === 'ANNUAL' ? 'year' : 'month' };
      }
    }
    return null;
  }
  /** The Admin API's active subscription: { name, price, test } or null (none, or the read failed). */
  async function readAdminActive(rec) {
    try {
      const d = await admin(rec, `{ currentAppInstallation { activeSubscriptions { name status test ${PRICE_FIELDS} } } }`);
      const sub = (d?.currentAppInstallation?.activeSubscriptions || []).find((s) => String(s.status).toUpperCase() === 'ACTIVE');
      return sub ? { name: sub.name ? String(sub.name).slice(0, 80) : null, price: priceOf(sub), test: !!sub.test } : null;
    } catch (e) { log(`[shopify] ${rec.shop}: Admin API plan not read: ${e.message}`); return null; }
  }
  /** Reads the plan and records it (on the shop and its bot). A failed read keeps the last known plan. */
  async function checkPlan(rec) {
    let plan;
    try { plan = await readPlan(rec); } catch (e) { log(`[shopify] ${rec.shop}: plan check failed: ${e.message}`); return rec.plan || null; }
    if (!plan) return rec.plan || null;
    const was = rec.plan;
    rec.plan = { ...plan, checkedAt: new Date(now()).toISOString(), ...(plan.active ? { lastActiveAt: new Date(now()).toISOString() } : { lastActiveAt: was?.lastActiveAt || null }) };
    if (!was || was.status !== plan.status || was.name !== plan.name || was.pending?.name !== plan.pending?.name) log(`[shopify] ${rec.shop}: plan ${plan.status}${plan.name ? ` (${plan.name})` : ''}${plan.pending ? `, changing to ${plan.pending.name || '?'} on ${plan.pending.at || '?'}` : ''}`);
    if (rec.botId) await bots.applyPlan(rec.botId, rec.plan, { shop: rec.shop, shopId: rec.shopId || null, planUrl: planPageUrl(rec.shop, cfg.appHandle) }).catch((e) => log(`[shopify] ${rec.shop}: plan not applied to its bot: ${e.message}`));
    return rec.plan;
  }

  // ---- shop details, metafields, pixel
  async function shopDetails(rec, idToken) {
    const d = await admin(rec, '{ shop { id name myshopifyDomain currencyCode primaryDomain { host } } }', {}, idToken);
    const s = d?.shop || {};
    if (/^[A-Z]{3}$/.test(String(s.currencyCode || ''))) rec.currency = s.currencyCode;
    rec.shopId = s.id || rec.shopId || null;
    rec.name = s.name ? String(s.name).slice(0, 120) : rec.name || null;
    rec.storefront = normalizeDomain(s.primaryDomain?.host) || rec.storefront || rec.shop;
  }
  /** The theme app embed reads these (Liquid: app.metafields.knowbot.bot_id / api_base). */
  async function writeMetafields(rec) {
    const d = await admin(rec, '{ currentAppInstallation { id } }');
    const ownerId = d?.currentAppInstallation?.id;
    if (!ownerId) fail(502, 'upstream', 'Shopify did not return the app installation.');
    const m = await admin(rec, 'mutation ($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { key } userErrors { field message } } }', { m: [
      { ownerId, namespace: METAFIELD_NS, key: 'bot_id', type: 'single_line_text_field', value: rec.botId },
      { ownerId, namespace: METAFIELD_NS, key: 'api_base', type: 'single_line_text_field', value: cfg.apiBase },
      // printed by the theme embed only inside the theme editor (request.design_mode): lets the merchant's preview use
      // the bot while the store's password keeps it private to everyone else (server/devapi.mjs resolveTarget)
      ...(bots.previewKey ? [{ ownerId, namespace: METAFIELD_NS, key: 'preview_key', type: 'single_line_text_field', value: bots.previewKey(rec.botId) }] : []),
    ] });
    const errs = m?.metafieldsSet?.userErrors || [];
    if (errs.length) fail(502, 'upstream', `Shopify refused the app settings: ${String(errs[0].message).slice(0, 120)}`);
    rec.metafieldAt = new Date(now()).toISOString();
    rec.metafieldBot = rec.botId;
    rec.metafieldPreview = bots.previewKey ? bots.previewKey(rec.botId) : null;
    rec.metafieldError = null;
  }
  /**
   * The theme embed prints nothing without the bot id in the app's metafield, so a failed write must not stay silent:
   * on the app home's status (at most every 10 minutes per shop, or at once when the bot changed or the last write
   * failed) read the value back and write it again when it is missing or names another bot. A failure is kept on the
   * record and shown on the app home.
   */
  const metaChecked = new Map();
  async function ensureMetafields(rec, { force = false } = {}) {
    if (!rec.botId) return;
    const last = metaChecked.get(rec.shop) || 0;
    const due = force || rec.metafieldError || rec.metafieldBot !== rec.botId || now() - last > 600000;
    if (!due) return;
    metaChecked.set(rec.shop, now());
    try {
      const d = await admin(rec, '{ currentAppInstallation { id metafield(namespace: "' + METAFIELD_NS + '", key: "bot_id") { value } preview: metafield(namespace: "' + METAFIELD_NS + '", key: "preview_key") { value } } }');
      const inst = d?.currentAppInstallation;
      const previewRight = !bots.previewKey || inst?.preview?.value === bots.previewKey(rec.botId);
      if (inst?.metafield?.value === rec.botId && previewRight && !rec.metafieldError) { rec.metafieldBot = rec.botId; rec.metafieldPreview = inst?.preview?.value || null; return; }
      await writeMetafields(rec);
      log(`[shopify] ${rec.shop}: app settings for the theme embed written again`);
    } catch (e) {
      rec.metafieldError = String(e.message || e).slice(0, 200);
      log(`[shopify] ${rec.shop}: metafields: ${rec.metafieldError}`);
    }
    await state.put(rec);
  }
  /** The web pixel (sale tracking on Shopify's checkout): created once, updated when the bot changes. */
  async function connectPixel(rec) {
    const settings = JSON.stringify({ botId: rec.botId, apiBase: cfg.apiBase });
    const c = await admin(rec, 'mutation ($s: JSON!) { webPixelCreate(webPixel: { settings: $s }) { webPixel { id } userErrors { code field message } } }', { s: settings });
    let id = c?.webPixelCreate?.webPixel?.id || null;
    const errs = c?.webPixelCreate?.userErrors || [];
    if (!id && errs.some((e) => e.code === 'TAKEN')) {
      const q = await admin(rec, '{ webPixel { id } }');
      id = q?.webPixel?.id || null;
      if (id) {
        const u = await admin(rec, 'mutation ($id: ID!, $s: JSON!) { webPixelUpdate(id: $id, webPixel: { settings: $s }) { webPixel { id } userErrors { code message } } }', { id, s: settings });
        if (u?.webPixelUpdate?.userErrors?.length) id = null;
      }
    }
    if (!id) { log(`[shopify] ${rec.shop}: pixel not connected (${errs.map((e) => e.code || e.message).join(', ') || 'no id'})`); return false; }
    rec.pixelId = id; rec.pixelBot = rec.botId;
    return true;
  }

  // ---- the status the app home shows
  async function statusOf(rec) {
    const info = rec.botId ? await bots.info(rec.botId).catch(() => null) : null;
    const hosts = [rec.storefront, rec.shop].filter(Boolean);
    const seen = info?.seenHost && hosts.includes(String(info.seenHost).toLowerCase()) ? info.seenHost : null;
    return {
      shop: rec.shop, name: rec.name || null, storefront: rec.storefront || rec.shop,
      // leads go to the store's Customers once the merchant has approved the customer scopes (leadToCustomer)
      leadsToCustomers: String(rec.scope || '').split(',').map((x) => x.trim()).includes('write_customers'),
      plan: rec.plan ? { active: !!rec.plan.active, status: rec.plan.status, name: rec.plan.name, trialEndsAt: rec.plan.trialEndsAt, periodEnd: rec.plan.periodEnd, cancelAtEnd: !!rec.plan.cancelAtEnd, price: rec.plan.price || null, interval: rec.plan.interval || null,
        pending: rec.plan.pending ? { name: rec.plan.pending.name || null, price: rec.plan.pending.price || null, interval: rec.plan.pending.interval || null, at: rec.plan.pending.at || null } : null } : { active: false, status: 'none' },
      offer: cfg.offer,
      planUrl: planPageUrl(rec.shop, cfg.appHandle),
      // what Shopify reported at the last plan check, shown only while no plan is seen (for support)
      planCheck: rec.plan?.active ? null : rec.planCheck?.text || null,
      bot: info ? { id: rec.botId, name: info.name, launched: !!info.launched, products: info.products || 0, paused: !!info.paused } : null,
      embed: { on: !!seen, seenOn: seen, editorUrl: themeEditorUrl(rec.shop, cfg), linked: !!(rec.metafieldBot === rec.botId && !rec.metafieldError), linkError: rec.metafieldError ? 'KnowBot could not save its settings to your store, so the theme embed has nothing to show yet. It tries again each time you open this page.' : null },
      // Online Store > Preferences, where a development store's storefront password is turned off
      prefsUrl: `https://admin.shopify.com/store/${encodeURIComponent(storeHandleOf(rec.shop))}/online_store/preferences`,
      pixel: { connected: !!(rec.pixelId && rec.pixelBot === rec.botId) },
      // the bot's KnowBot number, billed on the "KnowBot + Phone" plan (server/numbers.mjs shopifyInfo): null when numbers are off
      phone: info?.number || null,
      // the storefront password: while it is on, the bot answers only here (Try your bot), never on the store
      live: { private: !!rec.private?.on, checkedAt: rec.private?.at || null },
    };
  }

  // ---- routes
  const ID_RE = /^[\w.-]{20,4000}$/;
  const bearer = (req) => { const a = String(req.headers.authorization || ''); return a.startsWith('Bearer ') ? a.slice(7).trim() : ''; };
  function authed(req) {
    if (!cfg.on) fail(503, 'shopify_off', 'The Shopify app is not configured on this server.');
    const token = bearer(req);
    if (!ID_RE.test(token)) fail(401, 'invalid_session', 'A Shopify session token is required.', {}, { 'x-shopify-retry-invalid-session-request': '1' });
    return { ...verifySessionToken(token, { clientId: cfg.clientId, clientSecret: cfg.clientSecret, nowMs: now() }), token };
  }
  async function recordFor(shop) {
    const rec = (await state.get(shop)) || { v: 1, shop, installedAt: new Date(now()).toISOString() };
    if (rec.uninstalledAt) { // installed again: a fresh grant, the bot is linked again only through Build
      rec.installedAt = new Date(now()).toISOString(); delete rec.uninstalledAt; rec.token = null; rec.pixelId = null; rec.metafieldAt = null; rec.plan = null;
    }
    return rec;
  }
  async function session(req) {
    const a = authed(req);
    return withLock(a.shop, async () => {
      const rec = await recordFor(a.shop);
      await accessToken(rec, a.token);
      if (!rec.shopId || !rec.storefront) await shopDetails(rec, a.token);
      await checkPlan(rec);
      // Each app home load checks what the store holds instead of trusting this record: an uninstall whose webhook
      // never arrived (the container asleep or being replaced) leaves the record saying the app's metafields and
      // pixel are there after a reinstall, when Shopify removed both. Without them the theme embed prints nothing.
      if (rec.botId) {
        await ensureMetafields(rec, { force: true });
        if (rec.plan?.active) { try { await connectPixel(rec); } catch (e) { log(`[shopify] ${rec.shop}: pixel: ${e.message}`); } }
      }
      await checkPrivate(rec, { force: true });
      privateRuns.set(rec.shop, { at: now(), on: !!rec.private?.on });
      await state.put(rec);
      return statusOf(rec);
    });
  }
  const buildHits = new Map();
  async function build(req, body = {}) {
    const a = authed(req);
    const kinds = kindsOfTypes(body?.types ?? null);
    const hits = (buildHits.get(a.shop) || []).filter((t) => now() - t < 3600000);
    if (hits.length >= 6) fail(429, 'rate_limited', 'Too many tries. Try again in an hour.');
    buildHits.set(a.shop, [...hits, now()]);
    return withLock(a.shop, async () => {
      const rec = await recordFor(a.shop);
      await accessToken(rec, a.token);
      if (!rec.shopId || !rec.storefront) await shopDetails(rec, a.token);
      await checkPlan(rec);
      if (!rec.plan?.active) fail(402, 'plan_required', 'Choose a plan first.', { planUrl: planPageUrl(rec.shop, cfg.appHandle) });
      // "By building your bot you agree to the data processing terms" (the Build card): when, which version, by whom
      if (rec.terms?.version !== TERMS_VERSION) rec.terms = { version: TERMS_VERSION, at: new Date(now()).toISOString(), by: String(a.sub || '') || null };
      let created = false;
      if (!rec.botId || !(await bots.exists(rec.botId))) {
        // a bot this shop had before (the app was reinstalled) is linked again, never duplicated
        const again = rec.lastBotId && (await bots.exists(rec.lastBotId)) ? rec.lastBotId : null;
        // private from the start while the store has its password (read before the import begins)
        await checkPrivate(rec, { force: true });
        // on record before the import starts: it reads this record (the primary domain it cites, the store's currency)
        await state.put(rec);
        rec.botId = again || await bots.create({ shop: rec.shop, url: storefrontUrl(rec.storefront || rec.shop), name: rec.name || null, kinds, source: sourceFor(rec, kinds), private: rec.private });
        if (!again) rec.types = body?.types ?? null;
        created = !again;
        rec.linkedAt = new Date(now()).toISOString();
      }
      rec.lastBotId = rec.botId;
      await bots.link(rec.botId, { shop: rec.shop, storefront: rec.storefront || rec.shop, name: rec.name || null });
      await checkPrivate(rec, { force: !rec.private });
      if (rec.private) await bots.setPrivate(rec.botId, rec.private).catch(() => {});
      await bots.applyPlan(rec.botId, rec.plan, { shop: rec.shop, shopId: rec.shopId || null, planUrl: planPageUrl(rec.shop, cfg.appHandle) });
      await state.put(rec); // the link is on record before the slower Shopify writes
      try { await writeMetafields(rec); } catch (e) { rec.metafieldError = String(e.message || e).slice(0, 200); log(`[shopify] ${rec.shop}: metafields: ${e.message}`); }
      try { if (await connectPixel(rec)) await bots.link(rec.botId, { pixel: true }); } catch (e) { log(`[shopify] ${rec.shop}: pixel: ${e.message}`); }
      await state.put(rec);
      log(`[shopify] ${rec.shop}: bot ${rec.botId} ${created ? 'built and linked' : 'linked'}`);
      return { ...(await statusOf(rec)), created, studioUrl: await bots.studioLink(rec.botId) };
    });
  }
  // ---- the app home's import flow: what will be read (plan), then the live import (status)
  const hits = new Map();
  /** A sliding-window limit per key (the shop): n calls per windowMs, else 429. */
  function limitHit(key, n, windowMs, message = 'Too many tries. Try again in a minute.') {
    const t = now();
    const list = (hits.get(key) || []).filter((x) => t - x < windowMs);
    if (list.length >= n) fail(429, 'rate_limited', message);
    list.push(t); hits.set(key, list);
    if (hits.size > 5000) for (const k of [...hits.keys()].slice(0, 1000)) hits.delete(k);
  }
  // ---- "Check your bot against the questions shoppers ask most" (server/shopifyqs.mjs)
  const memQs = new Map();
  const questions = createQuestionsCheck({ state: questionsState || { get: async (k) => memQs.get(k) || null, put: async (d) => { memQs.set(d.shop, JSON.parse(JSON.stringify(d))); }, del: async (k) => { memQs.delete(k); }, list: async () => [...memQs.keys()] },
    bots, fail, now, log, opts: questionsOpts });
  /** The Studio's own errors (a quota, a KnowDrive sign-in to reconnect) keep their status and code on these routes. */
  const asShopify = (e) => { if (!(e instanceof ShopifyError) && e?.code && Number(e?.status) >= 400 && Number(e?.status) < 500) throw new ShopifyError(e.status, e.code, e.message, e.extra || {}); throw e; };
  async function botOf(a) {
    const rec = await state.get(a.shop);
    if (!rec?.botId || rec.uninstalledAt || !(await bots.exists(rec.botId))) fail(404, 'no_bot', 'Build your bot first.');
    return rec;
  }
  /**
   * /api/shopify/questions*: the onboarding check, per shop (the ID token names the shop; no other shop's review can be
   * read or written). Limits per shop: reads 120 a minute; setup 30 a minute; runs 6 a day (and the check's own daily
   * budget of questions and drafts); item actions 60 a minute; bulk actions 10 a minute; undo 30 a minute.
   */
  async function questionsRoute(req, m, rest, url, bodyOf) {
    const a = authed(req);
    const rec = await botOf(a);
    const by = a.sub ? `user ${a.sub}` : 'store owner';
    try {
      if (!rest && m === 'GET') { limitHit(`qs ${a.shop}`, 120, 60000); return await questions.get(a.shop, { brief: url.searchParams.get('brief') === '1', botId: rec.botId, store: rec.name || null }); }
      if (rest === 'setup' && m === 'PUT') { limitHit(`qsset ${a.shop}`, 30, 60000); return await questions.setup(a.shop, await bodyOf(req)); }
      if (rest === 'run' && m === 'POST') { limitHit(`qsrun ${a.shop}`, 6, 60000); return await questions.start(a.shop, rec.botId, { by, store: rec.name || null }); }
      if (rest === 'run' && m === 'DELETE') { limitHit(`qsrun ${a.shop}`, 6, 60000); return await questions.cancel(a.shop); }
      if (rest === 'item' && m === 'POST') { limitHit(`qsitem ${a.shop}`, 60, 60000, 'Too many changes at once. Try again in a minute.'); return await questions.act(a.shop, rec.botId, await bodyOf(req), by); }
      if (rest === 'bulk' && m === 'POST') { limitHit(`qsbulk ${a.shop}`, 10, 60000); return await questions.bulk(a.shop, rec.botId, await bodyOf(req), by); }
      if (rest === 'undo' && m === 'POST') { limitHit(`qsundo ${a.shop}`, 30, 60000); return await questions.undo(a.shop, rec.botId, by); }
    } catch (e) { asShopify(e); }
    fail(404, 'not_found', 'no such endpoint');
  }

  // ---- "Chat appearance": the chat's title, subtitle, greeting, colours and logo (server/look.mjs, stored with the bot)
  /** A granted scope (a write scope implies its read). */
  const hasScope = (rec, s) => String(rec?.scope || '').split(',').map((x) => x.trim()).some((x) => x === s || x === s.replace(/^read_/, 'write_'));
  const BRAND_SCOPE = 'read_brand';
  // https://shopify.dev/docs/api/admin-graphql/unstable/objects/BrandingBrand (read_brand): color.primary/secondary
  // [{background, foreground}] as hex strings; logo(assetType: SQUARE_LOGO | DEFAULT_LOGO) { originalSrc }
  const BRAND_Q = '{ shop { brand { color { primary { background foreground } secondary { background foreground } } squareLogo: logo(assetType: SQUARE_LOGO) { originalSrc } logo(assetType: DEFAULT_LOGO) { originalSrc } } } }';
  const BRAND_IMG_MAX = 2 * 1024 * 1024;
  /** Only Shopify's own CDN (and, in tests, the fake's address) is ever fetched for a brand logo. */
  function brandImageUrl(raw) {
    let u;
    try { u = new URL(String(raw || '')); } catch { return null; }
    if (u.protocol === 'https:' && u.hostname === 'cdn.shopify.com' && !u.username && !u.password && (!u.port || u.port === '443')) return u.href;
    if (cfg.adminBase) { try { if (u.origin === new URL(cfg.adminBase).origin) return u.href; } catch { /* not the fake */ } }
    return null;
  }
  const IMG_MAGIC = [['image/png', (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47], ['image/jpeg', (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
    ['image/webp', (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP']];
  /**
   * The brand logo's bytes from Shopify's CDN → a data URL for the app home to fit and upload (it is never stored as it
   * is). PNG, JPEG or WebP by their bytes; an SVG only when it has no script, foreign object, event handler or external
   * reference (the app turns it into a PNG before it is saved). → { logo } or { skipped: why }.
   */
  async function brandLogo(src) {
    const url = brandImageUrl(src);
    if (!url) return { skipped: 'host' };
    let res;
    try { res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(10000) }); } catch { return { skipped: 'unreachable' }; }
    if (!res.ok) return { skipped: 'unreachable' };
    if (Number(res.headers.get('content-length')) > BRAND_IMG_MAX) return { skipped: 'too_large' };
    const b = Buffer.from(await res.arrayBuffer());
    if (!b.length || b.length > BRAND_IMG_MAX) return { skipped: 'too_large' };
    const kind = IMG_MAGIC.find(([, ok]) => ok(b))?.[0];
    if (kind) return { logo: `data:${kind};base64,${b.toString('base64')}` };
    const text = b.toString('utf8');
    if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) {
      if (/<script|<foreignObject|\son[a-z]+\s*=|javascript:|<iframe|<object|<embed|xlink:href\s*=\s*["']?(?!#)|<!ENTITY/i.test(text)) return { skipped: 'unsafe_svg' };
      return { logo: `data:image/svg+xml;base64,${b.toString('base64')}` };
    }
    return { skipped: 'not_an_image' };
  }
  /**
   * POST /api/shopify/look/brand: the store's brand settings in Shopify (colours and logo), to fill the editor. Nothing
   * is saved. Needs the read_brand access scope, which the app does not ask for today: without it → { available:false }
   * and nothing is read. → { available, found, accent, header, logo (data URL) | null, logoSkipped? }
   */
  async function readBrand(rec) {
    if (!hasScope(rec, BRAND_SCOPE)) return { available: false, reason: 'scope', found: false, accent: null, header: null, logo: null };
    let d;
    try { d = await withLock(rec.shop, async () => { const r = await state.get(rec.shop); return admin(r || rec, BRAND_Q, {}, null, cfg.brandApiVersion); }); }
    catch (e) { log(`[shopify] ${rec.shop}: brand not read: ${e.message}`); return { available: false, reason: 'unreadable', found: false, accent: null, header: null, logo: null }; }
    const b = d?.shop?.brand || null;
    const first = (list) => (Array.isArray(list) ? list : []).map((g) => normHex(g?.background)).find(Boolean) || null;
    const accent = first(b?.color?.primary);
    const header = first(b?.color?.secondary);
    const src = b?.squareLogo?.originalSrc || b?.logo?.originalSrc || null;
    const lg = src ? await brandLogo(src) : { skipped: 'none' };
    return { available: true, found: !!(accent || header || lg.logo), accent, header, logo: lg.logo || null, ...(lg.skipped && lg.skipped !== 'none' ? { logoSkipped: lg.skipped } : {}) };
  }
  /**
   * /api/shopify/look*: the chat's look for the caller's own shop and its bot (the ID token names the shop; no other
   * shop's look can be read or written). GET reads it; PUT saves the text and colours ({title, subtitle, greeting,
   * accent, header, launcherLogo} or {reset:true}); POST look/logo {logo: data URL} saves the logo; DELETE look/logo
   * removes it; POST look/brand reads the store's brand settings. Limits per shop: reads 120 a minute, saves 30 a minute,
   * logo uploads and removals 10 a minute, brand reads 6 a minute.
   */
  async function lookRoute(req, m, rest, bodyOf, logoBodyOf) {
    const a = authed(req);
    const rec = await botOf(a);
    const store = rec.name || rec.storefront || rec.shop;
    const out = (v) => ({ ...v, brand: { available: hasScope(rec, BRAND_SCOPE) } });
    const save = (body) => bots.saveLook(rec.botId, body, { store });
    try {
      if (!rest && m === 'GET') { limitHit(`look ${a.shop}`, 120, 60000); return out(await bots.look(rec.botId, { store })); }
      if (!rest && m === 'PUT') {
        limitHit(`lookset ${a.shop}`, 30, 60000, 'Too many saves at once. Try again in a minute.');
        const body = await bodyOf(req);
        if (body && typeof body === 'object' && 'logo' in body) fail(400, 'bad_request', 'logo: upload the logo on its own (POST look/logo)', { field: 'logo' });
        return out(await save(body));
      }
      if (rest === 'logo' && m === 'POST') {
        limitHit(`looklogo ${a.shop}`, 10, 60000, 'Too many uploads at once. Try again in a minute.');
        const body = await logoBodyOf(req);
        if (typeof body?.logo !== 'string' || !body.logo) fail(400, 'bad_request', 'logo: must be an image data URL', { field: 'logo' });
        return out(await save({ logo: body.logo }));
      }
      if (rest === 'logo' && m === 'DELETE') { limitHit(`looklogo ${a.shop}`, 10, 60000, 'Too many changes at once. Try again in a minute.'); return out(await save({ logo: null, launcherLogo: false })); }
      if (rest === 'brand' && m === 'POST') { limitHit(`lookbrand ${a.shop}`, 6, 60000, 'Too many tries. Try again in a minute.'); return await readBrand(rec); }
    } catch (e) {
      if (!(e instanceof ShopifyError) && e?.field && e?.status === 400) throw new ShopifyError(400, 'bad_request', e.message, { field: e.field });
      asShopify(e);
    }
    fail(404, 'not_found', 'no such endpoint');
  }

  /** The shop's record with its storefront known (read from Shopify once, like the session does). */
  async function recordWithStorefront(a) {
    let rec = await state.get(a.shop);
    if (rec?.storefront && rec.shopId && !rec.uninstalledAt) return rec;
    return withLock(a.shop, async () => {
      rec = await recordFor(a.shop);
      await accessToken(rec, a.token);
      if (!rec.shopId || !rec.storefront) await shopDetails(rec, a.token);
      await state.put(rec);
      return rec;
    });
  }
  const PLAN_TTL = 10 * 60000, PLAN_ERR_TTL = 60000;
  const plans = new Map(); // shop -> { at, ttl, value | promise }
  /**
   * What the store has, per type, from the Admin API with the app's granted scopes, counted with the import's own
   * filters (server/shopifyimport.mjs countAll: published products, collections, pages and blog posts; policies with a
   * body), so step 1's numbers are what the import brings in. A scope not granted yet (a shop installed before they were
   * added) leaves that type to the storefront's own count. → { products, variants, collections, pages, blog, policies,
   * policyTypes } (only the counts it got).
   */
  async function adminCounts(rec) {
    const c = await countAll((q, v) => gql(rec.shop, q, v), { scope: rec.scope, log: (m) => log(`[shopify] ${rec.shop}: ${m}`) });
    const out = {};
    const put = (k, v) => { if (v != null) out[k] = v; };
    put('products', c.product); put('variants', c.variants); put('collections', c.collection); put('pages', c.page); put('blog', c.blog);
    put('policies', c.policy); put('policyTypes', c.policyTypes);
    return out;
  }
  /**
   * GET /api/shopify/plan: what KnowBot will learn from this store, per type: Admin API counts where the scopes allow,
   * else the storefront import's own finder (planOnly: nothing is read, written or charged). `locked` only when the
   * import has to read the storefront (a scope missing) and the storefront is behind its password; `private` when the
   * store has its password on (the bot is built all the same and goes live when the store opens).
   * Cached 10 minutes per shop (an error for 1 minute); ?fresh=1 asks again. 12 fresh plans per shop per hour.
   * → { shop, name, storefront, via, locked, private, types: [{type, label, count, via, detail}], total }
   */
  async function plan(req, url) {
    const a = authed(req);
    const rec = await recordWithStorefront(a);
    const head = { shop: rec.shop, name: rec.name || null, storefront: rec.storefront || rec.shop, private: !!rec.private?.on };
    const c = plans.get(a.shop);
    const fresh = url.searchParams.get('fresh') === '1';
    if (c && (c.promise || (!fresh && now() - c.at < c.ttl))) return { ...head, ...(await (c.promise || c.value)) };
    limitHit(`plan ${a.shop}`, 12, 3600000, 'Too many store checks. Try again in an hour.');
    const promise = (async () => {
      try {
        const sfUrl = storefrontUrl(head.storefront);
        // the store's password, read with the counts (the plan says whether the bot will start out private)
        const priv = await withLock(a.shop, async () => { const r = (await state.get(a.shop)) || rec; const on = await checkPrivate(r); await state.put(r); return on; }).catch(() => head.private);
        const counts = await adminCounts(rec);
        const missing = TYPES.some((t) => counts[t.type] == null);
        const via = adminCovers(rec, null) ? 'admin' : 'storefront';
        const locked = via === 'storefront' ? await bots.locked(sfUrl) : false;
        let sf = null, sfError = null;
        if (!locked && missing) { try { sf = await bots.plan({ url: sfUrl }); } catch (e) { sfError = { code: String(e?.code || 'upstream'), message: String(e?.message || '').slice(0, 300) }; } }
        const types = TYPES.map((t) => {
          const fromSf = sf ? t.kinds.reduce((k, kind) => k + (Number(sf.counts?.[kind]) || 0), 0) : null;
          const count = counts[t.type] ?? fromSf;
          const detail = t.type === 'products' && counts.variants != null ? `${counts.variants} variants` : t.type === 'policies' && counts.policyTypes?.length ? counts.policyTypes.map(policyName).join(', ') : null;
          return { type: t.type, label: t.label, kinds: t.kinds, count, via: counts[t.type] != null ? 'shopify' : sf ? 'storefront' : null, detail };
        });
        const v = { via, locked, private: !!priv, types, total: types.reduce((k, t) => k + (t.count || 0), 0), ...(sfError && !types.some((t) => t.count != null) ? { error: sfError } : {}) };
        plans.set(a.shop, { at: now(), ttl: v.error ? PLAN_ERR_TTL : PLAN_TTL, value: v });
        return v;
      } catch (e) {
        const v = { error: { code: String(e?.code || 'upstream'), message: String(e?.message || 'The store could not be read.').slice(0, 300) } };
        plans.set(a.shop, { at: now(), ttl: PLAN_ERR_TTL, value: v });
        return v;
      }
    })();
    plans.set(a.shop, { at: now(), ttl: PLAN_TTL, promise });
    return { ...head, ...(await promise) };
  }
  /** The types a request ticked (names from TYPES) → the import's page kinds; null = everything. */
  function kindsOfTypes(types) {
    if (types == null) return null;
    if (!Array.isArray(types) || !types.length || types.some((t) => !TYPES.some((x) => x.type === t))) fail(400, 'bad_request', `types must be a list of: ${TYPES.map((t) => t.type).join(', ')}.`);
    const kinds = TYPES.filter((t) => types.includes(t.type)).flatMap((t) => t.kinds);
    return kinds.length >= TYPES.flatMap((t) => t.kinds).length ? null : kinds;
  }
  /** POST /api/shopify/import {types?}: import the store again into its bot (a failed import, a password taken off). */
  async function reimport(req, body) {
    const a = authed(req);
    const hitsNow = (buildHits.get(a.shop) || []).filter((t) => now() - t < 3600000);
    if (hitsNow.length >= 6) fail(429, 'rate_limited', 'Too many tries. Try again in an hour.');
    buildHits.set(a.shop, [...hitsNow, now()]);
    const rec = await state.get(a.shop);
    if (!rec?.botId || rec.uninstalledAt || !(await bots.exists(rec.botId))) fail(404, 'no_bot', 'Build your bot first.');
    if (!rec.plan?.active) fail(402, 'plan_required', 'Choose a plan first.', { planUrl: planPageUrl(rec.shop, cfg.appHandle) });
    const kinds = kindsOfTypes(body?.types ?? rec.types ?? null);
    if (body?.types) { rec.types = body.types; await state.put(rec); }
    plans.delete(a.shop); lockedSeen.delete(a.shop);
    // "Import again" reads the Admin API again; the import replaces the bot's earlier store files once its first batch is in
    return bots.reimport(rec.botId, { url: storefrontUrl(rec.storefront || rec.shop), kinds, source: sourceFor(rec, kinds) });
  }
  const lockedSeen = new Map(); // shop -> { at, locked }: a failed import's storefront password check, 2 minutes
  /**
   * GET /api/shopify/status: everything the app home shows, without calling Shopify: the session's status (plan,
   * bot, embed, sale tracking) and the bot's website import, live (polled every 2 s while it runs; a reload picks the
   * running import up). An import that failed because the storefront is behind its password says so (locked).
   */
  async function status(req) {
    const a = authed(req);
    limitHit(`status ${a.shop}`, 120, 60000);
    const rec = await state.get(a.shop);
    if (!rec || rec.uninstalledAt) return { shop: a.shop, plan: { active: false, status: 'none' }, offer: cfg.offer, planUrl: planPageUrl(a.shop, cfg.appHandle), bot: null, import: null };
    await ensureMetafields(rec);
    const s = await statusOf(rec);
    if (!s.bot) return { ...s, import: null };
    const imp = await bots.progress(rec.botId).catch((e) => { log(`[shopify] ${rec.shop}: progress: ${e.message}`); return null; });
    // the storefront password only stops an import that read the storefront (an install without the read scopes)
    if (imp?.state === 'error' && imp.via !== 'admin' && rec.importVia !== 'admin' && ['no_content', 'not_found', 'upstream', 'unreachable', 'robots'].includes(imp.error?.code)) {
      let l = lockedSeen.get(a.shop);
      if (!l || now() - l.at > 120000) { l = { at: now(), locked: await bots.locked(storefrontUrl(rec.storefront || rec.shop)).catch(() => false) }; lockedSeen.set(a.shop, l); }
      if (l.locked) imp.locked = true;
    }
    // Try your bot asks through the app's own route (POST /api/shopify/try, this session's ID token): it answers while
    // the store is private, when the bot's public endpoints do not
    return { ...s, import: imp, types: TYPES, picked: rec.types || null, ask: 'try' };
  }
  /**
   * POST /api/shopify/try {question}: the app home's Try your bot. Authenticated by the Shopify ID token (never the
   * bot's public chat), so it works while the store has its password. 30 questions a minute per shop.
   * → the public answer shape of POST /v1/bots/:id/web (answer, refused, citations, products…), and learning: true when
   *   the question is one the merchant added an answer to that the bot is still learning
   */
  async function tryBot(req, body) {
    const a = authed(req);
    limitHit(`try ${a.shop}`, 30, 60000, 'Too many questions at once. Try again in a minute.');
    const question = String(body?.question ?? '').replace(/\s+/g, ' ').trim();
    if (!question || question.length > 1000) fail(400, 'bad_request', 'Ask a question (up to 1,000 characters).');
    const rec = await state.get(a.shop);
    if (!rec?.botId || rec.uninstalledAt || !(await bots.exists(rec.botId))) fail(404, 'no_bot', 'Build your bot first.');
    const answer = await bots.tryAnswer(rec.botId, question);
    // the merchant asks a question whose added answer is still being learned: the app home says so under the answer
    const learning = await questions.learningFor(a.shop, question).catch(() => false);
    return learning ? { ...answer, learning: true } : answer;
  }
  async function studio(req) {
    const a = authed(req);
    const rec = await state.get(a.shop);
    if (!rec?.botId || rec.uninstalledAt || !(await bots.exists(rec.botId))) fail(404, 'no_bot', 'Build your bot first.');
    return { studioUrl: await bots.studioLink(rec.botId) };
  }

  // ---- webhooks
  const seenHooks = new Map();
  /** Matching leads, deleted leads, the shop forgotten. Every compliance topic answers 200 once its HMAC verifies. */
  async function webhook(raw, headers) {
    if (!cfg.on) fail(503, 'shopify_off', 'The Shopify app is not configured on this server.');
    if (!webhookHmacValid(raw, headers['x-shopify-hmac-sha256'], cfg.clientSecret)) fail(401, 'bad_hmac', 'HMAC did not verify.');
    const topic = String(headers['x-shopify-topic'] || '').toLowerCase();
    let body = {};
    try { body = JSON.parse(Buffer.from(raw).toString('utf8') || '{}'); } catch { fail(400, 'bad_request', 'invalid JSON'); }
    // the HMAC covers the body, not the headers: the shop named in the signed body wins, and a header that names
    // another shop is refused (a signed body replayed under another shop's header must not act on that shop)
    const signedShop = normalizeShop(body.shop_domain || body.myshopify_domain || body.domain);
    const headerShop = normalizeShop(headers['x-shopify-shop-domain']);
    if (signedShop && headerShop && signedShop !== headerShop) fail(401, 'bad_hmac', 'The shop does not match the signed body.');
    const shop = signedShop || headerShop;
    if (!shop) return { received: true, ignored: true };
    const hookId = String(headers['x-shopify-webhook-id'] || headers['x-shopify-event-id'] || '');
    if (hookId && seenHooks.has(hookId)) return { received: true, duplicate: true };
    if (hookId) { seenHooks.set(hookId, now()); if (seenHooks.size > 2000) for (const k of [...seenHooks.keys()].slice(0, 500)) seenHooks.delete(k); }
    return withLock(shop, async () => {
      const rec = await state.get(shop);
      const bot = rec?.botId || rec?.lastBotId || null;
      const contact = { email: body.customer?.email || null, phone: body.customer?.phone || null };
      if (topic === 'app/uninstalled') {
        if (!rec) return { received: true };
        rec.uninstalledAt = new Date(now()).toISOString();
        rec.token = null; rec.pixelId = null; rec.metafieldAt = null; // Shopify revokes the token and removes app data
        rec.plan = rec.plan ? { ...rec.plan, active: false, status: 'none', checkedAt: rec.uninstalledAt } : null;
        if (rec.botId) await bots.unlink(rec.botId, { reason: 'uninstalled' }).catch((e) => log(`[shopify] ${shop}: unlink: ${e.message}`));
        rec.botId = null;
        await state.put(rec);
        log(`[shopify] ${shop}: app uninstalled; bot ${bot || 'none'} unlinked and paused`);
        return { received: true };
      }
      if (topic === 'customers/data_request') {
        const records = bot ? await bots.findContact(bot, contact) : [];
        if (rec) { rec.dataRequests = [...(rec.dataRequests || []), { id: String(body.data_request?.id ?? ''), at: new Date(now()).toISOString(), count: records.length }].slice(-50); await state.put(rec); }
        log(`[shopify] ${shop}: customer data request ${body.data_request?.id ?? ''}: ${records.length} records`);
        return { received: true, records };
      }
      if (topic === 'customers/redact') {
        const n = bot ? await bots.redactContact(bot, contact) : 0;
        log(`[shopify] ${shop}: customer redact: ${n} records deleted`);
        return { received: true, deleted: n };
      }
      if (topic === 'shop/redact') {
        let r = { deletedBot: false };
        if (bot) r = await bots.forgetShop(bot, { shop });
        await questions.forget(shop);
        await state.del(shop);
        log(`[shopify] ${shop}: shop redact: shop record deleted${bot ? `, bot ${bot} ${r.deletedBot ? 'deleted' : 'kept in its owner\'s KnowDrive account, paused'}` : ''}`);
        return { received: true, ...r };
      }
      return { received: true, ignored: true };
    });
  }

  /** The hourly pass: every linked shop's plan is read again (cancellations and freezes have no webhook), and the
   *  theme editor's preview key written again when it has rotated. */
  async function sweep() {
    if (!cfg.on || typeof state.list !== 'function') return { checked: 0 };
    let n = 0;
    for (const shop of await state.list().catch(() => [])) {
      try {
        await withLock(shop, async () => {
          const rec = await state.get(shop);
          if (!rec?.botId || rec.uninstalledAt) return;
          await checkPlan(rec);
          // the theme editor's preview key rotates (server/trials.mjs previewKeyFor): write the new one once it changes
          if (bots.previewKey && rec.metafieldPreview !== bots.previewKey(rec.botId)) await ensureMetafields(rec, { force: true });
          await state.put(rec);
          n++;
        });
      } catch (e) { log(`[shopify] sweep ${shop}: ${e.message}`); }
    }
    return { checked: n };
  }

  // ---- the app home page
  let webCache = null;
  async function web(name) {
    webCache ||= {};
    if (!webCache[name]) webCache[name] = await fsp.readFile(path.join(WEB_DIR, name), 'utf8');
    return webCache[name];
  }
  const escAttr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function appPage(url) {
    const shop = normalizeShop(url.searchParams.get('shop'));
    const csp = `frame-ancestors ${shop ? `https://${shop} ` : ''}https://admin.shopify.com;`;
    const html = (await web('app.html')).replace(/%CLIENT_ID%/g, escAttr(cfg.clientId)).replace(/%CONFIGURED%/g, cfg.on ? '1' : '0')
      .replace(/%SUPPORT_URL%/g, escAttr(cfg.supportUrl || '#')).replace(/%PRIVACY_URL%/g, escAttr(cfg.privacyUrl || '#')).replace(/%TERMS_URL%/g, escAttr(cfg.termsUrl || '#')).replace(/%FOOT_HIDDEN%/g, cfg.supportUrl && cfg.privacyUrl ? '' : 'hidden');
    return { html, headers: { 'content-security-policy': csp } };
  }

  async function route(req, res, url, p, m, { readRaw }) {
    const json = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
    const bigBodyOf = async (r) => { const raw = await readRaw(r, 65536); if (!raw?.length) return {}; try { const j = JSON.parse(Buffer.from(raw).toString('utf8')); return j && typeof j === 'object' ? j : {}; } catch { fail(400, 'bad_request', 'invalid JSON'); } };
    const bodyOf = async (r) => { const raw = await readRaw(r, 8192); if (!raw?.length) return {}; try { const j = JSON.parse(Buffer.from(raw).toString('utf8')); return j && typeof j === 'object' ? j : {}; } catch { fail(400, 'bad_request', 'invalid JSON'); } };
    try {
      const sub = p.replace(/^\/api\/shopify\/?/, '');
      if (sub === 'app' && m === 'GET') {
        const { html, headers } = await appPage(url);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
        return res.end(html);
      }
      if ((sub === 'app.js' || sub === 'app.css') && m === 'GET') {
        res.writeHead(200, { 'content-type': sub.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8', 'cache-control': 'public, max-age=300' });
        return res.end(await web(sub));
      }
      // the chat's colour rules (lib/look.js), shared by the editor's live preview and the storefront's chat bubble
      if (sub === 'look.js' && m === 'GET') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300' });
        return res.end(await fsp.readFile(LOOK_JS, 'utf8'));
      }
      // the Studio's Stats & Leads files (studio/statsview.js and friends), for the app home's panel
      if (sub.startsWith('studio/') && m === 'GET' && Object.hasOwn(STATS_FILES, sub.slice(7))) {
        // read first: a file missing from the image is an error, never an empty 200 (a module that silently fails)
        const body = await fsp.readFile(path.join(STUDIO_DIR, sub.slice(7)), 'utf8').catch((e) => { log(`[shopify] studio file ${sub.slice(7)}: ${e.code || e.message}`); fail(404, 'not_found', `no such file ${p}`); });
        res.writeHead(200, { 'content-type': `${STATS_FILES[sub.slice(7)]}; charset=utf-8`, 'cache-control': 'public, max-age=300' });
        return res.end(body);
      }
      // Stats & Leads for the shop's own bot: the ID token names the shop, so no other shop's report can be read
      if (sub.startsWith('stats/')) {
        const a = authed(req);
        limitHit(`stats ${a.shop}`, 120, 60000);
        const rec = await botOf(a);
        const what = sub.slice(6);
        if (!STATS_SUBS.has(what) || !(await bots.stats(rec.botId, what, req, res, url, m, p))) fail(404, 'not_found', `no such endpoint ${p}`);
        return;
      }
      // the merchant's KnowDrive account, made inside the app (KnowDrive's agent onboarding; Built for Shopify 3.1.3):
      // GET kd → where it stands (+ the shop's email to suggest); POST kd {email} → make it; POST kd/claimed → reminder off
      if (sub === 'kd' || sub === 'kd/claimed') {
        const a = authed(req);
        limitHit(`kd ${a.shop}`, 30, 60000);
        const rec = await botOf(a);
        if (sub === 'kd' && m === 'GET') {
          const info = await bots.kdInfo(rec.botId);
          let suggest = null;
          if (info?.state === 'none') { try { suggest = (await admin(rec, '{ shop { email } }'))?.shop?.email || null; } catch { /* typed by the merchant */ } }
          return json(200, { ...info, suggestEmail: suggest });
        }
        if (sub === 'kd' && m === 'POST') {
          limitHit(`kdstart ${a.shop}`, 5, 600000, 'Too many tries. Try again in a few minutes.');
          const body = await bodyOf(req);
          // the Studio's refusal (account_exists, sandbox_pending, bad_request …) keeps its code for the app home
          try { return json(200, await bots.kdStart(rec.botId, { email: String(body?.email || '').trim() })); }
          catch (e) { if (e?.code && Number(e?.status) >= 400 && Number(e.status) < 500) fail(Number(e.status), e.code, e.message, e.extra || {}); throw e; }
        }
        if (sub === 'kd/claimed' && m === 'POST') return json(200, await bots.kdClaimed(rec.botId));
        fail(405, 'not_found', `method ${m} not allowed`);
      }
      // the shop's KnowBot number (the "KnowBot + Phone" plan), managed here: its state, a search, adding it, its monthly limit
      if (sub === 'number' || sub.startsWith('number/')) {
        const a = authed(req);
        limitHit(`number ${a.shop}`, 60, 60000);
        const rec = await botOf(a);
        const what = sub === 'number' ? '' : sub.slice(7);
        if (!NUMBER_SUBS.has(what) || !(await bots.number(rec.botId, what, req, res, url, m, p))) fail(404, 'not_found', `no such endpoint ${p}`);
        return;
      }
      if (sub === 'webhooks' && m === 'POST') {
        const raw = await readRaw(req, 512 * 1024);
        return json(200, await webhook(raw, req.headers));
      }
      if (m === 'POST' && sub === 'session') return json(200, await session(req));
      if (m === 'POST' && sub === 'build') return json(200, await build(req, await bodyOf(req)));
      if (m === 'POST' && sub === 'import') return json(200, await reimport(req, await bodyOf(req)));
      if (m === 'POST' && sub === 'studio') return json(200, await studio(req));
      if (m === 'GET' && sub === 'plan') return json(200, await plan(req, url));
      if (m === 'GET' && sub === 'status') return json(200, await status(req));
      if (m === 'POST' && sub === 'try') return json(200, await tryBot(req, await bodyOf(req)));
      if (sub === 'look' || sub.startsWith('look/')) return json(200, await lookRoute(req, m, sub.slice('look'.length).replace(/^\//, ''), bodyOf, async (r) => { const raw = await readRaw(r, 262144); if (!raw?.length) return {}; try { const j = JSON.parse(Buffer.from(raw).toString('utf8')); return j && typeof j === 'object' ? j : {}; } catch { fail(400, 'bad_request', 'invalid JSON'); } }));
      if (sub === 'questions' || sub.startsWith('questions/')) return json(200, await questionsRoute(req, m, sub.slice('questions'.length).replace(/^\//, ''), url, bigBodyOf));
      fail(404, 'not_found', `no such endpoint ${p}`);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch { /* gone */ } return; }
      if (e instanceof ShopifyError) return json(e.status, { error: { status: e.status, code: e.code, message: e.message, ...e.extra } }, e.headers);
      const status = Number(e?.status) || 500;
      if (status >= 500) log(`[shopify] error: ${e?.message || e}`);
      return json(status, { error: { status, code: status === 413 ? 'too_large' : 'upstream', message: status === 500 ? 'internal error' : String(e?.message || 'error') } });
    }
  }

  // ---- leads → the store's own customers (Built for Shopify 3.1.5: the merchant's CRM is Shopify's Customers)
  /**
   * A lead the bot collected (an email or phone a shopper gave to be sent something) becomes a customer in the shop's
   * admin, tagged "KnowBot lead", so the merchant sees it where they already work. An existing customer with that
   * email or phone only gains the tag. Marketing consent is never set: the shopper asked to be sent one answer, which
   * is not consent to marketing. Needs the read_customers and write_customers scopes (and Shopify's protected customer
   * data approval); a shop without them is skipped, quietly. → 'created' | 'tagged' | 'skipped'.
   */
  const LEAD_TAG = 'KnowBot lead';
  async function leadToCustomer(shop, lead = {}) {
    const rec = await state.get(shop);
    if (!rec || rec.uninstalledAt || !rec.botId) return 'skipped';
    const scopes = new Set(String(rec.scope || '').split(',').map((x) => x.trim()));
    if (!scopes.has('write_customers') || !scopes.has('read_customers')) return 'skipped';
    const type = lead.type === 'phone' ? 'phone' : lead.type === 'email' ? 'email' : null;
    const value = String(lead.value || '').trim();
    if (!type || !value || value.length > 254 || /["\\]/.test(value)) return 'skipped';
    const found = await admin(rec, 'query ($q: String!) { customers(first: 1, query: $q) { nodes { id } } }', { q: `${type}:"${value}"` });
    const id = found?.customers?.nodes?.[0]?.id || null;
    if (id) {
      const r = await admin(rec, 'mutation ($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }', { id, tags: [LEAD_TAG] });
      if (r?.tagsAdd?.userErrors?.length) throw new Error(`tagsAdd: ${String(r.tagsAdd.userErrors[0].message).slice(0, 120)}`);
      return 'tagged';
    }
    const asked = String(lead.question || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    // only the one address the shopper gave (email OR phone): never a name or an address, so the app needs no protected
    // customer fields beyond Email and Phone (Shopify protected customer data, level 2)
    const input = { [type]: value, tags: [LEAD_TAG], note: `From KnowBot (${String(lead.channel || 'web')})${asked ? `. Asked: ${asked}` : ''}`.slice(0, 500) };
    const c = await admin(rec, 'mutation ($input: CustomerInput!) { customerCreate(input: $input) { customer { id } userErrors { field message } } }', { input });
    if (c?.customerCreate?.userErrors?.length) throw new Error(`customerCreate: ${String(c.customerCreate.userErrors[0].message).slice(0, 120)}`);
    return 'created';
  }

  return { config: cfg, configured: () => cfg.on, route, webhook, questions, session, build, sweep, checkPlan, statusOf, accessToken, adminReader, refreshPrivate, privateSweep, PRIVATE_TTL, leadToCustomer,
    /** What the Studio's Set up card needs about the app (public values only). */
    publicConfig: () => ({ app: cfg.on && !!cfg.installUrl, installUrl: cfg.on ? cfg.installUrl || null : null, clientId: cfg.on ? cfg.clientId : null, embedHandle: cfg.embedHandle, appHandle: cfg.appHandle }) };
}
