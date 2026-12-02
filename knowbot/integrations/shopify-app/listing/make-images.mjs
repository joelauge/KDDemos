#!/usr/bin/env node
// KnowBot's Shopify App Store listing images (1600 x 900 PNG, plus a 3200 x 1800 master of each).
//
//   node integrations/shopify-app/listing/make-images.mjs            # capture the real UI, then compose the images
//   node integrations/shopify-app/listing/make-images.mjs --compose  # compose again from the last capture
//
// 1. capture.mjs drives the real app against the dev server and its fakes only (fake Shopify, fake model, fake
//    knowDrive; the fictional Lumen Bikes store with product drawings made here) and saves PNGs to out/raw.
// 2. Each image is an HTML page (KnowBot's tokens and font from ../web/app.css, the mark from ../web/app.html): a short
//    headline on one side, the captured UI on the other, rendered by Playwright at device scale 1 (1600 x 900) and 2.
// Output: out/<name>.png and out/2x/<name>@2x.png. The rules the images follow (App Store requirements): no pricing or
// plan, no statistics or claims, no reviews, no Shopify logo, no other vendors' names, no browser frames.
import path from 'node:path';
import { promises as fsp, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'out');
const RAW = path.join(OUT, 'raw');
const W = 1600, H = 900;

// the KnowBot mark, from ../web/app.html
const MARK = (() => {
  const html = readFileSync(path.join(__dirname, '..', 'web', 'app.html'), 'utf8');
  const m = /<svg class="kb-mark"[\s\S]*?<\/svg>/.exec(html);
  if (!m) throw new Error('the KnowBot mark was not found in web/app.html');
  return m[0].replace('class="kb-mark"', 'class="mark"');
})();

/** KnowBot's light and dark tokens (web/app.css). */
const T = {
  light: { bg: '#fbfaff', panel: '#ffffff', soft: '#efeefc', line: '#ece9f7', strong: '#15151f', text: '#5a5a6e', accent: '#6c5ce7', accent2: '#4b3fc4' },
  dark: { bg: '#0b0b12', panel: '#111119', soft: 'rgba(108,92,231,.16)', line: 'rgba(255,255,255,.08)', strong: '#f7f7fb', text: '#cfcfda', accent: '#8b7cf0', accent2: '#b9affa' },
};

