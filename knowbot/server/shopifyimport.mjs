// The Shopify app's store import from the Admin GraphQL API (server/shopify.mjs runs it for a shop's bot).
//
// It has the same contract as the website importer (server/storeimport.mjs importStore), so trials.mjs runs it as the
// bot's website import job unchanged: the same events (detect, plan, found, reading, building, built), the same
// onFiles batches (one page kind per batch) of the same files (site/<host>/<kind>/<slug>.md, "# <title> · <url>",
// "Source: <url>"), the same product cards, and the same report. Nothing is read from the storefront, so a store
// behind its storefront password (every development store, and a store before launch) imports all the same.
//
// What is read (API version 2026-10, the app's read_products, read_content and read_legal_policies scopes):
//   products     products(query: "published_status:published AND status:active"): title, handle, descriptionHtml, vendor,
//                productType, tags, options, variants (title, sku, price, compareAtPrice, availableForSale; inventoryPolicy
//                and inventoryQuantity only with read_inventory), onlineStoreUrl, featured image (alt, URL)
//   collections  collections(query: "published_status:published"): title, descriptionHtml, handle, its products (id, title).
//                Collection.products lists every member, drafts, archived and unpublished ones too (it takes no query),
//                so a collection only names the products the import itself read (published to the online store and
//                ACTIVE); each product's file and card also carry the collections it is in (category asks match them).
//                onlineStoreUrl is no test: it is null for every product of a password-protected store.
//   pages        pages(query: "published_status:published"): title, body, handle
//   blog         articles(query: "published_status:published"): title, body, tags, handle, blog title and handle
//   policies     shop.shopPolicies (with a body): type, title, body, url
//   currency     shop.currencyCode, when the caller does not know it (every price is said with it)
// Every item cites its storefront page: https://<primary domain>/products/<handle>, /collections/<handle>,
// /pages/<handle>, /blogs/<blog>/<handle>, /policies/<…>.
//
// Counts (countAll) use the same filters, so the app home's step 1 numbers and the imported totals agree.
//
// Docs (read 2026-12):
//   https://shopify.dev/docs/api/admin-graphql/2026-10/queries/products              published_status filter
//   https://shopify.dev/docs/api/admin-graphql/2026-10/queries/pages
//   https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Article
//   https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ShopPolicy
//   https://shopify.dev/docs/api/usage/limits#rate-limits                            cost, throttleStatus, THROTTLED
//   https://shopify.dev/docs/api/usage/pagination-graphql                            cursors
import { productDoc, productCardOf, renderMarkdown, slugOf, htmlToText, escapeText, headText, FILE_OVERHEAD } from './storeimport.mjs';

export const ADMIN_KINDS = Object.freeze(['product', 'collection', 'page', 'blog', 'policy']);
/** What each kind needs from the app's granted scopes. */
export const KIND_SCOPE = Object.freeze({ product: 'read_products', collection: 'read_products', page: 'read_content', blog: 'read_content', policy: 'read_legal_policies' });
export const ADMIN_CAPS = Object.freeze({ product: 10000, collection: 250, page: 250, blog: 250, policy: 20 });
const PUBLISHED = 'published_status:published';
// products: published to the online store (published_status) and ACTIVE (a draft or archived product is never sold,
// "Shopify only displays products with an ACTIVE status in online stores": the products query docs)
const LISTED = `${PUBLISHED} AND status:active`;

export class AdminImportError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

/** A granted scope list ("read_products,write_pixels") → can(scope) (a write_ scope implies its read_). */
export function scopeCheck(scope) {
  const granted = new Set(String(scope || '').split(',').map((x) => x.trim()).filter(Boolean));
  return (s) => granted.has(s) || granted.has(s.replace(/^read_/, 'write_'));
}
/** The kinds this grant can read from the Admin API. */
export const kindsAllowed = (scope) => { const can = scopeCheck(scope); return ADMIN_KINDS.filter((k) => can(KIND_SCOPE[k])); };

