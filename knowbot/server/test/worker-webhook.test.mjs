// Shopify webhooks at the edge (cloudflare/shopify-webhook.js): the Worker checks the signature, answers at once and
// hands the delivery to the container in the background, so a sleeping container never makes Shopify wait.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { shopifyWebhook, hmacBase64, WEBHOOK_PATH } from '../../cloudflare/shopify-webhook.js';
import { signWebhook } from './fake-shopify.mjs';

const SECRET = 'test-client-secret';
const env = { KNOWBOT_SHOPIFY_CLIENT_SECRET: SECRET };
const URL_ = `https://agent.knowbot.app${WEBHOOK_PATH}`;
const delivery = (body, { secret = SECRET, hmac = null, topic = 'app/uninstalled', id = 'wh-1' } = {}) => new Request(URL_, { method: 'POST', body,
  headers: { 'content-type': 'application/json', 'x-shopify-topic': topic, 'x-shopify-webhook-id': id, 'x-shopify-hmac-sha256': hmac ?? signWebhook(Buffer.from(body), secret) } });
const ctxOf = () => { const waits = []; return { waits, waitUntil: (p) => waits.push(p), done: () => Promise.all(waits) }; };

describe('Shopify webhooks at the edge', () => {
  test('the signature is the same one the server checks (base64 HMAC-SHA256 of the raw body)', async () => {
    const body = '{"shop_domain":"lumen.myshopify.com"}';
    assert.equal(await hmacBase64(SECRET, new TextEncoder().encode(body)), signWebhook(Buffer.from(body), SECRET));
  });

  test('a good delivery is answered 200 at once, and handed to the server in the background (headers and body as sent)', async () => {
    const body = '{"shop_domain":"lumen.myshopify.com","id":1}';
    let release, got = null;
    const slowServer = new Promise((r) => { release = r; });
    const ctx = ctxOf();
    const t0 = Date.now();
    const res = await shopifyWebhook(delivery(body), env, ctx, async (req) => { got = { body: await req.text(), topic: req.headers.get('x-shopify-topic'), hmac: req.headers.get('x-shopify-hmac-sha256') }; await slowServer; return new Response('{}', { status: 200 }); });
    assert.equal(res.status, 200);
    assert.ok(Date.now() - t0 < 1000, 'Shopify is not kept waiting for the server');
    assert.deepEqual(await res.json(), { received: true });
    release();
    await ctx.done();
    assert.equal(got.body, body);
    assert.equal(got.topic, 'app/uninstalled');
    assert.equal(got.hmac, signWebhook(Buffer.from(body), SECRET), 'the server can check the signature again');
  });

  test('a bad signature is 401 and never reaches the server', async () => {
    let called = false;
    const ctx = ctxOf();
    for (const req of [delivery('{}', { secret: 'other' }), delivery('{}', { hmac: '' }), delivery('{}', { hmac: 'not base64!' })]) {
      const res = await shopifyWebhook(req, env, ctx, async () => { called = true; return new Response('{}'); });
      assert.equal(res.status, 401);
      assert.equal((await res.json()).error.code, 'bad_hmac');
    }
    await ctx.done();
    assert.equal(called, false);
  });

  test('the server is asked again once when it is not up yet; then it gives up (logged)', async () => {
    const logs = [];
    const ctx = ctxOf();
    let n = 0;
    const res = await shopifyWebhook(delivery('{}'), env, ctx, async () => { n++; if (n === 1) throw new Error('waking up'); return new Response('{}', { status: 200 }); }, { log: (m) => logs.push(m), retryMs: 5 });
    assert.equal(res.status, 200);
    await ctx.done();
    assert.equal(n, 2);
    const ctx2 = ctxOf();
    let m = 0;
    await shopifyWebhook(delivery('{}', { id: 'wh-2' }), env, ctx2, async () => { m++; return new Response('', { status: 503 }); }, { log: (x) => logs.push(x), retryMs: 5 });
    await ctx2.done();
    assert.equal(m, 2);
    assert.ok(logs.some((l) => /wh-2: GAVE UP/.test(l)));
  });

  test('anything else is left to the normal proxy', async () => {
    const ctx = ctxOf();
    assert.equal(await shopifyWebhook(new Request(URL_, { method: 'GET' }), env, ctx, async () => new Response()), null);
    assert.equal(await shopifyWebhook(new Request('https://agent.knowbot.app/api/shopify/app', { method: 'POST', body: '{}' }), env, ctx, async () => new Response()), null);
    assert.equal(await shopifyWebhook(delivery('{}'), {}, ctx, async () => new Response()), null, 'no secret here: the server answers as before');
    const big = await shopifyWebhook(delivery('x'.repeat(600 * 1024)), env, ctx, async () => new Response());
    assert.equal(big.status, 413);
  });
});
