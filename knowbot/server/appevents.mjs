// Shopify App Events API: the usage events Shopify App Pricing bills (KnowBot numbers on the "KnowBot + Phone" plan).
//
// Shopify docs relied on (read 2026-12):
//   https://shopify.dev/docs/api/app-events                                                                   auth, request, errors
//   https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing/subscription-billing/build-billing-event  billing events
//   https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing/subscription-billing/setup-usage-charges  meters, cycles
//
//   Token   POST {base}/auth/access_token {client_id, client_secret, grant_type: client_credentials} → {access_token}
//           (a Dev Dashboard API key; a token lasts 60 minutes; requests need a User-Agent)
//   Event   POST {base}/app/{version}/events {shop_id, event_handle, timestamp, idempotency_key, attributes: {value}}
//           → 202. A 202 means received, not billed: billing results show only in the Dev Dashboard's Logs. The
//           idempotency key (at most 64 characters) is kept forever for billing events, so a retry never bills twice.
//
// What Shopify bills is set on the plan's meters in the Partner Dashboard; the handles here must match them exactly.
// Usage is billed only inside a paid billing cycle (never in a free trial), and never on a yearly plan.

export const APP_EVENTS_VERSION = '2026-10';
export const DEFAULT_METERS = Object.freeze({ number: 'phone_number', minute: 'call_minute', text: 'text_segment' });
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The phone plan's meter handles (KNOWBOT_SHOPIFY_METER_NUMBER / _MINUTE / _TEXT override the defaults). */
export function phoneMetersOf(env = {}) {
  const pick = (v, d) => (HANDLE_RE.test(String(v || '').trim()) ? String(v).trim() : d);
  return { number: pick(env.KNOWBOT_SHOPIFY_METER_NUMBER, DEFAULT_METERS.number), minute: pick(env.KNOWBOT_SHOPIFY_METER_MINUTE, DEFAULT_METERS.minute),
    text: pick(env.KNOWBOT_SHOPIFY_METER_TEXT, DEFAULT_METERS.text) };
}

/**
 * The App Events credentials: the Dev Dashboard key made for them. Never the app's own client id and secret: setting
 * this key is what turns KnowBot numbers on for Shopify merchants, so the "KnowBot + Phone" plan is offered only once
 * it exists in the Partner Dashboard (SETUP.md step 8).
 */
export function appEventsConfigOf(env = {}) {
  const clientId = String(env.KNOWBOT_SHOPIFY_EVENTS_CLIENT_ID || '').trim();
  const clientSecret = String(env.KNOWBOT_SHOPIFY_EVENTS_CLIENT_SECRET || '').trim();
  return { on: !!(clientId && clientSecret), clientId, clientSecret, base: String(env.KNOWBOT_SHOPIFY_EVENTS_BASE || 'https://api.shopify.com').replace(/\/+$/, ''),
    version: String(env.KNOWBOT_SHOPIFY_EVENTS_VERSION || APP_EVENTS_VERSION) };
}

/** A meter value: a whole number as a number, a fraction as a string with at most 6 decimals (Shopify's rule). */
export function eventValue(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return null;
  return Number.isInteger(n) ? n : String(Math.round(n * 1e6) / 1e6);
}

/**
 * @param {object} o
 * @param {object} o.env
 * @param {Function} [o.fetch]
 * → { on, send({shopId, handle, value, key, at}) → {ok} | {ok:false, retry, status, code} }
 */
export function createAppEvents({ env = {}, fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), log = () => {} } = {}) {
  const cfg = appEventsConfigOf(env);
  const UA = 'KnowBot (+https://knowbot.knowdrive.ai)';
  let tok = null; // { value, until }
  async function token() {
    if (tok && tok.until > now()) return tok.value;
    const res = await fetchImpl(`${cfg.base}/auth/access_token`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA },
      body: JSON.stringify({ client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'client_credentials' }), signal: AbortSignal.timeout(15000) });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.access_token) throw Object.assign(new Error(`App Events token request failed (HTTP ${res.status})`), { status: res.status });
    const life = Number(j.expires_in) > 120 ? Number(j.expires_in) * 1000 : 3600000;
    tok = { value: String(j.access_token), until: now() + life - 5 * 60000 };
    return tok.value;
  }
  /** One billing event. Never throws: → { ok:true } or { ok:false, retry } (retry: send the same key again later). */
  async function send({ shopId, handle, value, key, at = now() }) {
    const v = eventValue(value);
    if (!cfg.on) return { ok: false, retry: false, code: 'off' };
    if (!/^gid:\/\/shopify\/Shop\/\d+$/.test(String(shopId || '')) || !HANDLE_RE.test(String(handle || '')) || v == null || !key || String(key).length > 64) return { ok: false, retry: false, code: 'bad_event' };
    let res;
    try {
      res = await fetchImpl(`${cfg.base}/app/${cfg.version}/events`, { method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA, authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ shop_id: shopId, event_handle: handle, timestamp: new Date(Math.min(Number(at) || now(), now())).toISOString(), idempotency_key: String(key), attributes: { value: v } }),
        signal: AbortSignal.timeout(15000) });
    } catch (e) {
      log(`[appevents] ${handle} ${key}: ${e.status ? `token HTTP ${e.status}` : e.name === 'TimeoutError' ? 'timed out' : 'network'}`);
      return { ok: false, retry: true, status: e.status || 0 };
    }
    if (res.status === 200 || res.status === 202) return { ok: true };
    const body = await res.json().catch(() => null);
    const code = String(body?.error?.code || body?.code || body?.errors?.[0]?.code || '').slice(0, 40) || null;
    if (res.status === 401) tok = null;
    // 401 (token), 409 (the same key still processing), 429 and 5xx: the same event again later
    const retry = res.status === 401 || res.status === 409 || res.status === 429 || res.status >= 500;
    log(`[appevents] ${handle} ${key}: HTTP ${res.status}${code ? ` (${code})` : ''}${retry ? ', will retry' : ''}`);
    return { ok: false, retry, status: res.status, code };
  }
  return { on: cfg.on, config: { base: cfg.base, version: cfg.version }, send };
}