// ---------------------------------------------------------------- queries
const Q = {
  productsCount: `query { productsCount(query: "${LISTED}", limit: null) { count } }`,
  variantsCount: '{ productVariantsCount { count } }',
  collectionsCount: `query { collectionsCount(query: "${PUBLISHED}", limit: null) { count } }`,
  pageIds: `query ($after: String) { pages(first: 250, after: $after, query: "${PUBLISHED}") { nodes { id } pageInfo { hasNextPage endCursor } } }`,
  articleIds: `query ($after: String) { articles(first: 250, after: $after, query: "${PUBLISHED}") { nodes { id } pageInfo { hasNextPage endCursor } } }`,
  policies: '{ shop { shopPolicies { type title body url } } }',
  currency: '{ shop { currencyCode } }',
  productIds: `query ($after: String) { products(first: 250, after: $after, query: "${LISTED}", sortKey: ID) { nodes { id } pageInfo { hasNextPage endCursor } } }`,
  products: (inv) => `query ($after: String) { products(first: 50, after: $after, query: "${LISTED}", sortKey: ID) { nodes { id title handle descriptionHtml vendor productType tags onlineStoreUrl
    options { name values } featuredMedia { alt preview { image { url altText } } }
    variants(first: 100) { nodes { title sku price compareAtPrice availableForSale${inv ? ' inventoryPolicy inventoryQuantity' : ''} } } }
    pageInfo { hasNextPage endCursor } } }`,
  collections: `query ($after: String) { collections(first: 50, after: $after, query: "${PUBLISHED}", sortKey: ID) { nodes { id title handle descriptionHtml
    products(first: 50) { nodes { id title } } productsCount { count } } pageInfo { hasNextPage endCursor } } }`,
  pages: `query ($after: String) { pages(first: 50, after: $after, query: "${PUBLISHED}", sortKey: ID) { nodes { id title handle body } pageInfo { hasNextPage endCursor } } }`,
  articles: `query ($after: String) { articles(first: 50, after: $after, query: "${PUBLISHED}", sortKey: ID) { nodes { id title handle body tags blog { title handle } } pageInfo { hasNextPage endCursor } } }`,
};

/** Every page of a connection (cursor pagination), up to `max` nodes. */
async function* paged(gql, query, pick, { max = Infinity, signal } = {}) {
  let after = null, n = 0;
  for (let i = 0; i < 1000; i++) {
    if (signal?.aborted) throw new AdminImportError('aborted', 'aborted');
    const conn = pick(await gql(query, { after }));
    const nodes = Array.isArray(conn?.nodes) ? conn.nodes : [];
    for (const x of nodes) { if (n >= max) return; n++; yield x; }
    if (!conn?.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) return;
    after = conn.pageInfo.endCursor;
  }
}
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : null);
const hasBody = (p) => !!String(p?.body || '').replace(/<[^>]*>/g, '').trim();

/**
 * What the store has, per kind, with the same filters as the import: { product, collection, page, blog, policy,
 * variants?, policyTypes? }. Only the kinds the grant can read; a count Shopify does not return is left out.
 */
export async function countAll(gql, { scope, log = () => {}, signal } = {}) {
  const allowed = new Set(kindsAllowed(scope));
  const out = {};
  const one = async (key, fn) => { try { const v = await fn(); if (v != null) out[key] = v; } catch (e) { if (e?.code === 'aborted') throw e; log(`${key} count: ${e.message}`); } };
  const countIds = async (query, root) => { let n = 0; for await (const _ of paged(gql, query, (d) => d?.[root], { signal })) n++; return n; };
  if (allowed.has('product')) {
    await one('product', async () => num((await gql(Q.productsCount))?.productsCount?.count));
    await one('variants', async () => num((await gql(Q.variantsCount))?.productVariantsCount?.count));
    await one('collection', async () => num((await gql(Q.collectionsCount))?.collectionsCount?.count));
  }
  if (allowed.has('page')) {
    await one('page', () => countIds(Q.pageIds, 'pages'));
    await one('blog', () => countIds(Q.articleIds, 'articles'));
  }
  if (allowed.has('policy')) {
    await one('policyTypes', async () => {
      const list = (await gql(Q.policies))?.shop?.shopPolicies;
      return Array.isArray(list) ? list.filter(hasBody).map((p) => String(p.type || '')).filter(Boolean).slice(0, ADMIN_CAPS.policy) : null;
    });
    if (out.policyTypes) out.policy = out.policyTypes.length;
  }
  for (const k of ADMIN_KINDS) if (out[k] != null) out[k] = Math.min(out[k], ADMIN_CAPS[k]);
  return out;
}

