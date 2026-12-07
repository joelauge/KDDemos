// The Worker's retry while the container is replaced or placed (cloudflare/retry.js): Cloudflare's "no container yet"
// answers are sent again for a while; KnowBot's own answers, and a throw on a request that isn't safe to repeat, are not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { containerNotReady, withContainerRetry, replayable } from '../../cloudflare/retry.js';

const NOT_READY = 'There is no Container instance available at this time.\nThis is likely because you have reached your max concurrent instance count';
const cf503 = (text = NOT_READY) => new Response(text, { status: 503 });
const ok = () => new Response('{"build":"x"}', { status: 200 });
const fakeClock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };

test('Cloudflare\'s own "no container" pages are recognized; KnowBot\'s 503s are not', async () => {
  assert.equal(await containerNotReady(cf503()), true);
  assert.equal(await containerNotReady(cf503('Error proxying request to container: The container is not running, consider calling start()')), true);
  assert.equal(await containerNotReady(new Response('{"error":{"status":503,"code":"no_store"}}', { status: 503 })), false, 'our server\'s 503');
  assert.equal(await containerNotReady(new Response(NOT_READY, { status: 503, headers: { 'x-request-id': 'req_1' } })), false, 'stamped by our server');
  assert.equal(await containerNotReady(ok()), false);
});

test('retries while the container is not ready, then returns the real answer', async () => {
  const c = fakeClock(); let n = 0;
  const res = await withContainerRetry(async () => (++n < 4 ? cf503() : ok()), () => ({}), c);
  assert.equal(res.status, 200);
  assert.equal(n, 4);
  assert.ok(c.now() < 25000);
});

test('gives up after the budget and returns Cloudflare\'s answer', async () => {
  const c = fakeClock(); let n = 0;
  const res = await withContainerRetry(async () => { n++; return cf503(); }, () => ({}), { ...c, budgetMs: 10000 });
  assert.equal(res.status, 503);
  assert.ok(n >= 3 && c.now() <= 10000, `${n} tries in ${c.now()} ms`);
});

test('a throw is retried only for a request that is safe to repeat', async () => {
  const c = fakeClock(); let n = 0;
  const res = await withContainerRetry(async () => { if (++n < 3) throw new Error('container starting'); return ok(); }, () => ({}), c);
  assert.equal(res.status, 200);
  let m = 0;
  await assert.rejects(withContainerRetry(async () => { m++; throw new Error('reset mid-request'); }, () => ({}), { ...c, retryThrows: false }));
  assert.equal(m, 1, 'a POST that may have reached the server is never sent twice');
});

test('which requests can be replayed', () => {
  const r = (method, h = {}) => new Request('https://agent.example/x', { method, headers: h, ...(method === 'GET' ? {} : { body: 'x' }) });
  assert.equal(replayable(r('GET')), true);
  assert.equal(replayable(r('POST', { 'content-length': '200' })), true);
  assert.equal(replayable(r('POST', { 'content-length': String(5 * 1024 * 1024) })), false, 'a big upload is not buffered');
  assert.equal(replayable(r('POST')), false, 'no length: not buffered');
  assert.equal(replayable(r('GET', { upgrade: 'websocket' })), false);
});
