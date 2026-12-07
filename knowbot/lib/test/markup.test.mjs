// lib/markup.js and the chat's answer rendering (lib/widget.js mdTree / productCardsTree): answers, sources and product
// cards are built as nodes, never parsed from an HTML string, and render exactly as the old string renderer did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { E, toHtml, toDom, svg, escapeHtml } from '../markup.js';
import { mdTree, renderMarkdown, productCardsTree, productCardsHtml } from '../widget.js';

// ---- the string renderer this replaced, kept here verbatim as the reference for parity
function oldInline(s, cite) {
  return escapeHtml(s)
    .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()[\]]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$1<span class="kb-sr"> (opens in a new tab)</span></a>')
    .replace(/\[([^\]\n]{1,200})\]\(mailto:([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\)/g, '<a href="mailto:$2">$1</a>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\s?\[(\d{1,2})\](?!\()([.,;:!?)]*)/g, (_, n, p) => `<span class="kb-cw">${cite(+n)}${p}</span>`);
}
function oldRender(text, cite = (n) => `<sup class="kb-cite kb-cite--pending">${n}</sup>`) {
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; };
  const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.tag}>`); list = null; };
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(?:([-*•])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    if (m) { flushPara(); const tag = m[1] ? 'ul' : 'ol'; if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; } list.items.push(oldInline(m[3], cite)); }
    else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); const h = /^\s*#{1,6}\s+(.*)$/.exec(line); if (h) { flushPara(); out.push(`<p class="kb-h">${oldInline(h[1], cite)}</p>`); } else para.push(oldInline(line.trim(), cite)); }
  }
  flushPara(); flushList();
  return out.join('');
}

const ANSWERS = [
  'Yes, we ship to Canada [1].',
  'In [“FAQ”](https://lumen-bikes.example/pages/faq), it says: **“Yes, we ship to Canada”** [1]',
  '**[Trail Pro](https://shop.example/products/trail-pro)** is $1,899 [2]; the *Commuter Lite* is $899 [1].',
  '# Returns\nUnridden bikes can be returned within 30 days [1].\n\n- Keep the box\n- Email [us](mailto:help@shop.example) first [2]\n1. Pack it\n2. Ship it',
  'Use `code` here, and *emphasis*, and a ** not bold, and 3 * 4 = 12.',
  'Sizes: S, M & L. "Quoted" and \'single\' text. <b>not markup</b> [3].',
  'Line one\nline two\n\nNew paragraph with [link](https://x.example/a?b=1&c=2) and [12] and [1](not a link).',
  'Tricky [a](https://x.example/(paren)) and [b](javascript:alert(1)) and [c](https://ok.example/p).',
];

test('mdTree renders exactly what the old string renderer did', () => {
  for (const a of ANSWERS) assert.equal(renderMarkdown(a), oldRender(a), a);
  const cite = (n) => (n < 3 ? E('sup', null, E('a', { class: 'kb-cite', href: `#m-s${n}`, 'data-n': String(n), 'aria-label': `Source ${n}: Title "${n}"` }, String(n))) : null);
  const oldCite = (n) => (n < 3 ? `<sup><a class="kb-cite" href="#m-s${n}" data-n="${n}" aria-label="Source ${n}: ${escapeHtml(`Title "${n}"`)}">${n}</a></sup>` : '');
  for (const a of ANSWERS) assert.equal(renderMarkdown(a, cite), oldRender(a, oldCite), `with citations: ${a}`);
});

test('hostile text stays text: no tags, handlers or script links get through', () => {
  const evil = '<img src=x onerror=alert(1)> <script>alert(2)</script> [x](javascript:alert(3)) [y](https://ok.example/"onmouseover="alert(4)) **<svg onload=alert(5)>**';
  const html = renderMarkdown(evil);
  assert.doesNotMatch(html, /<(?:img|script|svg)\b/i, 'no tag from the text');
  assert.doesNotMatch(html, /<[a-z][^>]*\son\w+=/i, 'no handler attribute on any tag');
  assert.doesNotMatch(html, /href="(?!https?:|mailto:)/i, 'every link is http(s) or mailto');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, 'shown as text');
  // the private-use characters the renderer uses internally can't be smuggled in to forge a node
  assert.doesNotMatch(renderMarkdown('  [1]'), /|/);
});

test('product cards: the same markup as before, every value escaped, only http(s) links and photos', () => {
  const html = productCardsHtml([{ title: 'Trail <Pro>', url: 'https://shop.example/p/1', image: 'https://cdn.example/1.jpg', price: 1899, currency: 'USD' },
    { title: 'Bad', url: 'javascript:alert(1)' }, { title: 'Img', url: 'https://shop.example/p/2', image: 'javascript:alert(2)' }]);
  assert.match(html, /^<ul class="kb-products" aria-label="Products"><li><a class="kb-prod" href="https:\/\/shop\.example\/p\/1"/);
  assert.match(html, /Trail &lt;Pro&gt;/);
  assert.doesNotMatch(html, /javascript:|<Pro>/);
  assert.match(html, /<li><a class="kb-prod" href="https:\/\/shop\.example\/p\/2"[^>]*><span class="kb-prod-media"><svg /, 'a bad photo URL: the bag placeholder');
  assert.equal(productCardsTree([]), null);
});

// ---- a tiny DOM, enough to check toDom builds the same tree toHtml describes
function fakeDoc() {
  const mk = (tag, ns) => ({ tag, ns, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = String(v); }, appendChild(c) { if (c.frag) this.kids.push(...c.kids); else this.kids.push(c); return c; } });
  return {
    createElement: (t) => mk(t, null), createElementNS: (ns, t) => mk(t, ns),
    createTextNode: (t) => ({ text: t }), createDocumentFragment: () => ({ ...mk(null), frag: true }),
  };
}
const ser = (n) => (n.text != null ? escapeHtml(n.text) : n.frag ? n.kids.map(ser).join('')
  : `<${n.tag}${Object.entries(n.attrs).map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join('')}>${n.kids.map(ser).join('')}${['br', 'img'].includes(n.tag) ? '' : `</${n.tag}>`}`);

test('toDom builds the same tree; SVG in its namespace; handlers and script URLs never set', () => {
  const doc = fakeDoc();
  const tree = mdTree(ANSWERS[3]);
  assert.equal(ser(toDom(tree, doc)), toHtml(tree));
  const icon = toDom(svg('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 1"/></svg>'), doc);
  assert.equal(icon.ns, 'http://www.w3.org/2000/svg');
  assert.equal(icon.kids[0].ns, 'http://www.w3.org/2000/svg');
  const bad = toDom(E('a', { href: 'javascript:alert(1)', onclick: 'x', class: 'ok' }, 'x'), doc);
  assert.deepEqual(bad.attrs, { class: 'ok' });
});

test('svg() takes only plain icon markup', () => {
  assert.throws(() => svg('<svg onload="x"></svg>'));
  assert.throws(() => svg('<svg><script>alert(1)</script></svg>'));
  assert.throws(() => svg('<svg><path d="x"></svg>'));
  assert.equal(toHtml(svg('<svg viewBox="0 0 24 24"><path d="M1 1"/></svg>')), '<svg viewBox="0 0 24 24"><path d="M1 1"></path></svg>');
});
