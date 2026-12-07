// While the container is being replaced (a deploy) or placed, Cloudflare answers for it with a 503 ("There is no
// Container instance available at this time", "The container is not running") or the fetch throws. The request never
// reached KnowBot, so it is safe to send again: retry for up to `budgetMs`, so a visitor or a Shopify reviewer waits a
// few seconds instead of seeing that page. Pure (no Cloudflare imports): cloudflare/worker.js uses it, tests import it.

/** True for Cloudflare's own "no container yet" answers: our server never sets these words. */
export async function containerNotReady(res) {
  if (!res || res.status !== 503) return false;
  if (res.headers.get('x-request-id')) return false;   // our server answered (its API responses carry one)
  let text = '';
  try { text = await res.clone().text(); } catch { return false; }
  return /no Container instance available|container is not running|Error proxying request to container|consider calling start\(\)/i.test(text);
}

/**
 * Sends `make()` (a fresh Request each time) through `send`, retrying while the container isn't ready. retryThrows:
 * also retry when `send` throws (only for requests that are safe to repeat).
 * → the last Response; throws the last error when every try threw.
 */
export async function withContainerRetry(send, make, { budgetMs = 25000, retryThrows = true, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const start = now();
  let wait = 500, lastErr = null;
  for (;;) {
    let res = null;
    // a fetch that throws may have reached the server (a crash mid-request): only a request that is safe to repeat
    // (retryThrows: GET / HEAD) is sent again after one; Cloudflare's own 503 means it never arrived, so any is
    try { res = await send(make()); lastErr = null; } catch (e) { if (!retryThrows) throw e; lastErr = e; }
    if (res && !(await containerNotReady(res))) return res;
    if (now() - start + wait > budgetMs) { if (res) return res; throw lastErr; }
    await sleep(wait);
    wait = Math.min(wait * 2, 4000);
  }
}

/** Requests that can be sent again: no WebSocket upgrade, and a body small enough to keep (≤ 1 MB) or none. */
export function replayable(request) {
  if ((request.headers.get('upgrade') || '').toLowerCase() === 'websocket') return false;
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  const raw = request.headers.get('content-length');
  const len = raw == null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(len) && len >= 0 && len <= 1024 * 1024;
}
