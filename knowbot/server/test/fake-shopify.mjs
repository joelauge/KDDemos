// A fake Shopify for server/test/shopify*.test.mjs: the token endpoint (token exchange, refresh), the Admin GraphQL
// API (shop, currentAppInstallation, metafieldsSet, webPixelCreate/Update, webPixel, the content counts, the content
// reads the app's import makes: products, collections, pages, articles with cursor pagination, shop.shopPolicies, and
// onlineStore.passwordProtection), and the Partner API's activeSubscription. Plus helpers that sign ID tokens and
// webhooks the way Shopify does. Never calls the real Shopify.
//
// Per shop (F.shop(shop)): content {products, collections, pages, articles, policies} (unpublished items carry
// published:false and are never counted or listed), password (the storefront password, on by default like a
// development store), throttleOnce (the next content read answers THROTTLED once), scope (the granted scopes),
// pageSize (the most items a list read returns), delayMs (every list read waits this long), brand (Shop.brand in the
// Admin API's unstable version, read only with the read_brand scope: {color: {primary, secondary: [{background,
// foreground}]}, squareLogo, logo: image paths on this fake's /cdn/, or null}).
//
// Routes (base = the returned url):
//   POST /shops/<shop>/admin/oauth/access_token        form: client_id, client_secret, grant_type, …
//   POST /shops/<shop>/admin/api/<version>/graphql.json X-Shopify-Access-Token
//   POST /partners/<org>/api/<version>/graphql.json     X-Shopify-Access-Token (the Partner API token)
//   POST /auth/access_token                              App Events token (client_credentials; needs a User-Agent)
//   POST /app/<version>/events                           App Events usage events (recorded in `events`; knobs:
//                                                        eventsFailNext = n answers 503 n times; events keyed once)
//   GET  /cdn/<name>                                    a brand logo (F.images: name → {type, body})
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';

/** A small solid PNG (w × h, one colour, optional inner square in a second colour), real bytes. */
export function pngBytes(w = 64, h = 64, rgb = [15, 118, 110], inner = null) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) {
      const inIt = inner && x > w / 4 && x < (3 * w) / 4 && y > h / 4 && y < (3 * h) / 4;
      const c = inIt ? inner : rgb;
      row[1 + x * 3] = c[0]; row[2 + x * 3] = c[1]; row[3 + x * 3] = c[2];
    }
    rows.push(row);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const b64u = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

