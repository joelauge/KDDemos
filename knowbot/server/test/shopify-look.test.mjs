// "Chat appearance" in the Shopify app (server/look.mjs, server/shopify.mjs /api/shopify/look*, the storefront's
// GET /v1/channels/:bot → look, GET /api/site/:id/look-logo) and the colour rules it shares with the chat bubble
// (lib/look.js, lib/widget.js resolveLook/applyLook). Fakes only: a fake Shopify (server/test/fake-shopify.mjs) with
// Shop.brand, the fake knowDrive and a local Shopify-shaped storefront. Never calls Shopify.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateLook, publicLook, lookView, lookDefaults } from '../look.mjs';
import { publicSite, brandColors } from '../site.mjs';
import { lookPalette, lookCssVars, contrast, normHex } from '../../lib/look.js';
import { resolveLook, applyLook, avatarHtml } from '../../lib/widget.js';
import { startFakeShopify, signSessionToken, pngBytes } from './fake-shopify.mjs';
import { boot, fakeShop, nextIp, useFakeSpeed, FAST_SPEED } from './trials-helpers.mjs';

delete process.env.KNOWDRIVE_API_KEY;
useFakeSpeed(FAST_SPEED);
const CID = 'test-client-id', SECRET = 'test-client-secret';
const png = (w = 40, h = 40) => `data:image/png;base64,${pngBytes(w, h).toString('base64')}`;
const field = (fn) => { try { fn(); } catch (e) { return e.status === 400 ? e.field : `status ${e.status}`; } return null; };

