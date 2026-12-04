// The fictional Lumen Bikes storefront the listing images show the KnowBot chat on: a plain store home page (header,
// hero, featured bikes) written here, with the theme app embed's one line, as Shopify prints it
// (extensions/knowbot-theme/blocks). Product drawings come from product-art.mjs; prices match the store's Admin data.
import http from 'node:http';
import { productSvg } from './product-art.mjs';

export const BIKES = [
  ['trail-pro', 'Trail Pro', '$1,299'],
  ['commuter-lite', 'Commuter Lite', '$799'],
  ['e-city', 'E-City', '$2,199'],
  ['gravel-x', 'Gravel X', '$1,499'],
];
/** Every product's page (the screencast opens one from a chat card): title, price, the store's own description. */
const PRODUCTS = {
  'trail-pro': ['Trail Pro', '$1,299', 'A carbon trail bike with a lifetime frame warranty.'],
  'commuter-lite': ['Commuter Lite', '$799', 'An aluminium city bike with mudguards and a rack.'],
  'e-city': ['E-City', '$2,199', 'An electric city bike with a 60 km range.'],
  'kids-16': ['Kids 16', '$249', 'A light 16 inch bike for ages 4 to 6.'],
  'gravel-x': ['Gravel X', '$1,499', 'A steel gravel bike for long days off road.'],
};

const CSS = `
*{box-sizing:border-box} body{margin:0;font-family:'Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#17211f;background:#fbfaf7}
.bar{background:#17211f;color:#f2efe6;text-align:center;font-size:13px;padding:8px}
header{display:flex;align-items:center;gap:36px;padding:18px 40px;background:#fff;border-bottom:1px solid #e7e3d8}
.logo{font-weight:800;letter-spacing:.14em;font-size:20px;color:#0f5f58}
nav{display:flex;gap:26px;font-size:15px;color:#33403d} .icons{margin-left:auto;display:flex;gap:18px;color:#33403d}
.icons svg{width:22px;height:22px}
.hero{display:grid;grid-template-columns:1fr 1.1fr;align-items:center;gap:20px;padding:40px 40px 30px;background:#e3efe9}
.hero h1{font-size:46px;line-height:1.05;margin:0 0 14px;letter-spacing:-.02em} .hero p{font-size:17px;margin:0 0 22px;color:#33403d;max-width:30ch}
.btn{display:inline-block;background:#0f5f58;color:#fff;padding:13px 22px;border-radius:999px;font-weight:600;text-decoration:none}
.hero img{width:100%;max-height:330px;object-fit:contain}
h2{font-size:22px;margin:28px 40px 14px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;padding:0 40px 40px}
.card img{width:100%;border-radius:12px;display:block} .card b{display:block;margin-top:10px;font-size:15px} .card span{color:#33403d;font-size:14px}
.pdp{display:grid;grid-template-columns:1.2fr 1fr;gap:48px;padding:40px;align-items:start}
.pdp img{width:100%;border-radius:16px;background:#fff} .crumb{font-size:14px;color:#5b6663;margin:0 0 10px}
.pdp h1{font-size:40px;margin:0 0 8px;letter-spacing:-.02em} .pdp .price{font-size:24px;font-weight:600;margin:0 0 18px}
.pdp p{font-size:17px;line-height:1.5;color:#33403d;margin:0 0 18px} .sizes{display:flex;gap:10px;margin:0 0 22px}
.sizes span{border:1px solid #c9c4b6;border-radius:10px;padding:9px 16px;font-weight:600} .sizes span.on{border-color:#17211f;background:#17211f;color:#fff}
.add{display:block;width:100%;border:0;background:#0f5f58;color:#fff;font:600 17px/1 inherit;padding:17px;border-radius:999px;cursor:pointer}
.added{margin-top:14px;font-size:15px;color:#0f5f58;font-weight:600;min-height:20px}
@media (max-width:700px){header{padding:14px 16px;gap:12px} nav{display:none} .hero{grid-template-columns:1fr;padding:24px 16px} .hero h1{font-size:34px} h2{margin:20px 16px 10px} .grid{grid-template-columns:repeat(2,1fr);gap:12px;padding:0 16px 24px} .bar{font-size:12px}}
`;

const icons = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 7h14l-1.5 12h-11z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>';

