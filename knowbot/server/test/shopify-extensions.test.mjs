// The KnowBot Shopify app's extensions (integrations/shopify-app/extensions): the web pixel's logic (pure functions)
// and the theme app embed (a Liquid render of the block with a tiny evaluator: every printed value is escaped), plus
// the app config (scopes, compliance webhooks, no real ids committed). No Shopify CLI, no network.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { saleUrl, clickIdOf, orderIdOf, reportBody, saleReport } from '../../integrations/shopify-app/extensions/knowbot-pixel/src/logic.js';
import { shopifyPixel } from '../../studio/salesnippets.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'integrations', 'shopify-app');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

const settings = { botId: 'tr_abcdefghijklmnop', apiBase: 'https://agent.knowbot.app' };
const checkout = (over = {}) => ({ token: 'tok123', order: { id: 'gid://shopify/OrderIdentity/5551234' }, totalPrice: { amount: 129.9 }, currencyCode: 'USD',
  attributes: [{ key: 'kb_cid', value: 'abcdef123456' }], email: 'buyer@example.com', phone: '+14155550100',
  billingAddress: { firstName: 'Ana', address1: '1 Main St' }, lineItems: [{ title: 'Trail Pro', quantity: 2, variant: { price: { amount: 64.95 } } }], ...over });
const memStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: async (k) => (m.has(k) ? m.get(k) : null), setItem: async (k, v) => { m.set(k, String(v)); }, m }; };