// ---------------------------------------------------------------- documents
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : s);
const plain = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const textOf = (html) => htmlToText(String(html || ''), { main: false, minLevel: 3 });

/** A product node → its product record (storeimport's feed shape: productDoc and productCardOf read it). */
export function productRecord(p, { base, currency = null, inventory = false } = {}) {
  const url = `${base}/products/${encodeURIComponent(p.handle)}`;
  const vs = Array.isArray(p.variants?.nodes) ? p.variants.nodes : [];
  const prices = vs.map((v) => num(v.price)).filter((x) => x != null);
  const img = p.featuredMedia?.preview?.image || null;
  return {
    title: p.title, url, brand: p.vendor || null, type: p.productType || null, currency,
    price: prices.length ? Math.min(...prices) : null, priceMax: prices.length ? Math.max(...prices) : null,
    compareAt: vs.length === 1 ? num(vs[0].compareAtPrice) : null, sku: vs.length === 1 ? vs[0].sku || null : null,
    availability: vs.length ? (vs.some((v) => v.availableForSale !== false) ? 'in stock' : 'out of stock') : null,
    variants: vs.length > 1 ? vs.map((v) => ({ title: v.title, price: v.price, sku: v.sku, available: v.availableForSale !== false })) : [],
    options: (p.options || []).filter((o) => o?.name && Array.isArray(o.values) && o.values.length > 1).map((o) => ({ name: o.name, values: o.values })),
    tags: Array.isArray(p.tags) ? p.tags : [], collections: Array.isArray(p.collections) ? p.collections : [], descriptionHtml: p.descriptionHtml || '',
    image: img?.url || null, imageAlt: plain(p.featuredMedia?.alt || img?.altText || '') || null,
    stock: inventory ? vs.map((v) => ({ title: v.title, qty: num(v.inventoryQuantity), continues: String(v.inventoryPolicy || '').toUpperCase() === 'CONTINUE' })) : null,
  };
}
export function productDocOf(rec) {
  const d = productDoc(rec);
  const name = plain(rec.title) || 'Untitled product';
  const extra = [];
  if (rec.collections?.length) extra.push(`- ${name} collections: ${rec.collections.slice(0, 20).map(plain).join(', ')}`);
  if (rec.imageAlt) extra.push(`- ${name} photo: ${clip(rec.imageAlt, 300)}`);
  if (extra.length) d.sections.push({ heading: 'Details', text: escapeText(extra.join('\n')) });
  if (rec.stock?.length) {
    const lines = rec.stock.filter((s) => s.qty != null).slice(0, 100).map((s) => {
      const vt = !s.title || /^default( title)?$/i.test(s.title) ? name : `${name} ${plain(s.title)}`;
      return `- ${vt}: ${s.qty > 0 ? `${s.qty} in stock` : 'none in stock'}${s.continues ? ' (can still be ordered when out of stock)' : ''}`;
    });
    if (lines.length) d.sections.push({ heading: 'Stock', text: escapeText(lines.join('\n')) });
  }
  return d;
}
/**
 * A collection's page. listed(product node) → whether the store sells it (the import read it: published to the online
 * store and ACTIVE); without it every member is named (Collection.products also lists drafts, archived and hidden ones).
 */
