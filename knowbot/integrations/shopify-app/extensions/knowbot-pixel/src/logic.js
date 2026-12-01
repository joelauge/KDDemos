// The KnowBot web pixel's logic: pure, no imports, no network (index.js sends what this returns).
// Same rules as the one-paste custom pixel the Studio gives without the app (studio/salesnippets.js shopifyPixel):
// the click id comes from the order's own cart attribute kb_cid (written on the storefront by site/sale.js), then from
// the storefront's localStorage (browser.localStorage, async); the report is the order id, total, currency and item
// names with quantities. Never the buyer's name, email, phone or address.
// Docs: https://shopify.dev/docs/api/web-pixels-api/standard-events/checkout_completed

export const CLICK_ID_RE = /^[a-z0-9]{6,20}$/;
const BOT_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The sale endpoint from the pixel's settings, or null when they are not usable. */
export function saleUrl(settings) {
  const s = settings || {};
  const bot = String(s.botId || '');
  const api = String(s.apiBase || '').replace(/\/+$/, '');
  if (!BOT_RE.test(bot) || !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(api)) return null;
  return `${api}/api/v1/bots/${encodeURIComponent(bot)}/sale`;
}
const cidOf = (v) => (typeof v === 'string' && CLICK_ID_RE.test(v) ? v : '');
/** The click id: the order's cart attribute first, then the value stored on the storefront. */
export function clickIdOf(checkout, stored = '') {
  const attrs = Array.isArray(checkout && checkout.attributes) ? checkout.attributes : [];
  const a = attrs.find((x) => x && x.key === 'kb_cid');
  return cidOf(a && a.value) || cidOf(stored);
}
/** The order id Shopify gives (a gid or a number), as its last path part. */
export function orderIdOf(checkout) {
  const c = checkout || {};
  return String((c.order && c.order.id) || c.token || '').split('/').pop().slice(0, 64);
}
/** What is sent for a checkout (no personal data), or null when the order did not follow a click. */
export function reportBody(checkout, cid) {
  const c = checkout || {};
  const order = orderIdOf(c);
  const total = c.totalPrice && c.totalPrice.amount;
  if (!cid || !order || total == null || !/^[A-Z]{3}$/.test(String(c.currencyCode || ''))) return null;
  return { cid, order, total: Number(total), currency: c.currencyCode, via: 'pixel',
    items: (Array.isArray(c.lineItems) ? c.lineItems : []).slice(0, 20).map((i) => ({ title: String((i && i.title) || '').slice(0, 80), quantity: Number(i && i.quantity) || 1 })) };
}
/**
 * The report for one checkout_completed event → { url, body } or null (nothing to send).
 * storage: browser.localStorage (getItem/setItem return promises). An order that did not follow a click sends one
 * "the pixel works" check-in a day, nothing about the order.
 */
export async function saleReport(event, { settings, storage = null, today = new Date().toISOString().slice(0, 10) } = {}) {
  const url = saleUrl(settings);
  if (!url) return null;
  const checkout = event && event.data && event.data.checkout;
  if (!checkout) return null;
  let stored = '';
  try { stored = storage ? await storage.getItem('kb_cid') : ''; } catch (e) { stored = ''; }
  const body = reportBody(checkout, clickIdOf(checkout, stored));
  if (body) return { url, body };
  try {
    if (storage && (await storage.getItem('kb_sale_seen')) === today) return null;
    if (storage) await storage.setItem('kb_sale_seen', today);
  } catch (e) { /* check in anyway */ }
  return { url, body: { ping: true, via: 'pixel' } };
}
