// A fake Shopify for server/test/shopify*.test.mjs: the token endpoint (token exchange, refresh), the Admin GraphQL
// API (shop, currentAppInstallation, metafieldsSet, webPixelCreate/Update, webPixel), and the Partner API's
// activeSubscription. Plus helpers that sign ID tokens and webhooks the way Shopify does. Never calls the real Shopify.
//
// Routes (base = the returned url):
//   POST /shops/<shop>/admin/oauth/access_token        form: client_id, client_secret, grant_type, …
//   POST /shops/<shop>/admin/api/<version>/graphql.json X-Shopify-Access-Token
//   POST /partners/<org>/api/<version>/graphql.json     X-Shopify-Access-Token (the Partner API token)
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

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

export async function startFakeShopify({ clientId = 'test-client-id', clientSecret = 'test-client-secret', partnerToken = 'partner-token', appGid = 'gid://shopify/App/777' } = {}) {
  const shops = new Map(); // shop → state
  const calls = [];
  const tokens = new Map(); // access token → shop
  const shopState = (shop) => {
    if (!shops.has(shop)) {
      shops.set(shop, { id: `gid://shopify/Shop/${100 + shops.size}`, name: 'Lumen Test Shop', primaryDomain: shop, subscription: null, adminSubs: [], metafields: {}, pixel: null,
        installationId: `gid://shopify/AppInstallation/${500 + shops.size}`, refresh: null, expiresIn: 3600, failPartner: false, failPixel: false,
        // the scopes granted at install, and the store's content counts (Admin API *Count queries, shopPolicies)
        scope: 'write_pixels,read_customer_events', counts: { products: 3, variants: 5, collections: 2, pages: 4, articles: 6, policies: ['REFUND_POLICY', 'SHIPPING_POLICY', 'PRIVACY_POLICY', 'TERMS_OF_SERVICE'] } });
    }
    return shops.get(shop);
  };
  const newTokens = (shop, st) => {
    const access = `shpat_${randomBytes(6).toString('hex')}`, refresh = `shprt_${randomBytes(6).toString('hex')}`;
    tokens.set(access, shop); st.refresh = refresh;
    return { access_token: access, refresh_token: refresh, expires_in: st.expiresIn, refresh_token_expires_in: 7776000, scope: st.scope };
  };
  const readBody = (req) => new Promise((resolve) => { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => resolve(Buffer.concat(parts).toString('utf8'))); });
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  function admin(shop, st, query, variables) {
    if (/currentAppInstallation\s*{\s*activeSubscriptions/.test(query)) return { currentAppInstallation: { activeSubscriptions: st.adminSubs } };
    if (/currentAppInstallation\s*{\s*id/.test(query)) return { currentAppInstallation: { id: st.installationId } };
    const has = (s) => st.scope.split(',').includes(s);
    if (/productsCount|productVariantsCount|collectionsCount/.test(query) && !has('read_products')) return { __denied: true };
    if (/pagesCount|articlesCount/.test(query) && !has('read_content')) return { __denied: true };
    if (/shopPolicies/.test(query) && !has('read_legal_policies')) return { __denied: true };
    if (/productsCount/.test(query)) return { productsCount: { count: st.counts.products } };
    if (/productVariantsCount/.test(query)) return { productVariantsCount: { count: st.counts.variants } };
    if (/collectionsCount/.test(query)) return { collectionsCount: { count: st.counts.collections } };
    if (/pagesCount/.test(query)) return { pagesCount: { count: st.counts.pages } };
    if (/articlesCount/.test(query)) return { articlesCount: { count: st.counts.articles } };
    if (/shopPolicies/.test(query)) return { shop: { shopPolicies: st.counts.policies.map((type) => ({ type })) } };
    if (/^\s*{\s*shop\s*{/.test(query)) return { shop: { id: st.id, name: st.name, myshopifyDomain: shop, primaryDomain: { host: st.primaryDomain } } };
    if (/metafieldsSet/.test(query)) {
      for (const m of variables.m || []) {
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
      const data = admin(shop, st, body.query, body.variables || {});
      if (!data) return json(res, 200, { errors: [{ message: 'unknown query in the fake' }] });
      if (data.__denied) return json(res, 200, { errors: [{ message: 'Access denied', extensions: { code: 'ACCESS_DENIED' } }] });
      return json(res, 200, { data });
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
    json(res, 404, { errors: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, calls, shops, shop: shopState, clientId, clientSecret, partnerToken, appGid,
    /** Environment for a KnowBot server that talks to this fake. */
    env: (extra = {}) => ({ KNOWBOT_SHOPIFY_CLIENT_ID: clientId, KNOWBOT_SHOPIFY_CLIENT_SECRET: clientSecret, KNOWBOT_SHOPIFY_ADMIN_BASE: `${url}/shops`,
      KNOWBOT_SHOPIFY_PARTNER_BASE: `${url}/partners`, KNOWBOT_SHOPIFY_PARTNER_ORG_ID: '1234', KNOWBOT_SHOPIFY_PARTNER_TOKEN: partnerToken, KNOWBOT_SHOPIFY_APP_GID: appGid,
      KNOWBOT_SHOPIFY_INSTALL_URL: 'https://apps.shopify.com/knowbot', ...extra }),
    /** An active Partner API subscription (Shopify App Pricing). */
    activeSub: ({ trialDays = 0, name = 'Pro', cancelAtEnd = false } = {}) => ({ billingPeriod: 'MONTHLY', cancelAtEndOfCycle: cancelAtEnd,
      trialEndsAt: trialDays ? new Date(Date.now() + trialDays * 86400000).toISOString() : null, currentBillingCycle: { startTime: new Date().toISOString(), endTime: new Date(Date.now() + 30 * 86400000).toISOString() },
      items: [{ handle: name.toLowerCase(), description: name }] }),
    close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  };
}
