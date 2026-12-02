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
@media (max-width:700px){header{padding:14px 16px;gap:12px} nav{display:none} .hero{grid-template-columns:1fr;padding:24px 16px} .hero h1{font-size:34px} h2{margin:20px 16px 10px} .grid{grid-template-columns:repeat(2,1fr);gap:12px;padding:0 16px 24px} .bar{font-size:12px}}
/* the chat footer line ("Grounded answers from the knowDrive · engine: server") is left out of the listing images: it is developer text, not something a shopper reads */
.kb-foot{display:none!important}
`;

const icons = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 7h14l-1.5 12h-11z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>';

function home({ api, bot, chat = 'on', voice = 'off', homepage = 'off' }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Lumen Bikes</title><style>${CSS}</style></head><body>
<div class="bar">Free shipping in the US on orders over $100</div>
<header><span class="logo">LUMEN BIKES</span><nav><span>City</span><span>Trail</span><span>Gravel</span><span>Kids</span><span>Journal</span><span>Help</span></nav><span class="icons">${icons}</span></header>
<section class="hero"><div><h1>Bikes for trails and towns.</h1><p>Built in Portland. Free fitting with every bike.</p><a class="btn" href="#">Shop bikes</a></div><img src="/img/trail-pro.svg" alt="Trail Pro"></section>
<h2>Featured bikes</h2>
<div class="grid">${BIKES.map(([h, t, p]) => `<div class="card"><img src="/img/${h}.svg" alt="${t}"><b>${t}</b><span>${p}</span></div>`).join('')}</div>
<script type="module" src="${api}/lib/embed.js" data-bot="${bot}" data-api="${api}" data-chat="${chat}" data-voice="${voice}" data-homepage="${homepage}" data-via="shopify-app"></script>
</body></html>`;
}

/** Serves the store home ("/"), and "/search" with Homepage search on. → { port, close() } */
export async function startStorePage({ api, bot }) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const img = /^\/img\/([a-z0-9-]+)\.svg$/.exec(u.pathname);
    if (img) { res.writeHead(200, { 'content-type': 'image/svg+xml' }); return res.end(productSvg(img[1])); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (u.pathname === '/search') return res.end(home({ api, bot, chat: 'off', voice: 'on', homepage: 'on' }));
    return res.end(home({ api, bot }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, close: () => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(() => r())); } };
}