export function collectionDoc(c, { base, listed = null }) {
  const url = `${base}/collections/${encodeURIComponent(c.handle)}`;
  const sections = [];
  const desc = textOf(c.descriptionHtml);
  if (desc) sections.push({ heading: null, text: clip(desc, 12000) });
  const nodes = c.products?.nodes || [];
  const titles = nodes.filter((p) => !listed || listed(p)).map((p) => plain(p.title)).filter(Boolean);
  const total = num(c.productsCount?.count);
  if (titles.length) {
    // the members past the first 50 were not checked, so they are only "more" (never a count that could include hidden ones)
    const more = total != null && total > nodes.length ? '\n- …and more' : '';
    sections.push({ heading: 'Products in this collection', text: escapeText(`${titles.map((t) => `- ${t}`).join('\n')}${more}`) });
  }
  if (!sections.length) sections.push({ heading: null, text: escapeText(`${plain(c.title)} is a collection in this store.`) });
  return { kind: 'collection', url, title: plain(c.title) || 'Collection', sections };
}
export function pageDoc(p, { base }) {
  const url = `${base}/pages/${encodeURIComponent(p.handle)}`;
  const body = textOf(p.body);
  return { kind: 'page', url, title: plain(p.title) || 'Page', sections: body ? [{ heading: null, text: clip(body, 20000) }] : [] };
}
export function articleDoc(a, { base }) {
  const url = `${base}/blogs/${encodeURIComponent(a.blog?.handle || 'news')}/${encodeURIComponent(a.handle)}`;
  const meta = [a.blog?.title ? `Blog: ${plain(a.blog.title)}.` : null, a.tags?.length ? `Tags: ${a.tags.slice(0, 30).map(plain).join(', ')}.` : null].filter(Boolean).join(' ');
  const body = textOf(a.body);
  const sections = [];
  if (meta) sections.push({ heading: null, text: escapeText(meta) });
  if (body) sections.push({ heading: null, text: clip(body, 20000) });
  return { kind: 'blog', url, title: plain(a.title) || 'Blog post', sections };
}
export function policyDoc(p, { base }) {
  let path = '';
  try { path = new URL(String(p.url)).pathname; } catch { /* built below */ }
  if (!/^\/policies\/[\w-]+$/.test(path)) path = `/policies/${String(p.type || 'policy').toLowerCase().replace(/_/g, '-')}`;
  const body = textOf(p.body);
  return { kind: 'policy', url: `${base}${path}`, title: plain(p.title) || 'Policy', sections: body ? [{ heading: null, text: clip(body, 20000) }] : [] };
}