describe('web pixel logic', () => {
  test('the sale endpoint comes from the pixel settings, and bad settings send nothing', () => {
    assert.equal(saleUrl(settings), 'https://agent.knowbot.app/api/v1/bots/tr_abcdefghijklmnop/sale');
    assert.equal(saleUrl({ ...settings, apiBase: 'https://agent.knowbot.app/' }), 'https://agent.knowbot.app/api/v1/bots/tr_abcdefghijklmnop/sale');
    assert.equal(saleUrl({ ...settings, apiBase: 'http://agent.knowbot.app' }), null, 'https only');
    assert.equal(saleUrl({ ...settings, apiBase: 'javascript:alert(1)' }), null);
    assert.equal(saleUrl({ ...settings, botId: '../x' }), null);
    assert.equal(saleUrl({}), null);
  });
  test('the click id: the cart attribute first, then the storefront storage; anything malformed is ignored', () => {
    assert.equal(clickIdOf(checkout(), 'zzzzzz999999'), 'abcdef123456');
    assert.equal(clickIdOf(checkout({ attributes: [] }), 'zzzzzz999999'), 'zzzzzz999999');
    assert.equal(clickIdOf(checkout({ attributes: [{ key: 'kb_cid', value: '<script>' }] }), ''), '');
    assert.equal(clickIdOf(checkout({ attributes: null }), 'ABC'), '', 'upper case is not a KnowBot click id');
    assert.equal(orderIdOf(checkout()), '5551234');
    assert.equal(orderIdOf({ token: 'abc' }), 'abc');
  });
  test('the report: order id, total, currency and item names only; never the buyer', () => {
    const b = reportBody(checkout(), 'abcdef123456');
    assert.deepEqual(Object.keys(b).sort(), ['cid', 'currency', 'items', 'order', 'total', 'via']);
    assert.deepEqual(b, { cid: 'abcdef123456', order: '5551234', total: 129.9, currency: 'USD', via: 'pixel', items: [{ title: 'Trail Pro', quantity: 2 }] });
    const text = JSON.stringify(b);
    for (const pii of ['buyer@example.com', '+14155550100', 'Ana', 'Main St']) assert.ok(!text.includes(pii), `no ${pii}`);
    assert.equal(reportBody(checkout({ currencyCode: 'usd' }), 'abcdef123456'), null, 'a currency it cannot read for certain: nothing');
    assert.equal(reportBody(checkout({ totalPrice: null }), 'abcdef123456'), null);
    assert.equal(reportBody(checkout(), ''), null);
  });
  test('checkout_completed: an order after a click is reported; any other order is one check-in a day', async () => {
    const st = memStorage();
    const r = await saleReport({ data: { checkout: checkout() } }, { settings, storage: st, today: '2026-12-01' });
    assert.equal(r.url, 'https://agent.knowbot.app/api/v1/bots/tr_abcdefghijklmnop/sale');
    assert.equal(r.body.cid, 'abcdef123456');
    const fromStorage = await saleReport({ data: { checkout: checkout({ attributes: [] }) } }, { settings, storage: memStorage({ kb_cid: 'qqqqqq222222' }), today: '2026-12-01' });
    assert.equal(fromStorage.body.cid, 'qqqqqq222222');
    const ping = await saleReport({ data: { checkout: checkout({ attributes: [] }) } }, { settings, storage: st, today: '2026-12-01' });
    assert.deepEqual(ping.body, { ping: true, via: 'pixel' });
    assert.equal(await saleReport({ data: { checkout: checkout({ attributes: [] }) } }, { settings, storage: st, today: '2026-12-01' }), null, 'once a day');
    assert.equal(await saleReport({ data: { checkout: checkout() } }, { settings: {}, storage: st }), null, 'no settings: nothing');
    const broken = { getItem: async () => { throw new Error('denied'); }, setItem: async () => { throw new Error('denied'); } };
    assert.equal((await saleReport({ data: { checkout: checkout({ attributes: [] }) } }, { settings, storage: broken })).body.ping, true, 'storage refused: still a check-in');
  });
  test('the same click-id rule as the one-paste custom pixel the Studio gives without the app', () => {
    const custom = shopifyPixel('https://agent.knowbot.app/api/v1/bots/tr_x/sale');
    assert.match(custom, /a\.key === 'kb_cid'/);
    assert.match(custom, /browser\.localStorage\.getItem\('kb_cid'\)/);
    assert.match(custom, /\/\^\[a-z0-9\]\{6,20\}\$\//);
    assert.match(read('extensions/knowbot-pixel/src/logic.js'), /CLICK_ID_RE = \/\^\[a-z0-9\]\{6,20\}\$\//);
  });
});

// ---------------------------------------------------------------- the theme app embed (Liquid)
/** Liquid's `escape` filter. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/**
 * A tiny evaluator for exactly the Liquid this block uses: a {% liquid %} tag with assign / if / endif, `| default:`,
 * {% if x != blank %} … {% endif %}, and {{ x | escape }}. Anything else throws, so the test fails if the block grows
 * constructs it does not check.
 */
function renderEmbed(src, ctx) {
  let t = src.replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '').replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/g, '');
  const vars = {};
  const get = (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), { ...ctx, ...vars });
  const val = (expr) => {
    const [head, ...filters] = expr.split('|').map((x) => x.trim());
    let v = /^'[^']*'$/.test(head) ? head.slice(1, -1) : get(head);
    for (const f of filters) {
      const m = /^default:\s*'([^']*)'$/.exec(f);
      if (m) v = v == null || v === '' ? m[1] : v;
      else if (f === 'escape') v = esc(v);
      else throw new Error(`filter not handled: ${f}`);
    }
    return v;
  };
  t = t.replace(/\{%-?\s*liquid([\s\S]*?)-?%\}/, (_, body) => {
    const stack = [true];
    for (const raw of body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
      let m;
      // conditions: `a`, `a == 'x'`, joined by `and`
      const cond = (c) => c.split(/\s+and\s+/).every((p) => { const e = /^(.+?)\s*==\s*'([^']*)'$/.exec(p.trim()); return e ? val(e[1]) === e[2] : !!val(p.trim()); });
      if ((m = /^if (.+)$/.exec(raw))) stack.push(stack.at(-1) && cond(m[1]));
      else if (raw === 'endif') stack.pop();
      else if ((m = /^assign (\w+) = (.+)$/.exec(raw))) { if (stack.at(-1)) vars[m[1]] = val(m[2]); }
      else throw new Error(`liquid line not handled: ${raw}`);
    }
    return '';
  });
  // innermost first: an {% if %} whose body holds no other {% if %}
  const IF = /\{%-?\s*if (\w+) != blank\s*-?%\}((?:(?!\{%-?\s*if\b)[\s\S])*?)\{%-?\s*endif\s*-?%\}/;
  while (IF.test(t)) t = t.replace(IF, (_, v, inner) => (vars[v] != null && String(vars[v]).trim() !== '' ? inner : ''));
  t = t.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, e) => val(e));
  if (/\{%|\{\{/.test(t)) throw new Error(`template constructs left over: ${t}`);
  return t.trim();
}

describe('theme app embed (Liquid)', () => {
  const src = read('extensions/knowbot-theme/blocks/knowbot-embed.liquid');
  const ctx = (bot, api, s = { chat: true, voice: false, homepage: true }, pageType = 'index', designMode = false) => ({ app: { metafields: { knowbot: { bot_id: { value: bot }, api_base: { value: api }, preview_key: { value: 'PrEvIeWkEy_0123456789abc' } } } }, block: { settings: s }, request: { page_type: pageType, design_mode: designMode } });
  test('every printed value goes through escape', () => {
    const body = src.replace(/\{%\s*schema\s*%\}[\s\S]*?\{%\s*endschema\s*%\}/, '').replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/, '');
    const outputs = [...body.matchAll(/\{\{([\s\S]*?)\}\}/g)].map((m) => m[1].trim());
    assert.ok(outputs.length >= 5);
    for (const o of outputs) assert.match(o, /\|\s*escape$/, `{{ ${o} }} is escaped`);
    assert.doesNotMatch(body, /\|\s*raw\b/);
  });
  test('snapshot: the website line with the linked bot and the merchant\'s switches', () => {
    assert.equal(renderEmbed(src, ctx('tr_abcdefghijklmnop', 'https://agent.knowbot.app')),
      '<script type="module" src="https://knowbot.knowdrive.ai/lib/embed.js" data-bot="tr_abcdefghijklmnop" data-api="https://agent.knowbot.app" data-chat="on" data-voice="off" data-homepage="on" data-via="shopify-app"></script>');
    assert.match(renderEmbed(src, ctx('tr_abcdefghijklmnop', null, { chat: false, voice: true, homepage: false })), /data-api="https:\/\/agent\.knowbot\.app" data-chat="off" data-voice="on" data-homepage="off"/, 'the default API');
  });
  test('the preview key is printed in the theme editor only (request.design_mode), never on the live storefront', () => {
    const live = renderEmbed(src, ctx('tr_abcdefghijklmnop', null));
    assert.doesNotMatch(live, /preview|PrEvIeW/);
    assert.match(renderEmbed(src, ctx('tr_abcdefghijklmnop', null, undefined, 'product', true)), /data-via="shopify-app" data-preview="PrEvIeWkEy_0123456789abc"><\/script>$/);
  });
  test('Homepage search is printed on the homepage only', () => {
    for (const t of ['product', 'collection', 'cart', 'page', 'article', 'blog', 'search']) {
      assert.match(renderEmbed(src, ctx('tr_abcdefghijklmnop', null, { chat: true, voice: false, homepage: true }, t)), /data-chat="on" data-voice="off" data-homepage="off"/, t);
    }
  });
  test('hostile metafield values cannot break out of the attributes', () => {
    const out = renderEmbed(src, ctx('"><script>alert(1)</script>', `x" onload="alert('y')`));
    assert.doesNotMatch(out, /<script>alert/);
    assert.doesNotMatch(out, /" onload="/);
    assert.match(out, /data-bot="&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
    assert.match(out, /data-api="x&quot; onload=&quot;alert\(&#39;y&#39;\)"/);
  });
  test('no bot linked yet: nothing is printed', () => {
    assert.equal(renderEmbed(src, ctx('', null)), '');
    assert.equal(renderEmbed(src, ctx(null, null)), '');
  });
  test('the schema: an app embed on body, short name, the three switches', () => {
    const schema = JSON.parse(/\{%\s*schema\s*%\}([\s\S]*?)\{%\s*endschema\s*%\}/.exec(src)[1]);
    assert.equal(schema.target, 'body');
    assert.ok(schema.name.length < 25 && !/knowbot/i.test(schema.name), 'under 25 characters, without the app name (Shopify shows it)');
    assert.deepEqual(schema.settings.map((x) => [x.id, x.type, x.default]), [['chat', 'checkbox', true], ['voice', 'checkbox', false], ['homepage', 'checkbox', false]]);
  });
});

describe('app configuration', () => {
  const app = read('shopify.app.toml');
  test('the smallest scopes, the compliance webhooks, app/uninstalled, and the app on agent.knowbot.app', () => {
    // write_pixels + read_customer_events for sale tracking; three read scopes that only COUNT the store's content for
    // the app home's Step 1 (server/shopify.mjs adminCounts). No write scope beyond the pixel.
    assert.match(app, /^scopes = "write_pixels,read_customer_events,read_products,read_content,read_legal_policies,read_customers,write_customers"$/m);
    assert.match(app, /compliance_topics = \[ "customers\/data_request", "customers\/redact", "shop\/redact" \]/);
    assert.match(app, /topics = \[ "app\/uninstalled" \]/);
    assert.match(app, /^application_url = "https:\/\/agent\.knowbot\.app\/api\/shopify\/app"$/m);
    assert.match(app, /^embedded = true$/m);
    for (const uri of app.matchAll(/^\s*uri = "([^"]+)"$/gm)) assert.equal(uri[1], 'https://agent.knowbot.app/api/shopify/webhooks');
  });
  test('no real client id or secret is committed', () => {
    assert.match(app, /^client_id = "REPLACE_WITH_KNOWBOT_SHOPIFY_CLIENT_ID"$/m);
    const env = read('.env.example');
    for (const line of env.split('\n').filter((l) => /^KNOWBOT_SHOPIFY_(CLIENT_ID|CLIENT_SECRET|PARTNER_TOKEN)=/.test(l))) assert.match(line, /=$/, `${line} is empty`);
  });
  test('the pixel extension: strict runtime, settings the server writes (botId, apiBase), analytics only', () => {
    const px = read('extensions/knowbot-pixel/shopify.extension.toml');
    assert.match(px, /^type = "web_pixel_extension"$/m);
    assert.match(px, /^runtime_context = "strict"$/m);
    assert.match(px, /\[settings\.fields\.botId\]/);
    assert.match(px, /\[settings\.fields\.apiBase\]/);
    assert.match(px, /^analytics = true$/m);
    assert.match(px, /^marketing = false$/m);
    assert.match(px, /^sale_of_data = "disabled"$/m);
    assert.match(read('../../server/shopify.mjs'), /JSON\.stringify\(\{ botId: rec\.botId, apiBase: cfg\.apiBase \}\)/, 'the server writes the same two settings');
  });
});