const HEAD = `<div class="bar">Free shipping in the US on orders over $100</div>
<header><span class="logo">LUMEN BIKES</span><nav><span>City</span><span>Trail</span><span>Gravel</span><span>Kids</span><span>Journal</span><span>Help</span></nav><span class="icons">${icons}</span></header>`;

/** A product page, with the same theme app embed line as the home page (the chat bubble). */
function product({ api, bot, handle, chat = 'on', voice = 'off', homepage = 'off' }) {
  const [t, price, desc] = PRODUCTS[handle] || PRODUCTS['trail-pro'];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t} – Lumen Bikes</title><meta property="og:site_name" content="Lumen Bikes"><style>${CSS}</style></head><body>
${HEAD}
<section class="pdp"><img src="/img/${handle}.svg" alt="${t}"><div><p class="crumb">Bikes / ${t}</p><h1>${t}</h1><p class="price">${price}</p><p>${desc}</p>
<div class="sizes"><span class="on">M</span><span>L</span></div><button class="add" type="button" onclick="document.getElementById('added').textContent='Added to your cart'">Add to cart</button><p class="added" id="added"></p></div></section>
<script type="module" src="${api}/lib/embed.js" data-bot="${bot}" data-api="${api}" data-chat="${chat}" data-voice="${voice}" data-homepage="${homepage}" data-via="shopify-app"></script>
</body></html>`;
}

/** A collection page (all bikes), with the same theme app embed line. */
function collection({ api, bot, chat = 'on', voice = 'off', homepage = 'off' }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>All bikes – Lumen Bikes</title><style>${CSS}</style></head><body>
${HEAD}
<h2 style="font-size:34px;margin-top:34px">All bikes</h2>
<div class="grid">${BIKES.map(([h, t, p]) => `<div class="card"><img src="/img/${h}.svg" alt="${t}"><b>${t}</b><span>${p}</span></div>`).join('')}</div>
<script type="module" src="${api}/lib/embed.js" data-bot="${bot}" data-api="${api}" data-chat="${chat}" data-voice="${voice}" data-homepage="${homepage}" data-via="shopify-app"></script>
</body></html>`;
}

function home({ api, bot, chat = 'on', voice = 'off', homepage = 'off' }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Lumen Bikes</title><style>${CSS}</style></head><body>
${HEAD}
<section class="hero"><div><h1>Bikes for trails and towns.</h1><p>Built in Portland. Free fitting with every bike.</p><a class="btn" href="#">Shop bikes</a></div><img src="/img/trail-pro.svg" alt="Trail Pro"></section>
<h2>Featured bikes</h2>
<div class="grid">${BIKES.map(([h, t, p]) => `<div class="card"><img src="/img/${h}.svg" alt="${t}"><b>${t}</b><span>${p}</span></div>`).join('')}</div>
<script type="module" src="${api}/lib/embed.js" data-bot="${bot}" data-api="${api}" data-chat="${chat}" data-voice="${voice}" data-homepage="${homepage}" data-via="shopify-app"></script>
</body></html>`;
}

/** Serves the store home ("/"), "/search" with Homepage search on, "/collections/all" and "/products/<handle>". → { port, close() } */
export async function startStorePage({ api, bot, port = 0 }) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const img = /^\/img\/([a-z0-9-]+)\.svg$/.exec(u.pathname);
    if (img) { res.writeHead(200, { 'content-type': 'image/svg+xml' }); return res.end(productSvg(img[1])); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // ?chat=on|off&voice=on|off&homepage=on|off: the app embed's three settings (the onboarding video shows each)
    const set = {};
    for (const k of ['chat', 'voice', 'homepage']) { const v = u.searchParams.get(k); if (v === 'on' || v === 'off') set[k] = v; }
    const prod = /^\/products\/([a-z0-9-]+)$/.exec(u.pathname);
    if (prod) return res.end(product({ api, bot, handle: prod[1], ...set }));
    if (u.pathname === '/collections/all') return res.end(collection({ api, bot, ...set }));
    if (u.pathname === '/search') return res.end(home({ api, bot, chat: 'off', voice: 'on', homepage: 'on', ...set }));
    return res.end(home({ api, bot, ...set }));
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return { port: srv.address().port, close: () => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(() => r())); } };
}