// ---------------------------------------------------------------- the import
const displayPart = (s) => String(s ?? '').replace(/[\0-\x1f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 60).trim();

/**
 * importStore's contract, from the Admin API.
 *   gql(query, variables) → data   throttle-aware, throws AdminImportError {code: 'access_denied'} for a missing scope
 *   base       https://<primary domain>   every item's storefront URL starts here
 *   scope      the granted scopes (which kinds can be read)
 *   kinds      null (every kind) or a list (storeimport KINDS names; only product, collection, page, blog, policy apply)
 * → { platform: 'shopify', api: 'admin', base, host, name, plan, files, counts, report, capped, skipped, warnings }
 */
export async function importShopifyAdmin({ gql, base, name = null, currency = null, scope = '', kinds = null, signal, onEvent = () => {}, onFiles = null,
  remainingBytes = Infinity, skip = null, batchFiles = 40 } = {}) {
  const emit = (ev, d) => { try { onEvent(ev, d); } catch { /* a listener never stops the import */ } };
  const host = new URL(base).hostname.toLowerCase();
  const can = scopeCheck(scope);
  const want = (k) => (!kinds || kinds.includes(k)) && ADMIN_KINDS.includes(k);
  const kindsList = ADMIN_KINDS.filter(want);
  const missing = kindsList.filter((k) => !can(KIND_SCOPE[k]));
  if (missing.length) throw new AdminImportError('access_denied', `The app cannot read ${missing.join(', ')} yet.`, { missing });
  const inventory = can('read_inventory');
  const report = { found: {}, read: {}, written: {}, already: {}, skipped: { failed: 0, robots: 0, notFound: 0 }, timeUp: false,
    leftOut: { time: {}, quota: {}, cap: {}, excluded: {}, failed: {} }, enriched: 0, productPagesRead: 0, via: 'admin' };
  const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
  try {
    emit('detect', { platform: 'shopify', api: 'admin', base, name });
    // prices carry the store's currency ("949.95 USD", and the card's "$949.95"): read it when the caller has none
    if (!/^[A-Z]{3}$/.test(String(currency || ''))) {
      try { const c = (await gql(Q.currency))?.shop?.currencyCode; currency = /^[A-Z]{3}$/.test(String(c || '')) ? c : null; } catch (e) { if (e?.code === 'aborted') throw e; currency = null; }
    }
    const counts = await countAll(gql, { scope, signal });
    const plan = Object.fromEntries(ADMIN_KINDS.map((k) => [k, Number(counts[k]) || 0]));
    for (const k of ['faq', 'help', 'pdf']) plan[k] = 0;
    for (const k of ADMIN_KINDS) if (!want(k) && plan[k]) report.leftOut.excluded[k] = plan[k];
    const total = Object.values(plan).reduce((a, b) => a + b, 0);
    report.found = { ...plan };
    emit('plan', { counts: plan, samples: {}, total, robots: null, helpdesks: [], feedTotal: plan.product, candidates: total, upTo: null, approx: false, via: 'admin', ...(kinds ? { kinds: [...kinds] } : {}) });
    emit('found', { products: plan.product, pages: plan.page, policies: plan.policy, faqs: 0, help: 0, pdfs: 0, collections: plan.collection, blog: plan.blog });

    // resume: items an interrupted run already wrote (by URL or file path) are skipped
    const skipUrls = new Set(skip?.urls || []), skipPaths = new Set((skip?.paths || []).map((x) => String(x).toLowerCase()));
    const label = displayPart(name) || displayPart(host) || 'Store';
    const taken = new Set();
    let used = 0, filesN = 0, announced = false, lastReading = 0;
    const batches = new Map();
    const out = [];
    const flush = async (kind) => { const b = batches.get(kind); if (!b?.length) return; batches.delete(kind); if (onFiles) await onFiles({ kind, files: b }); };
    const progress = (kind) => {
      inc(report.read, kind);
      const t = Date.now();
      if (t - lastReading < 200) return;
      lastReading = t;
      const done = report.read[kind] + (report.already[kind] || 0);
      emit('reading', { kind, done, total: Math.max(plan[kind] || 0, done), read: { ...report.read } });
    };
    async function write(doc, card = null) {
      if (!doc.sections.some((s) => String(s.text || '').trim())) { report.skipped.failed++; return; }
      let rel = `site/${host}/${doc.kind}/${slugOf(doc.url)}.md`;
      if (taken.has(rel)) rel = `site/${host}/${doc.kind}/${slugOf(doc.url)}-${taken.size}.md`;
      if (skipUrls.has(doc.url) || skipPaths.has(rel.toLowerCase())) { inc(report.already, doc.kind); return; }
      taken.add(rel);
      const bytes = Buffer.from(renderMarkdown(doc), 'utf8');
      if (used + bytes.length + FILE_OVERHEAD > remainingBytes) { inc(report.leftOut.quota, doc.kind); return; }
      used += bytes.length + FILE_OVERHEAD; filesN++; inc(report.written, doc.kind);
      const title = headText(doc.title);
      const file = { path: rel, name: `${label} · ${displayPart(title) || 'Page'}.md`, title, url: doc.url, kind: doc.kind, host, bytes, mime: 'text/markdown', size: bytes.length, docs: 1 };
      if (card) file.card = card;
      if (!announced) { announced = true; emit('building', { files: [file.name], n: 1 }); }
      if (onFiles) {
        const b = batches.get(doc.kind) || [];
        b.push(file); batches.set(doc.kind, b);
        if (b.length >= (doc.kind === 'product' ? batchFiles : 10)) await flush(doc.kind);
        out.push({ ...file, bytes: undefined });
      } else out.push(file);
    }
    const opts = { base, currency, inventory };
    // best sources first, like the website import: policies, pages, products, collections, blog
    if (want('policy')) {
      const list = ((await gql(Q.policies))?.shop?.shopPolicies || []).filter(hasBody).slice(0, ADMIN_CAPS.policy);
      for (const p of list) { progress('policy'); await write(policyDoc(p, opts)); }
      await flush('policy');
    }
    if (want('page')) { for await (const p of paged(gql, Q.pages, (d) => d?.pages, { max: ADMIN_CAPS.page, signal })) { progress('page'); await write(pageDoc(p, opts)); } await flush('page'); }
    // collections are read first: each product's file and card say which collections it is in, and a collection's page
    // only names the products this import reads (Collection.products also lists drafts, archived and unpublished ones)
    const cols = want('collection') || want('product') ? [] : null;
    if (cols) {
      try { for await (const c of paged(gql, Q.collections, (d) => d?.collections, { max: ADMIN_CAPS.collection, signal })) cols.push(c); }
      catch (e) { if (e?.code === 'aborted' || signal?.aborted || want('collection')) throw e; cols.length = 0; }
    }
    const inCols = new Map();   // product id → collection titles
    for (const c of cols || []) for (const p of c.products?.nodes || []) if (p?.id && plain(c.title)) inCols.set(p.id, [...(inCols.get(p.id) || []), plain(c.title)]);
    const listedIds = new Set();
    if (want('product')) {
      for await (const p of paged(gql, Q.products(inventory), (d) => d?.products, { max: ADMIN_CAPS.product, signal })) {
        progress('product');
        if (p?.id) listedIds.add(p.id);
        const rec = productRecord({ ...p, collections: inCols.get(p.id) || [] }, opts);
        await write(productDocOf(rec), productCardOf(rec, rec.url));
      }
      await flush('product');
    } else if (want('collection')) {
      for await (const p of paged(gql, Q.productIds, (d) => d?.products, { signal })) if (p?.id) listedIds.add(p.id);
    }
    if (want('collection')) {
      const listed = (p) => !!p?.id && listedIds.has(p.id);
      for (const c of cols) { progress('collection'); await write(collectionDoc(c, { ...opts, listed })); }
      await flush('collection');
    }
    if (want('blog')) { for await (const a of paged(gql, Q.articles, (d) => d?.articles, { max: ADMIN_CAPS.blog, signal })) { progress('blog'); await write(articleDoc(a, opts)); } await flush('blog'); }
    if (signal?.aborted) throw new AdminImportError('aborted', 'aborted');
    report.bytes = used;
    report.products = { found: plan.product, read: report.read.product || 0, written: report.written.product || 0 };
    const quotaOut = Object.values(report.leftOut.quota).reduce((a, b) => a + b, 0);
    const capped = quotaOut ? { bytes: { droppedProducts: report.leftOut.quota.product || 0, droppedSections: quotaOut, leftOut: report.leftOut.quota } } : null;
    if (capped) emit('capped', capped);
    const alreadyN = Object.values(report.already).reduce((a, b) => a + b, 0);
    if (!filesN && !alreadyN) throw new AdminImportError(quotaOut ? 'quota' : 'no_content', quotaOut ? 'Your bot is full.' : 'Your store has nothing published to learn from yet.');
    const resultCounts = { products: report.written.product || 0, pages: report.written.page || 0, policies: report.written.policy || 0, faqs: 0, pdfs: 0,
      collections: report.written.collection || 0, blog: report.written.blog || 0 };
    emit('built', { n: filesN, bytes: used, written: report.written, files: out.slice(0, 50).map((x) => ({ name: x.name, path: x.path, bytes: x.size, kind: x.kind })), report });
    return { platform: 'shopify', api: 'admin', base, host, name, plan: { counts: plan, total, helpdesks: [], samples: {}, approx: false, via: 'admin' }, files: out,
      counts: resultCounts, report, capped, skipped: report.skipped, warnings: [] };
  } catch (e) {
    const code = signal?.aborted ? 'aborted' : e?.code || 'upstream';
    emit('error', { code, message: e?.message || 'The store could not be read.' });
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { code });
  }
}