/** A PNG's pixel size. */
const pngSize = (file) => { const b = readFileSync(file); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

/**
 * A UI capture as a positioned, cropped, rounded block. crop: {x,y,w,h} in the capture's own pixels (device scale 2);
 * fit: the box (CSS px) it must fit in. → { html, w, h }
 */
function shotBlock(file, { crop = null, fit, radius = 18, shadow = true, frame = false, pad = 0 } = {}) {
  const abs = path.join(RAW, file);
  const n = pngSize(abs);
  const c = crop || { x: 0, y: 0, w: n.w, h: n.h };
  const s = Math.min((fit.w - 2 * pad) / c.w, (fit.h - 2 * pad) / c.h);
  const w = Math.round(c.w * s), h = Math.round(c.h * s);
  const img = `<img src="${pathToFileURL(abs).href}" alt="" style="width:${(n.w * s).toFixed(2)}px;height:${(n.h * s).toFixed(2)}px;left:${(-c.x * s).toFixed(2)}px;top:${(-c.y * s).toFixed(2)}px">`;
  // pad: the crop sits on the UI's own white panel, with room around it (a crop out of a larger card)
  const html = pad
    ? `<div class="shot${shadow ? ' has-shadow' : ''}" style="padding:${pad}px;border-radius:${radius}px;background:#fff"><div class="shot" style="width:${w}px;height:${h}px;background:#fff">${img}</div></div>`
    : `<div class="shot${shadow ? ' has-shadow' : ''}${frame ? ' has-frame' : ''}" style="width:${w}px;height:${h}px;border-radius:${radius}px">${img}</div>`;
  return { html, w: w + 2 * pad, h: h + 2 * pad };
}

function page({ theme = 'light', bg, headline, sub = '', side = 'left', textW = 520, body, bodyStyle = '', brandColor }) {
  const t = T[theme];
  const background = bg || t.bg;
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=block">
<style>
*{box-sizing:border-box} html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}
body{background:${background};font-family:'Plus Jakarta Sans',system-ui,sans-serif;color:${t.text};-webkit-font-smoothing:antialiased;position:relative}
.wrap{position:absolute;inset:0;display:flex;align-items:center;gap:64px;padding:0 88px;${side === 'right' ? 'flex-direction:row-reverse;' : ''}}
.copy{width:${textW}px;flex:none}
.brand{display:flex;align-items:center;gap:12px;margin:0 0 40px;color:${brandColor || t.strong};font-weight:700;font-size:28px;letter-spacing:-.01em}
.brand .mark{width:46px;height:auto;color:currentColor} .brand b{color:${theme === 'dark' ? t.accent2 : t.accent2}}
h1{margin:0;color:${t.strong};font-size:64px;line-height:1.06;font-weight:800;letter-spacing:-.025em}
p.sub{margin:26px 0 0;font-size:28px;line-height:1.4;color:${t.text};font-weight:500}
.ui{flex:1;display:flex;align-items:center;justify-content:center;position:relative;height:100%;${bodyStyle}}
.shot{position:relative;overflow:hidden;flex:none;background:${t.panel}}
.shot img{position:absolute;max-width:none}
.has-shadow{box-shadow:0 2px 6px rgba(21,21,31,.08),0 24px 60px rgba(43,32,120,.18)}
.has-frame{outline:1px solid ${t.line}}
</style></head><body>
<div class="wrap"><div class="copy"><div class="brand">${MARK}<span>Know<b>Bot</b></span></div><h1>${headline}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div>
<div class="ui">${body}</div></div></body></html>`;
}

// ------------------------------------------------------------------------------------------------ the images
// Each: name, alt text (125 chars at most), and the page. Copy: short, true, no numbers as claims.
const IMAGES = [
  {
    name: '00-feature',
    alt: 'The KnowBot chat open on a bike store, showing the Trail Pro product card, its price and the store page it came from.',
    build: () => {
      const b = shotBlock('store-trail.png', { crop: { x: 1240, y: 150, w: 1320, h: 1650 }, fit: { w: 900, h: 780 }, radius: 20 });
      return page({ theme: 'dark', bg: '#2a2170', brandColor: '#ffffff', headline: 'Your store, answering every shopper.', sub: 'Product questions answered from your own catalog, day and night.', textW: 520, body: b.html });
    },
  },
  {
    name: '01-answers-with-sources',
    alt: 'A shopper asks "Do you carry city bikes?" and KnowBot shows two bike cards, a short list and numbered sources.',
    build: () => {
      const b = shotBlock('panel-city.png', { fit: { w: 760, h: 790 }, radius: 22 });
      return page({ headline: 'Answers from your store, with proof.', sub: 'Product cards first, then a short answer that links its sources.', body: b.html });
    },
  },
  {
    name: '02-says-so',
    alt: 'KnowBot answers a shipping question from the FAQ, then says "Looks like we don\'t have that in our files." to another.',
    build: () => {
      const b = shotBlock('panel-honest.png', { fit: { w: 760, h: 790 }, radius: 22 });
      return page({ side: 'right', bg: '#f4f2ff', headline: 'When it doesn\'t know, it says so.', sub: 'It answers only from what your store publishes.', body: b.html });
    },
  },
  {
    name: '03-learns-your-store',
    alt: 'The KnowBot app home listing what it found in the store: products, collections, pages, blog posts and policies, all ticked.',
    build: () => {
      const n = pngSize(path.join(RAW, 'found.png'));
      const b = shotBlock('found.png', { crop: { x: 0, y: 0, w: n.w, h: n.h }, fit: { w: 860, h: 760 }, radius: 20 });
      return page({ headline: 'Learns your whole catalog from Shopify.', sub: 'Products, collections, pages, blog posts and policies. You choose.', textW: 480, body: b.html });
    },
  },
  {
    name: '04-top-questions',
    alt: 'The questions check: a common shopper question with a drafted answer, its blank highlighted, waiting for the merchant.',
    build: () => {
      const n = pngSize(path.join(RAW, 'qs.png'));
      const b = shotBlock('qs.png', { crop: { x: 0, y: 525, w: n.w, h: n.h - 525 }, fit: { w: 880, h: 760 }, radius: 20 });
      return page({ side: 'right', bg: '#f4f2ff', headline: 'Find the gaps. You approve every fix.', sub: 'Checks your bot against common shopper questions.', textW: 470, body: b.html });
    },
  },
  {
    name: '05-go-live',
    alt: 'The Go live card in the KnowBot app says the store is open and the theme embed is on, over the store with its chat open.',
    build: () => {
      const back = shotBlock('store-city.png', { fit: { w: 760, h: 540 }, radius: 18 });
      const front = shotBlock('golive-top.png', { fit: { w: 680, h: 340 }, radius: 18 });
      const body = `<div style="position:relative;width:880px;height:720px">
        <div style="position:absolute;right:0;top:40px">${back.html}</div>
        <div style="position:absolute;left:0;bottom:40px">${front.html}</div></div>`;
      return page({ headline: 'Live on your store from the theme editor.', sub: 'Turn on the KnowBot app embed and press Save.', textW: 480, body });
    },
  },
  {
    name: '06-voice-and-search',
    alt: 'Two phone screens: KnowBot search over the bike store\'s home page, and voice mode showing the Commuter Lite card.',
    build: () => {
      const search = shotBlock('phone-search.png', { fit: { w: 360, h: 760 }, radius: 28 });
      const voice = shotBlock('phone-voice.png', { fit: { w: 360, h: 760 }, radius: 28 });
      const body = `<div style="display:flex;gap:40px;align-items:center">${search.html}${voice.html}</div>`;
      return page({ headline: 'Chat, voice and search on your storefront.', sub: 'Shoppers ask the way they like. Same answers, same sources.', textW: 470, body });
    },
  },
  {
    name: '07-sales',
    alt: 'KnowBot Studio Stats & Leads: the shopper questions that led to clicks and orders, and each order after a chat.',
    build: () => {
      const qs = shotBlock('sales.png', { crop: { x: 1395, y: 950, w: 1120, h: 250 }, fit: { w: 620, h: 240 }, radius: 16, pad: 20 });
      const orders = shotBlock('sales.png', { crop: { x: 30, y: 1570, w: 1930, h: 390 }, fit: { w: 940, h: 360 }, radius: 16, pad: 20 });
      const body = `<div style="display:flex;flex-direction:column;gap:28px;align-items:flex-end">${qs.html}${orders.html}</div>`;
      return page({ theme: 'dark', headline: 'See which chats lead to orders.', sub: 'Every order after a chat, with the question that started it.', textW: 420, body });
    },
  },
];

async function compose() {
  await fsp.mkdir(path.join(OUT, '2x'), { recursive: true });
  await fsp.mkdir(path.join(OUT, 'html'), { recursive: true });
  const browser = await chromium.launch();
  const alt = {};
  try {
    for (const scale of [1, 2]) {
      const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
      // only local files and the KnowBot font
      await context.route('**/*', (r) => { const u = new URL(r.request().url()); return u.protocol === 'file:' || /^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname) ? r.continue() : r.abort(); });
      const pg = await context.newPage();
      for (const img of IMAGES) {
        if (img.alt.length > 125) throw new Error(`${img.name}: alt text is ${img.alt.length} characters`);
        alt[img.name] = img.alt;
        let html;
        try { html = img.build(); } catch (e) { console.warn(`[images] skipped ${img.name}: ${e.message}`); continue; }
        const file = path.join(OUT, 'html', `${img.name}.html`);
        await fsp.writeFile(file, html);
        await pg.goto(pathToFileURL(file).href, { waitUntil: 'load' });
        await pg.evaluate(() => document.fonts.ready);
        const bad = await pg.evaluate(() => {
          const text = document.body.innerText;
          const over = [...document.querySelectorAll('h1, p.sub')].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().bottom > innerHeight || e.getBoundingClientRect().top < 0).map((e) => e.textContent);
          return { dash: /—/.test(text), over, imgs: [...document.images].filter((i) => !i.complete || !i.naturalWidth).length };
        });
        if (bad.dash || bad.over.length || bad.imgs) console.warn(`[images] ${img.name}: check ${JSON.stringify(bad)}`);
        const out = scale === 1 ? path.join(OUT, `${img.name}.png`) : path.join(OUT, '2x', `${img.name}@2x.png`);
        await pg.screenshot({ path: out });
        console.log(`[images] ${path.relative(process.cwd(), out)}`);
      }
      await context.close();
    }
  } finally { await browser.close(); }
  await fsp.writeFile(path.join(__dirname, 'alt-text.json'), `${JSON.stringify(Object.fromEntries(IMAGES.map((i) => [`${i.name}.png`, i.alt])), null, 2)}\n`);
}

if (!process.argv.includes('--compose')) {
  const { capture } = await import('./capture.mjs');
  await capture(RAW);
}
await compose();