/** An App Bridge ID token (HS256 with the client secret). Overrides: exp/nbf offsets (s), aud, dest, iss, secret, alg. */
export function signSessionToken({ shop, clientId, secret, expIn = 60, nbfIn = -5, aud = clientId, dest = `https://${shop}`, iss = `https://${shop}/admin`, alg = 'HS256', sub = '42' } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const head = b64u({ alg, typ: 'JWT' });
  const body = b64u({ iss, dest, aud, sub, exp: t + expIn, nbf: t + nbfIn, iat: t, jti: randomBytes(8).toString('hex'), sid: randomBytes(8).toString('hex') });
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
/** X-Shopify-Hmac-Sha256 for a raw body. */
export const signWebhook = (raw, secret) => createHmac('sha256', secret).update(raw).digest('base64');

/**
 * A small store: 3 published products (5 variants), 1 unpublished, 1 archived and 1 draft, 2 collections, 4 published pages and 1 draft,
 * 6 blog posts and 1 draft, 4 policies with a body and 1 empty one.
 */
export function defaultContent() {
  const v = (title, price, extra = {}) => ({ title, sku: `SKU-${title.replace(/\W+/g, '').toUpperCase() || 'X'}`, price: String(price), compareAtPrice: null, availableForSale: true, inventoryPolicy: 'DENY', inventoryQuantity: 7, ...extra });
  const products = [
    { id: 'gid://shopify/Product/1', title: 'Aurora Desk Lamp', handle: 'aurora-desk-lamp', descriptionHtml: '<p>A dimmable LED desk lamp with a warm glow and a weighted brass base.</p>', vendor: 'Lumen', productType: 'Lamps',
      tags: ['lighting', 'desk'], options: [{ name: 'Finish', values: ['Brass', 'Black'] }], featuredMedia: { alt: 'Brass desk lamp on an oak desk', preview: { image: { url: 'https://cdn.example/aurora.jpg', altText: null } } },
      onlineStoreUrl: null, variants: [v('Brass', 89, { compareAtPrice: '99.00' }), v('Black', 79, { availableForSale: false, inventoryQuantity: 0 })] },
    { id: 'gid://shopify/Product/2', title: 'Nimbus Floor Lamp', handle: 'nimbus-floor-lamp', descriptionHtml: '<p>A tall floor lamp with a linen shade.</p><h2>Care</h2><p>Dust with a dry cloth.</p>', vendor: 'Lumen', productType: 'Lamps',
      tags: ['lighting'], options: [{ name: 'Title', values: ['Default Title'] }], featuredMedia: null, onlineStoreUrl: null, variants: [v('Default Title', 149)] },
    { id: 'gid://shopify/Product/3', title: 'Ember Bulb Pack', handle: 'ember-bulb-pack', descriptionHtml: '<p>Four warm filament bulbs, E26.</p>', vendor: 'Lumen', productType: 'Bulbs',
      tags: ['bulbs'], options: [{ name: 'Pack', values: ['4', '8'] }], featuredMedia: null, onlineStoreUrl: null, variants: [v('4', 19), v('8', 34, { inventoryPolicy: 'CONTINUE', inventoryQuantity: 0 })] },
    { id: 'gid://shopify/Product/4', title: 'Secret Prototype Lamp', handle: 'secret-prototype', descriptionHtml: '<p>Not for sale yet.</p>', vendor: 'Lumen', productType: 'Lamps', tags: [], options: [], featuredMedia: null,
      onlineStoreUrl: null, published: false, variants: [v('Default Title', 500)] },
    // still published to the online store, but ARCHIVED (and a DRAFT below): never sold, so never imported or named
    { id: 'gid://shopify/Product/5', title: 'Archived Lantern Lamp', handle: 'archived-lantern', descriptionHtml: '<p>Discontinued.</p>', vendor: 'Lumen', productType: 'Lamps', tags: ['lighting'], options: [], featuredMedia: null,
      onlineStoreUrl: null, status: 'ARCHIVED', variants: [v('Default Title', 59)] },
    { id: 'gid://shopify/Product/6', title: 'Draft Halo Lamp', handle: 'draft-halo', descriptionHtml: '<p>Coming soon.</p>', vendor: 'Lumen', productType: 'Lamps', tags: ['lighting'], options: [], featuredMedia: null,
      onlineStoreUrl: null, status: 'DRAFT', variants: [v('Default Title', 99)] },
  ];
  const collections = [
    { id: 'gid://shopify/Collection/1', title: 'Lamps', handle: 'lamps', descriptionHtml: '<p>Desk and floor lamps.</p>', products: ['aurora-desk-lamp', 'nimbus-floor-lamp', 'secret-prototype', 'archived-lantern', 'draft-halo'] },
    { id: 'gid://shopify/Collection/2', title: 'Bulbs', handle: 'bulbs', descriptionHtml: '', products: ['ember-bulb-pack'] },
  ];
  const pages = [
    { id: 'gid://shopify/Page/1', title: 'About us', handle: 'about-us', body: '<p>Lumen makes lamps in Portland since 2009.</p>' },
    { id: 'gid://shopify/Page/2', title: 'FAQ', handle: 'faq', body: '<h2>Do you ship to Canada?</h2><p>Yes, in 5 to 8 business days.</p>' },
    { id: 'gid://shopify/Page/3', title: 'Contact', handle: 'contact', body: '<p>Email hello@lumen.example.</p>' },
    { id: 'gid://shopify/Page/4', title: 'Warranty', handle: 'warranty', body: '<p>Every lamp has a 2-year warranty.</p>' },
    { id: 'gid://shopify/Page/5', title: 'Draft launch plan', handle: 'draft-launch', body: '<p>Internal: launch on May 1.</p>', published: false },
  ];
  const articles = Array.from({ length: 6 }, (_, i) => ({ id: `gid://shopify/Article/${i + 1}`, title: `Lighting tip ${i + 1}`, handle: `lighting-tip-${i + 1}`, body: `<p>Tip ${i + 1}: use warm bulbs in living rooms.</p>`,
    tags: ['tips'], blog: { title: 'Journal', handle: 'journal' } }));
  articles.push({ id: 'gid://shopify/Article/99', title: 'Unpublished draft', handle: 'draft', body: '<p>Draft.</p>', tags: [], blog: { title: 'Journal', handle: 'journal' }, published: false });
  const policy = (type, title, body) => ({ type, title, body });
  const policies = [policy('REFUND_POLICY', 'Refund policy', '<p>Returns are accepted within 30 days.</p>'), policy('SHIPPING_POLICY', 'Shipping policy', '<p>We ship in 2 business days.</p>'),
    policy('PRIVACY_POLICY', 'Privacy policy', '<p>We never sell your data.</p>'), policy('TERMS_OF_SERVICE', 'Terms of service', '<p>These terms apply to every order.</p>'), policy('CONTACT_INFORMATION', 'Contact', '')];
  return { products, collections, pages, articles, policies };
}

export async function startFakeShopify({ clientId = 'test-client-id', clientSecret = 'test-client-secret', partnerToken = 'partner-token', appGid = 'gid://shopify/App/777' } = {}) {
  const shops = new Map(); // shop → state
  const calls = [];
  const events = []; // App Events usage events Shopify took (one per idempotency key)
  const knobs = { eventsFailNext: 0 };
  const eventTokens = new Set();
  const tokens = new Map(); // access token → shop
  // brand logos served at /cdn/<name>
  const images = new Map([['brand-square.png', { type: 'image/png', body: pngBytes(96, 96, [15, 118, 110], [255, 255, 255]) }],
    ['brand-wide.png', { type: 'image/png', body: pngBytes(300, 100, [15, 118, 110]) }],
    ['brand-script.svg', { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect width="10" height="10"/></svg>') }]]);
  const shopState = (shop) => {
    if (!shops.has(shop)) {
      shops.set(shop, { id: `gid://shopify/Shop/${100 + shops.size}`, name: 'Lumen Test Shop', primaryDomain: shop, subscription: null, adminSubs: [], metafields: {}, pixel: null,
        installationId: `gid://shopify/AppInstallation/${500 + shops.size}`, refresh: null, expiresIn: 3600, failPartner: false, failPixel: false,
        // the scopes granted at install, and the store's content counts (Admin API *Count queries, shopPolicies)
        scope: 'write_pixels,read_customer_events', content: defaultContent(), password: true, throttleOnce: false, currency: 'USD', pageSize: null,
        // the store's brand settings (Settings > Brand): a teal primary colour, a dark teal secondary, a square logo
        brand: { color: { primary: [{ background: '#0F766E', foreground: '#FFFFFF' }], secondary: [{ background: '#134e4a', foreground: '#ffffff' }] }, squareLogo: 'brand-square.png', logo: 'brand-wide.png' } });
    }
    return shops.get(shop);
  };
  const newTokens = (shop, st) => {
    const access = `shpat_${randomBytes(6).toString('hex')}`, refresh = `shprt_${randomBytes(6).toString('hex')}`;
    tokens.set(access, shop); st.refresh = refresh;
    return { access_token: access, refresh_token: refresh, expires_in: st.expiresIn, refresh_token_expires_in: 7776000, scope: st.scope };
  };
  const PUB = (x) => x.published !== false;
  const ACTIVE = (x) => !x.status || x.status === 'ACTIVE';
  /** One page of a connection: cursors are the item's index. */
  const page = (list, vars, first) => {
    const n = Math.min(Number(first) || 50, 250);
    const from = vars.after != null ? Number(vars.after) + 1 : 0;
    const nodes = list.slice(from, from + n);
    return { nodes, pageInfo: { hasNextPage: from + n < list.length, endCursor: nodes.length ? String(from + nodes.length - 1) : null } };
  };
  const firstOf = (query, root) => Number(new RegExp(`${root}\\(first: (\\d+)`).exec(query)?.[1]) || 50;
  const readBody = (req) => new Promise((resolve) => { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => resolve(Buffer.concat(parts).toString('utf8'))); });
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  function admin(shop, st, query, variables) {
    // the Admin API's view of the plan: the admin subscriptions given, else the Partner subscription with its price
    if (/currentAppInstallation\s*{\s*activeSubscriptions/.test(query)) {
      const fromPartner = st.subscription ? [{ id: 'gid://shopify/AppSubscription/1', name: st.subscription.items?.[0]?.description || 'Plan', status: 'ACTIVE', trialDays: 0, createdAt: new Date().toISOString(), currentPeriodEnd: st.subscription.currentBillingCycle?.endTime, test: true,
        lineItems: st.subscription.price == null ? [] : [{ plan: { pricingDetails: { __typename: 'AppRecurringPricing', interval: 'EVERY_30_DAYS', price: { amount: String(st.subscription.price), currencyCode: st.subscription.currency || 'USD' } } } }] }] : [];
      return { currentAppInstallation: { activeSubscriptions: st.adminSubs.length ? st.adminSubs : fromPartner } };
    }
    if (/currentAppInstallation\s*{\s*id\s+metafield/.test(query)) {
      // each metafield(namespace, key) field, aliased (preview: metafield(...)) or not
      const out = { id: st.installationId };
      for (const [, alias, ns, key] of query.matchAll(/(?:(\w+)\s*:\s*)?metafield\(namespace:\s*"([^"]+)",\s*key:\s*"([^"]+)"\)/g)) {
        const v = st.metafields[`${ns}.${key}`];
        out[alias || 'metafield'] = v == null ? null : { value: v };
      }
      return { currentAppInstallation: out };
    }
    if (/currentAppInstallation\s*{\s*id/.test(query)) return { currentAppInstallation: { id: st.installationId } };
    const has = (s) => st.scope.split(',').includes(s) || st.scope.split(',').includes(s.replace(/^read_/, 'write_'));
    const c = st.content;
    if (/productsCount|productVariantsCount|collectionsCount|\bproducts\(|\bcollections\(/.test(query) && !has('read_products')) return { __denied: true };
    if (/pagesCount|\bpages\(|\barticles\(/.test(query) && !has('read_content')) return { __denied: true };
    if (/shopPolicies/.test(query) && !has('read_legal_policies')) return { __denied: true };
    if (/inventoryQuantity/.test(query) && !has('read_inventory')) return { __denied: true };
    if (/onlineStore\s*{\s*passwordProtection/.test(query)) return { onlineStore: { passwordProtection: { enabled: !!st.password } } };
    if (/productsCount\(query: "published_status:published/.test(query)) return { productsCount: { count: c.products.filter(PUB).filter((p) => !/status:active/.test(query) || ACTIVE(p)).length } };
    if (/productVariantsCount/.test(query)) return { productVariantsCount: { count: c.products.filter((p) => PUB(p) && ACTIVE(p)).reduce((n, p) => n + p.variants.length, 0) } };
    if (/collectionsCount/.test(query)) return { collectionsCount: { count: c.collections.filter(PUB).length } };
    if (/pagesCount/.test(query)) return { pagesCount: { count: c.pages.length } };
    const listed = (list) => (/published_status:published/.test(query) ? list.filter(PUB) : list).filter((x) => !/status:active/.test(query) || ACTIVE(x));
    if (/\bcollections\(first/.test(query)) {
      // like Shopify's Collection.products: every member, drafts, archived and unpublished ones included (it takes no query)
      return { collections: page(listed(c.collections).map((x) => { const ps = c.products.filter((p) => x.products.includes(p.handle)); return { ...x, products: { nodes: ps.slice(0, 50).map((p) => ({ id: p.id, title: p.title })) }, productsCount: { count: ps.length } }; }), variables, st.pageSize || firstOf(query, 'collections')) };
    }
    if (/\bproducts\(first/.test(query)) return { products: page(listed(c.products).map((p) => ({ ...p, variants: { nodes: p.variants } })), variables, st.pageSize || firstOf(query, 'products')) };
    if (/\bpages\(first/.test(query)) return { pages: page(listed(c.pages), variables, st.pageSize || firstOf(query, 'pages')) };
    if (/\barticles\(first/.test(query)) return { articles: page(listed(c.articles), variables, st.pageSize || firstOf(query, 'articles')) };
    if (/shopPolicies/.test(query)) return { shop: { shopPolicies: c.policies.map((p) => ({ ...p, url: `https://checkout.example/${shop}/policies/${p.type.toLowerCase().replace(/_/g, '-')}` })) } };
    if (/^\s*{\s*shop\s*{\s*brand\s*{/.test(query)) {
      if (!has('read_brand')) return { __denied: true };
      const b = st.brand;
      const img = (name) => (name ? { originalSrc: /^https?:/.test(name) ? name : `${url}/cdn/${name}` } : null);
      return { shop: { brand: b ? { color: b.color, squareLogo: img(b.squareLogo), logo: img(b.logo) } : null } };
    }
    if (/^\s*{\s*shop\s*{/.test(query)) return { shop: { id: st.id, name: st.name, myshopifyDomain: shop, currencyCode: st.currency, primaryDomain: { host: st.primaryDomain } } };
    if (/metafieldsSet/.test(query)) {
      for (const m of variables.m || []) {
        if (st.refuseMetafields) return { metafieldsSet: { metafields: [], userErrors: [{ field: ['value'], message: 'Metafields are temporarily unavailable' }] } };
        if (m.ownerId !== st.installationId) return { metafieldsSet: { metafields: [], userErrors: [{ field: ['ownerId'], message: 'Owner not found' }] } };
        st.metafields[`${m.namespace}.${m.key}`] = m.value;
      }
      return { metafieldsSet: { metafields: (variables.m || []).map((m) => ({ key: m.key })), userErrors: [] } };
    }
    if (/webPixelCreate/.test(query)) {
      if (st.failPixel) return { webPixelCreate: { webPixel: null, userErrors: [{ code: 'INVALID_SETTINGS', field: ['settings'], message: 'bad' }] } };
      if (st.pixel) return { webPixelCreate: { webPixel: null, userErrors: [{ code: 'TAKEN', field: ['webPixel'], message: 'taken' }] } };
      st.pixel = { id: `gid://shopify/WebPixel/${900 + shops.size}`, settings: JSON.parse(variables.s) };
      return { webPixelCreate: { webPixel: { id: st.pixel.id }, userErrors: [] } };
    }
    if (/webPixelUpdate/.test(query)) { st.pixel.settings = JSON.parse(variables.s); return { webPixelUpdate: { webPixel: { id: st.pixel.id }, userErrors: [] } }; }
    // the store's customers (leads → Customers): found by email or phone, created, tagged
    if (/customers\(first: 1, query:/.test(query)) {
      if (!has('read_customers')) return { __denied: true };
      const m = /^(email|phone):"(.+)"$/.exec(String(variables.q || ''));
      const hit = (st.customers ||= []).find((x) => m && x[m[1]] === m[2]);
      return { customers: { nodes: hit ? [{ id: hit.id }] : [] } };
    }
    if (/customerCreate/.test(query)) {
      if (!has('write_customers')) return { __denied: true };
      const x = { id: `gid://shopify/Customer/${7000 + (st.customers ||= []).length}`, ...variables.input, tags: [...(variables.input.tags || [])] };
      st.customers.push(x);
      return { customerCreate: { customer: { id: x.id }, userErrors: [] } };
    }
    if (/tagsAdd/.test(query)) {
      const x = (st.customers ||= []).find((c) => c.id === variables.id);
      if (x) x.tags = [...new Set([...(x.tags || []), ...variables.tags])];
      return { tagsAdd: { userErrors: x ? [] : [{ message: 'not found' }] } };
    }
    if (/^\s*{\s*webPixel\s*{/.test(query)) return { webPixel: st.pixel ? { id: st.pixel.id } : null };
    return null;
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const raw = await readBody(req);
    let m;
    if ((m = /^\/shops\/([a-z0-9.-]+)\/admin\/oauth\/access_token$/.exec(u.pathname))) {
      const shop = m[1], st = shopState(shop), f = new URLSearchParams(raw);
      calls.push({ kind: 'token', shop, grant: f.get('grant_type'), expiring: f.get('expiring'), requested: f.get('requested_token_type') });
      if (f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret) return json(res, 401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'urn:ietf:params:oauth:grant-type:token-exchange') {
        if (!f.get('subject_token') || f.get('subject_token') === 'expired') return json(res, 400, { error: 'invalid_subject_token' });
        return json(res, 200, newTokens(shop, st));
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (f.get('refresh_token') !== st.refresh) return json(res, 400, { error: 'invalid_grant' });
        return json(res, 200, newTokens(shop, st));
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if ((m = /^\/shops\/([a-z0-9.-]+)\/admin\/api\/[\w-]+\/graphql\.json$/.exec(u.pathname))) {
      const shop = m[1], st = shopState(shop);
      const tok = req.headers['x-shopify-access-token'];
      const body = JSON.parse(raw || '{}');
      calls.push({ kind: 'admin', shop, query: body.query, variables: body.variables });
      if (tokens.get(tok) !== shop) return json(res, 401, { errors: '[API] Invalid API key or access token' });
      // delayMs: every content read waits (the smoke watches a slow import)
      if (st.delayMs && /\b(?:products|collections|pages|articles)\(first/.test(body.query || '')) await new Promise((r) => setTimeout(r, st.delayMs));
      const data = admin(shop, st, body.query, body.variables || {});
      if (!data) return json(res, 200, { errors: [{ message: 'unknown query in the fake' }] });
      if (data.__denied) return json(res, 200, { errors: [{ message: 'Access denied', extensions: { code: 'ACCESS_DENIED' } }] });
      // the leaky bucket: every answer reports its cost; throttleOnce makes the next content read THROTTLED once
      const cost = { requestedQueryCost: 52, actualQueryCost: 12, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1988, restoreRate: 1000 } };
      if (st.throttleOnce && /\b(?:products|collections|pages|articles)\(first/.test(body.query)) {
        st.throttleOnce = false; st.throttled = (st.throttled || 0) + 1;
        return json(res, 200, { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: { ...cost, actualQueryCost: null, throttleStatus: { ...cost.throttleStatus, currentlyAvailable: 2 } } } });
      }
      return json(res, 200, { data, extensions: { cost } });
    }
    if ((m = /^\/partners\/([^/]+)\/api\/[\w-]+\/graphql\.json$/.exec(u.pathname))) {
      const body = JSON.parse(raw || '{}');
      calls.push({ kind: 'partner', org: m[1], variables: body.variables });
      if (req.headers['x-shopify-access-token'] !== partnerToken) return json(res, 401, { errors: [{ message: 'unauthorized' }] });
      if (body.variables?.appId !== appGid) return json(res, 200, { errors: [{ message: 'app not found' }] });
      const st = [...shops.values()].find((x) => x.id === body.variables?.shopId);
      if (st?.failPartner) return json(res, 503, { errors: [{ message: 'unavailable' }] });
      return json(res, 200, { data: { activeSubscription: st?.subscription || null } });
    }
    if (u.pathname === '/auth/access_token' && req.method === 'POST') {
      const b = JSON.parse(raw || '{}');
      calls.push({ kind: 'events-token' });
      if (!req.headers['user-agent']) return json(res, 403, { error: 'You do not have permission to access this website' });
      if (b.grant_type !== 'client_credentials' || b.client_id !== clientId || b.client_secret !== clientSecret) return json(res, 401, { error: 'invalid_client' });
      const t = `evt_${randomBytes(6).toString('hex')}`; eventTokens.add(t);
      return json(res, 200, { access_token: t, token_type: 'Bearer' });
    }
    if ((m = /^\/app\/([\w-]+)\/events$/.exec(u.pathname)) && req.method === 'POST') {
      if (!eventTokens.has(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: { code: 'unauthorized' } });
      if (knobs.eventsFailNext > 0) { knobs.eventsFailNext--; return json(res, 503, { error: { code: 'unavailable' } }); }
      const b = JSON.parse(raw || '{}');
      if (!b.idempotency_key || String(b.idempotency_key).length > 64) return json(res, 400, { error: { code: 'invalid_idempotency_key' } });
      if (!events.some((e) => e.idempotency_key === b.idempotency_key)) events.push({ ...b, version: m[1] });
      return json(res, 202, { status: 'accepted' });
    }
    if ((m = /^\/cdn\/([\w.-]+)$/.exec(u.pathname)) && req.method === 'GET') {
      calls.push({ kind: 'cdn', name: m[1] });
      const im = images.get(m[1]);
      if (!im) return json(res, 404, { errors: 'not found' });
      res.writeHead(200, { 'content-type': im.type, 'content-length': String(im.body.length) });
      return res.end(im.body);
    }
    json(res, 404, { errors: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, calls, shops, shop: shopState, images, clientId, clientSecret, partnerToken, appGid, events, knobs,
    /** Environment for a KnowBot server that talks to this fake. */
    env: (extra = {}) => ({ KNOWBOT_SHOPIFY_CLIENT_ID: clientId, KNOWBOT_SHOPIFY_CLIENT_SECRET: clientSecret, KNOWBOT_SHOPIFY_ADMIN_BASE: `${url}/shops`,
      KNOWBOT_SHOPIFY_PARTNER_BASE: `${url}/partners`, KNOWBOT_SHOPIFY_PARTNER_ORG_ID: '1234', KNOWBOT_SHOPIFY_PARTNER_TOKEN: partnerToken, KNOWBOT_SHOPIFY_APP_GID: appGid,
      KNOWBOT_SHOPIFY_INSTALL_URL: 'https://apps.shopify.com/knowbot', KNOWBOT_SHOPIFY_EVENTS_BASE: url,
      KNOWBOT_SHOPIFY_EVENTS_CLIENT_ID: clientId, KNOWBOT_SHOPIFY_EVENTS_CLIENT_SECRET: clientSecret, ...extra }),
    /** An active Partner API subscription (Shopify App Pricing). */
    activeSub: ({ trialDays = 0, name = 'Pro', cancelAtEnd = false, price = 649, currency = 'USD' } = {}) => ({ billingPeriod: 'MONTHLY', cancelAtEndOfCycle: cancelAtEnd, price, currency,
      trialEndsAt: trialDays ? new Date(Date.now() + trialDays * 86400000).toISOString() : null, currentBillingCycle: { startTime: new Date().toISOString(), endTime: new Date(Date.now() + 30 * 86400000).toISOString() },
      items: [{ handle: name.toLowerCase(), description: name }] }),
    /**
     * The "KnowBot + Phone" plan: the base fee and the three usage meters (handles as server/appevents.mjs defaults).
     * trial: a free trial still running (no billing cycle: Shopify bills no usage); yearly: an annual plan.
     */
    phoneSub: ({ trial = false, price = 649, number = '11.38', minute = '0.0102', text = '0.0100', cycleStart = Date.now() - 86400000 } = {}) => ({ billingPeriod: 'MONTHLY', cancelAtEndOfCycle: false, price, currency: 'USD',
      trialEndsAt: trial ? new Date(Date.now() + 7 * 86400000).toISOString() : null,
      currentBillingCycle: trial ? null : { startTime: new Date(cycleStart).toISOString(), endTime: new Date(cycleStart + 30 * 86400000).toISOString() },
      items: [{ handle: 'knowbot-phone', description: 'KnowBot + Phone', price: { __typename: 'FlatRatePrice', amount: String(price) } },
        { handle: 'phone_number', description: 'Phone number', price: { __typename: 'FlatRatePrice', amount: number } },
        { handle: 'call_minute', description: 'Call minutes', price: { __typename: 'FlatRatePrice', amount: minute } },
        { handle: 'text_segment', description: 'Text segments', price: { __typename: 'FlatRatePrice', amount: text } }] }),
    close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  };
}