describe('chat look: colour rules and validation (pure)', () => {
  test('readable text on the accent: white when it reads at 4.5:1, else dark text; links take a readable shade', () => {
    const indigo = lookPalette({ accent: '#4f46e5' });
    assert.equal(indigo.onAccent, '#ffffff');
    assert.deepEqual(indigo.warnings, []);
    const yellow = lookPalette({ accent: '#facc15' });
    assert.equal(yellow.onAccent, '#111827', 'white fails on yellow: dark text');
    assert.ok(contrast(yellow.accent, yellow.onAccent) >= 4.5);
    assert.ok(contrast(yellow.ink, '#f1f5f9') >= 4.5, 'links on the bot bubble read at 4.5:1');
    assert.ok(contrast(yellow.inkDark, '#111a31') >= 4.5, 'and on the dark bubble');
    assert.ok(yellow.warnings.some((w) => w.field === 'accent' && w.ratio < 3), 'a yellow launcher is hard to see on a white page: warned');
    const grey = lookPalette({ accent: '#777777', header: '#777777' });
    assert.deepEqual(grey.warnings.map((w) => w.field).sort(), ['accent', 'header'], 'neither white nor dark text reaches 4.5:1 on mid grey');
    assert.ok(grey.warnings.every((w) => /needs 4\.5:1/.test(w.message) && !/—/.test(w.message)));
    const head = lookPalette({ accent: '#0f766e', header: '#fef3c7' });
    assert.equal(head.onHeader, '#111827');
    assert.equal(lookPalette({}).accent, '#4f46e5', 'the default accent');
  });
  test('CSS custom properties: only names we own, only values built from hex colours', () => {
    const vars = lookCssVars(lookPalette({ accent: '#0f766e', header: '#134e4a' }));
    assert.ok(vars.length >= 10);
    for (const [k, v] of vars) {
      assert.match(k, /^--kb-[a-z0-9-]+$/);
      assert.match(v, /^(?:#[0-9a-f]{6}|rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0?\.\d+\)|0 10px 30px rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0\.35\))$/, `${k}: ${v}`);
    }
    assert.deepEqual(lookCssVars({ accent: 'red; background:url(x)' }), [], 'a palette that is not hex gives nothing');
    assert.deepEqual(lookCssVars({ ...lookPalette({ accent: '#0f766e' }), ink: 'expression(alert(1))' }), []);
  });
  test('validation: hex only, lengths, unknown fields, types; null clears; reset clears everything', () => {
    for (const bad of ['red', '#12345g', '#1234', 'url(x)', 'rgb(1,2,3)', '#0f766e;color:red', 12, true]) {
      assert.equal(field(() => validateLook({ accent: bad })), 'accent', `accent ${bad}`);
      assert.equal(field(() => validateLook({ header: bad })), 'header', `header ${bad}`);
    }
    assert.equal(field(() => validateLook({ title: 'x'.repeat(41) })), 'title');
    assert.equal(field(() => validateLook({ subtitle: 'x'.repeat(61) })), 'subtitle');
    assert.equal(field(() => validateLook({ greeting: 'x'.repeat(201) })), 'greeting');
    assert.equal(field(() => validateLook({ title: 5 })), 'title');
    assert.equal(field(() => validateLook({ colour: '#fff' })), 'colour', 'unknown field');
    assert.equal(field(() => validateLook({ launcherLogo: 'yes' })), 'launcherLogo');
    assert.equal(field(() => validateLook([])), 'body');
    const ok = validateLook({ title: '  Bike   Helper ', subtitle: 'Ask\nabout bikes', greeting: 'Hi there!', accent: '#0F766E', header: '#abc', launcherLogo: true });
    assert.deepEqual(ok, { title: 'Bike Helper', subtitle: 'Ask about bikes', greeting: 'Hi there!', accent: '#0f766e', header: '#aabbcc', launcherLogo: true });
    assert.equal(validateLook({ title: 'x'.repeat(40) }).title.length, 40, '40 characters is allowed');
    assert.deepEqual(validateLook({ title: null, header: '' }, ok), { subtitle: 'Ask about bikes', greeting: 'Hi there!', accent: '#0f766e', launcherLogo: true });
    assert.deepEqual(validateLook({ reset: true }, ok), {});
  });
  test('logo: the Homepage search\'s pipeline: PNG, JPEG or WebP whose bytes are that image, 150 KB at most; never SVG', () => {
    const l = validateLook({ logo: png() }).logo;
    assert.equal(l.type, 'image/png');
    assert.match(l.v, /^[0-9a-f]{12}$/);
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;
    assert.equal(field(() => validateLook({ logo: svg })), 'logo', 'an SVG with a script is refused');
    assert.equal(field(() => validateLook({ logo: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>').toString('base64')}` })), 'logo');
    assert.equal(field(() => validateLook({ logo: `data:image/gif;base64,${Buffer.from('GIF89a....').toString('base64')}` })), 'logo', 'GIF');
    assert.equal(field(() => validateLook({ logo: `data:image/png;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')}` })), 'logo', 'bytes that are not the type it claims');
    assert.equal(field(() => validateLook({ logo: `data:image/png;base64,${Buffer.concat([pngBytes(4, 4), Buffer.alloc(151 * 1024)]).toString('base64')}` })), 'logo', 'over 150 KB');
    assert.equal(field(() => validateLook({ logo: 'https://evil.example/logo.png' })), 'logo', 'a URL is never stored');
  });
  test('public view: hex colours, text and our own logo path only; nothing when nothing was changed', () => {
    assert.equal(publicLook({}, { botId: 'tr_x' }), null);
    assert.equal(publicLook({ updatedAt: '2026-01-01' }, { botId: 'tr_x' }), null);
    const look = validateLook({ title: 'Bike Helper', accent: '#0f766e', logo: png(), launcherLogo: true });
    const p = publicLook(look, { botId: 'tr_abc' });
    assert.equal(p.title, 'Bike Helper');
    assert.match(p.logo.path, /^\/api\/site\/tr_abc\/look-logo\?v=[0-9a-f]{12}$/);
    assert.equal(p.launcherLogo, true);
    for (const v of Object.values(p.colors).filter(Boolean)) assert.match(v, /^#[0-9a-f]{6}$/);
    assert.doesNotMatch(JSON.stringify(p), /base64|data:|iVBOR/, 'never the logo\'s bytes');
    const v = lookView(look, { botId: 'tr_abc', store: 'Lumen Bikes' });
    assert.equal(v.defaults.subtitle, 'Answers from Lumen Bikes');
    assert.equal(v.defaults.title, 'KnowBot');
    assert.doesNotMatch(JSON.stringify(v), /iVBOR/);
    assert.deepEqual(lookDefaults('').subtitle, 'Answers from this store');
  });
  test('the Homepage search takes the chat\'s accent as its brand colour', () => {
    const s = publicSite({ brand: brandColors(null) }, {}, { botId: 'tr_x', accent: '#0f766e' });
    assert.equal(s.brand.color, brandColors('#0f766e').color);
    assert.equal(publicSite({ brand: brandColors('#be185d') }, {}, { botId: 'tr_x' }).brand.color, brandColors('#be185d').color, 'unchanged without one');
  });
  test('the chat bubble: the saved look with the page\'s data-* on top; colours applied as validated custom properties; text escaped', () => {
    const saved = { title: '<img src=x onerror=alert(1)>', subtitle: 'Ask us', colors: { accent: '#0f766e', onAccent: 'red; x: y', ink: 'url(javascript:alert(1))' },
      logo: { path: '/api/site/tr_abc/look-logo?v=0123456789ab' }, launcherLogo: true };
    const l = resolveLook(saved, { accent: 'not a colour', subtitle: 'From the page' }, 'https://agent.example');
    assert.equal(l.subtitle, 'From the page', 'data-subtitle wins');
    assert.equal(l.palette.accent, '#0f766e', 'an invalid data-accent is dropped');
    assert.equal(l.palette.onAccent, '#ffffff', 'text colours are computed again, never taken from the config');
    assert.equal(l.logo, 'https://agent.example/api/site/tr_abc/look-logo?v=0123456789ab');
    assert.equal(resolveLook({ logo: { path: 'https://evil.example/x.png' } }, {}, 'https://agent.example').logo, null, 'only our own logo path');
    assert.equal(resolveLook({ logo: { path: '//evil.example/api/site/tr_a/look-logo?v=0123456789ab' } }, {}, 'https://agent.example').logo, null);
    assert.equal(resolveLook(null, { accent: '#ABC' }, '').palette.accent, '#aabbcc', 'data-accent alone');
    assert.equal(resolveLook({}, {}, '').palette, null, 'no colours: the theme\'s own');
    const set = {};
    const cls = new Set();
    const root = { style: { setProperty: (k, v) => { set[k] = v; } }, classList: { add: (c) => cls.add(c) } };
    applyLook(root, resolveLook({ colors: { accent: '#0f766e', header: '#134e4a' } }, {}, ''));
    assert.ok(cls.has('kb-look') && cls.has('kb-look-head'));
    assert.equal(set['--kb-accent'], '#0f766e');
    assert.equal(set['--kb-head-bg'], '#134e4a');
    assert.equal(set['--kb-head-fg'], '#ffffff');
    for (const [k, v] of Object.entries(set)) { assert.match(k, /^--kb-/); assert.doesNotMatch(v, /[;{}<>]|url\(|expression/i); }
    assert.equal(avatarHtml(saved.title, null), '<div class="kb-avatar" aria-hidden="true">&lt;</div>');
    assert.doesNotMatch(avatarHtml('x', 'https://a.example/x"><script>'), /"><script>/, 'the logo URL is escaped');
    assert.equal(normHex(' #0F766E '), '#0f766e');
  });
});

describe('chat look in the Shopify app (fake Shopify)', () => {
  let F, store, S;
  const SHOP = 'look-test.myshopify.com', OTHER = 'other-look.myshopify.com', BRAND = 'brand-look.myshopify.com';
  const tok = (shop = SHOP, extra = {}) => signSessionToken({ shop, clientId: CID, secret: SECRET, ...extra });
  const call = (p, token, { method = 'GET', body } = {}) => S.api(`/api/shopify/${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': nextIp(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const json = async (r, status = 200) => { const j = await r.json(); assert.equal(r.status, status, JSON.stringify(j)); return j; };
  const bots = {};
  before(async () => {
    F = await startFakeShopify({ clientId: CID, clientSecret: SECRET });
    store = await fakeShop();
    S = await boot({ env: F.env(), studio: { storeNet: { allowAddresses: ['127.0.0.1'], allowPorts: 'any', paceMs: 0 }, storeRetryMs: 20, productImageMissMs: 0, shopifyStorefrontUrl: () => store.base } });
    for (const [s, name] of [[SHOP, 'Lumen Bikes'], [OTHER, 'Other Shop'], [BRAND, 'Brand Shop']]) {
      const st = F.shop(s);
      st.name = name; st.password = false; st.primaryDomain = s.replace('.myshopify.com', '.example'); st.subscription = F.activeSub({ name: 'Pro' });
    }
    F.shop(BRAND).scope = 'write_pixels,read_customer_events,read_brand';
  });
  after(async () => { await S.close(); await store.close(); await F.close(); });

  const ROUTES = [['look', 'GET'], ['look', 'PUT'], ['look/logo', 'POST'], ['look/logo', 'DELETE'], ['look/brand', 'POST']];
  test('every look route needs a valid Shopify session token (401 with the retry header)', async () => {
    for (const [p, method] of ROUTES) {
      const body = method === 'GET' || method === 'DELETE' ? undefined : {};
      let r = await call(p, null, { method, body });
      assert.equal(r.status, 401, `${method} ${p}`);
      assert.equal(r.headers.get('x-shopify-retry-invalid-session-request'), '1');
      r = await call(p, signSessionToken({ shop: SHOP, clientId: CID, secret: 'wrong' }), { method, body });
      assert.equal(r.status, 401, `${method} ${p}: a bad signature`);
      r = await call(p, tok(SHOP, { expIn: -120 }), { method, body });
      assert.equal(r.status, 401, `${method} ${p}: expired`);
    }
  });
  test('before Build: no bot, nothing to read or write (404)', async () => {
    const j = await json(await call('look', tok()), 404);
    assert.equal(j.error.code, 'no_bot');
  });
  test('Build: each shop gets its own bot; GET look shows the defaults', async () => {
    for (const s of [SHOP, OTHER, BRAND]) {
      await json(await call('session', tok(s), { method: 'POST', body: {} }));
      bots[s] = (await json(await call('build', tok(s), { method: 'POST', body: {} }))).bot.id;
    }
    const v = await json(await call('look', tok()));
    assert.deepEqual([v.title, v.subtitle, v.greeting, v.accent, v.header, v.logo, v.launcherLogo], [null, null, null, null, null, null, false]);
    assert.deepEqual(v.defaults, { title: 'KnowBot', subtitle: 'Answers from Lumen Bikes', greeting: 'Hi! Ask me anything about Lumen Bikes. Every answer shows where it came from.', accent: '#4f46e5', header: null });
    assert.equal(v.palette.accent, '#4f46e5');
    assert.equal(v.limits.title, 40);
    assert.equal(v.brand.available, false, 'the app has no read_brand scope');
    const pub = await json(await S.api(`/v1/channels/${bots[SHOP]}`, { headers: { 'x-forwarded-for': nextIp() } }));
    assert.equal(pub.look, null, 'nothing changed: the storefront keeps its defaults');
  });
  test('PUT validates strictly (400 with the field) and saves nothing on a bad value', async () => {
    const bad = [[{ accent: 'red' }, 'accent'], [{ header: '#12345g' }, 'header'], [{ accent: 'url(javascript:alert(1))' }, 'accent'], [{ title: 'x'.repeat(41) }, 'title'],
      [{ subtitle: 'x'.repeat(61) }, 'subtitle'], [{ greeting: 'x'.repeat(201) }, 'greeting'], [{ font: 'Comic Sans' }, 'font'], [{ logo: png() }, 'logo'], [{ title: 'Ok', accent: 'blue' }, 'accent']];
    for (const [body, f] of bad) {
      const j = await json(await call('look', tok(), { method: 'PUT', body }), 400);
      assert.equal(j.error.code, 'bad_request');
      assert.equal(j.error.field, f, JSON.stringify(body));
    }
    assert.equal((await json(await call('look', tok()))).title, null, 'nothing saved');
  });
  let v1;
  test('PUT saves text and colours; the palette and its warnings come back', async () => {
    v1 = await json(await call('look', tok(), { method: 'PUT', body: { title: 'Bike <b>Helper</b>', subtitle: 'Answers from the Lumen crew', greeting: 'Hi! Ask about bikes, sizes and shipping.', accent: '#FACC15', header: '#134e4a' } }));
    assert.equal(v1.title, 'Bike <b>Helper</b>', 'stored as text; escaped where shown');
    assert.equal(v1.accent, '#facc15');
    assert.equal(v1.palette.onAccent, '#111827', 'dark text on yellow');
    assert.ok(v1.palette.warnings.some((w) => w.field === 'accent'), 'a weak pair is warned about');
    assert.equal(v1.palette.onHeader, '#ffffff');
    const T = S.kb.studio.trials.get(bots[SHOP]);
    assert.equal(T.spec.look.title, 'Bike <b>Helper</b>', 'stored with the bot');
  });
  test('the logo: uploaded through the logo pipeline, served from our own origin as bytes; bad ones refused', async () => {
    const svgScript = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;
    for (const logo of [svgScript, 'https://evil.example/logo.png', `data:image/png;base64,${Buffer.concat([pngBytes(4, 4), Buffer.alloc(151 * 1024)]).toString('base64')}`, `data:image/png;base64,${Buffer.from('not a png').toString('base64')}`]) {
      const j = await json(await call('look/logo', tok(), { method: 'POST', body: { logo } }), 400);
      assert.equal(j.error.field, 'logo');
    }
    assert.equal((await json(await call('look/logo', tok(), { method: 'POST', body: {} }), 400)).error.field, 'logo');
    const v = await json(await call('look/logo', tok(), { method: 'POST', body: { logo: png(64, 64) } }));
    assert.match(v.logo.path, new RegExp(`^/api/site/${bots[SHOP]}/look-logo\\?v=[0-9a-f]{12}$`));
    assert.equal(v.title, 'Bike <b>Helper</b>', 'the rest is kept');
    const r = await S.api(v.logo.path, { headers: { 'x-forwarded-for': nextIp() } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()).subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const lv = await json(await call('look', tok(), { method: 'PUT', body: { launcherLogo: true } }));
    assert.equal(lv.launcherLogo, true);
    // the Homepage search has no logo of its own: it shows the chat's logo
    const T = S.kb.studio.trials.get(bots[SHOP]);
    assert.ok(!T.spec.site?.logo);
  });
  test('the storefront gets the look with the channels config it already reads: text, hex colours, our logo path, no secrets', async () => {
    const r = await S.api(`/v1/channels/${bots[SHOP]}`, { headers: { 'x-forwarded-for': nextIp(), origin: 'https://look-test.example' } });
    const pub = await json(r);
    assert.equal(pub.look.title, 'Bike <b>Helper</b>');
    assert.equal(pub.look.subtitle, 'Answers from the Lumen crew');
    assert.equal(pub.look.colors.accent, '#facc15');
    assert.equal(pub.look.colors.header, '#134e4a');
    for (const v of Object.values(pub.look.colors).filter(Boolean)) assert.match(v, /^#[0-9a-f]{6}$/);
    assert.match(pub.look.logo.path, /^\/api\/site\/tr_[a-z2-7]+\/look-logo\?v=[0-9a-f]{12}$/);
    assert.equal(pub.look.launcherLogo, true);
    const text = JSON.stringify(pub.look);
    assert.doesNotMatch(text, /iVBOR|base64|data:|shpat_|shprt_|kb_trial|token|secret|updatedAt|warnings/i, 'no bytes, keys, tokens or internals');
  });
  test('another shop can neither read nor change this shop\'s look', async () => {
    const o = await json(await call('look', tok(OTHER)));
    assert.equal(o.title, null, 'its own look, not Lumen Bikes\'');
    assert.equal(o.defaults.subtitle, 'Answers from Other Shop');
    await json(await call('look', tok(OTHER), { method: 'PUT', body: { title: 'Other Bot', accent: '#be185d' } }));
    await json(await call('look/logo', tok(OTHER), { method: 'DELETE' }));
    const mine = await json(await call('look', tok()));
    assert.equal(mine.title, 'Bike <b>Helper</b>');
    assert.equal(mine.accent, '#facc15');
    assert.ok(mine.logo, 'the other shop\'s logo removal did not touch this one');
    // a token for a shop with no app record at all
    assert.equal((await json(await call('look', tok('nobody-here.myshopify.com')), 404)).error.code, 'no_bot');
    // no route takes a bot id: there is nothing to point at another shop's bot with
    assert.equal((await call(`look/${bots[SHOP]}`, tok(OTHER))).status, 404);
  });
  test('Use my store\'s brand: without read_brand nothing is read; with it the colours and logo come from Shop.brand', async () => {
    const before = F.calls.length;
    const no = await json(await call('look/brand', tok(), { method: 'POST', body: {} }));
    assert.deepEqual([no.available, no.reason, no.accent, no.logo], [false, 'scope', null, null]);
    assert.ok(!F.calls.slice(before).some((c) => /brand/.test(c.query || '')), 'Shopify was not asked');
    const v = await json(await call('look', tok(BRAND)));
    assert.equal(v.brand.available, true);
    const b = await json(await call('look/brand', tok(BRAND), { method: 'POST', body: {} }));
    assert.equal(b.available, true);
    assert.equal(b.found, true);
    assert.equal(b.accent, '#0f766e', 'the primary brand colour, as a hex colour');
    assert.equal(b.header, '#134e4a', 'the secondary brand colour');
    assert.match(b.logo, /^data:image\/png;base64,iVBOR/, 'the square logo, read from the CDN and handed back as an image');
    assert.ok(F.calls.some((c) => c.kind === 'cdn' && c.name === 'brand-square.png'));
    const q = F.calls.filter((c) => c.kind === 'admin' && /brand/.test(c.query || '')).pop();
    assert.match(q.query, /logo\(assetType: SQUARE_LOGO\)/);
    const T = S.kb.studio.trials.get(bots[BRAND]);
    assert.equal(T.spec.look, undefined, 'nothing is saved by reading the brand');
    // an unsafe SVG logo, a logo off Shopify's CDN, and no brand at all
    F.shop(BRAND).brand.squareLogo = 'brand-script.svg';
    const s1 = await json(await call('look/brand', tok(BRAND), { method: 'POST', body: {} }));
    assert.deepEqual([s1.logo, s1.logoSkipped, s1.accent], [null, 'unsafe_svg', '#0f766e']);
    F.shop(BRAND).brand.squareLogo = 'https://evil.example/logo.png';
    const s2 = await json(await call('look/brand', tok(BRAND), { method: 'POST', body: {} }));
    assert.deepEqual([s2.logo, s2.logoSkipped], [null, 'host']);
    F.shop(BRAND).brand = null;
    const s3 = await json(await call('look/brand', tok(BRAND), { method: 'POST', body: {} }));
    assert.deepEqual([s3.available, s3.found], [true, false]);
  });
  test('brand reads are limited per shop (429 past 6 a minute)', async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await call('look/brand', tok(BRAND), { method: 'POST', body: {} });
    assert.equal(last.status, 429);
    assert.equal((await last.json()).error.code, 'rate_limited');
  });
  test('DELETE look/logo removes the logo (and the logo on the chat button); Reset brings every default back', async () => {
    const v = await json(await call('look/logo', tok(), { method: 'DELETE' }));
    assert.equal(v.logo, null);
    assert.equal(v.launcherLogo, false);
    assert.equal((await S.api(`/api/site/${bots[SHOP]}/look-logo?v=x`, { headers: { 'x-forwarded-for': nextIp() } })).status, 404);
    const r = await json(await call('look', tok(), { method: 'PUT', body: { reset: true } }));
    assert.deepEqual([r.title, r.subtitle, r.greeting, r.accent, r.header, r.logo], [null, null, null, null, null, null]);
    const pub = await json(await S.api(`/v1/channels/${bots[SHOP]}`, { headers: { 'x-forwarded-for': nextIp() } }));
    assert.equal(pub.look, null);
  });
});
