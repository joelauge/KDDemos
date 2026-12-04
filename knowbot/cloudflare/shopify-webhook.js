// Shopify webhooks answered at the edge (cloudflare/worker.js), so Shopify never waits on the container.
//
// Shopify fails a delivery that takes longer than 5 seconds; the container sleeps after 15 idle minutes and takes
// 10-20 s to wake, and the server does its work (unlinking a bot, saving it) before it replies. So the Worker, which is
// always up, checks the delivery's signature itself (X-Shopify-Hmac-Sha256: base64 HMAC-SHA256 of the raw body with the
// app's client secret), answers at once (401 when it does not verify, as Shopify requires; else 200), and hands the
// delivery to the container in the background (ctx.waitUntil), trying again once if the container did not take it.
// The container checks the signature again and keeps its own handling (server/shopify.mjs webhook), including
// ignoring a delivery it has already seen (X-Shopify-Webhook-Id), so a repeat is harmless.
//   https://shopify.dev/docs/apps/build/webhooks/subscribe/https#step-5-respond-to-webhook-requests
//   https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance

export const WEBHOOK_PATH = '/api/shopify/webhooks';
const MAX_BODY = 512 * 1024;
const RETRY_MS = 3000;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/** base64 HMAC-SHA256 of the bytes with the secret. */
export async function hmacBase64(secret, bytes) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes));
  let s = '';
  for (const b of sig) s += String.fromCharCode(b);
  return btoa(s);
}
/** Constant-time comparison of two strings. */
function same(a, b) {
  const x = String(a || ''), y = String(b || '');
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return d === 0;
}

/**
 * A Shopify webhook delivery → the Response for Shopify, now. Returns null when it should simply be proxied (not a
 * webhook POST, or the app's secret is not set here).
 * @param {Request} request
 * @param {object} env               the Worker's env (KNOWBOT_SHOPIFY_CLIENT_SECRET)
 * @param {{waitUntil: Function}} ctx
 * @param {(req: Request) => Promise<Response>} forward   sends a request to the container
 * @param {object} [o]   { log, retryMs }
 */
export async function shopifyWebhook(request, env, ctx, forward, { log = console.error, retryMs = RETRY_MS } = {}) {
  const url = new URL(request.url);
  if (request.method !== 'POST' || url.pathname !== WEBHOOK_PATH || !env.KNOWBOT_SHOPIFY_CLIENT_SECRET) return null;
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > MAX_BODY) return json(413, { error: { status: 413, code: 'too_large', message: 'payload too large' } });
  const want = await hmacBase64(env.KNOWBOT_SHOPIFY_CLIENT_SECRET, raw);
  if (!same(want, request.headers.get('x-shopify-hmac-sha256'))) return json(401, { error: { status: 401, code: 'bad_hmac', message: 'HMAC did not verify.' } });
  const topic = request.headers.get('x-shopify-topic') || '?';
  const id = request.headers.get('x-shopify-webhook-id') || '?';
  const send = () => forward(new Request(request.url, { method: 'POST', headers: request.headers, body: raw }));
  ctx.waitUntil((async () => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await send();
        if (res.status < 500) { if (res.status >= 400) log(`[shopify-webhook] ${topic} ${id}: the server answered ${res.status}`); return; }
        log(`[shopify-webhook] ${topic} ${id}: the server answered ${res.status} (attempt ${attempt})`);
      } catch (e) { log(`[shopify-webhook] ${topic} ${id}: not delivered to the server (attempt ${attempt}): ${e?.message || e}`); }
      if (attempt < 2) await new Promise((r) => setTimeout(r, retryMs));
    }
    log(`[shopify-webhook] ${topic} ${id}: GAVE UP after 2 attempts; Shopify will not send it again`);
  })());
  return json(200, { received: true });
}
