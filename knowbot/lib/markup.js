// Markup as data: { tag, attrs, kids } trees built with E(), put into the page with toDom() (createElement /
// createElementNS / createTextNode: no HTML string is ever parsed from untrusted text), or serialized with toHtml()
// (every text and attribute escaped) where a string is wanted (tests, the parity check with the old string renderer).
// The fixed SVG icons are written as markup in the code; svg() turns one of those CONSTANT strings into a tree once,
// with a parser that accepts only plain tags and quoted attributes, so icons go through the same path.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

const SVG_NS = 'http://www.w3.org/2000/svg';
const VOID = new Set(['br', 'img', 'input', 'hr', 'meta', 'link']);

/** A node: E('a', { href }, 'text', E('span', null, '…')). Kids that are null, false or '' are dropped; arrays flatten. */
export function E(tag, attrs, ...kids) {
  return { tag, attrs: attrs || {}, kids: kids.flat(Infinity).filter((k) => k != null && k !== false && k !== '') };
}
/** Several nodes in a row, with no wrapper. */
export const frag = (...kids) => E(null, null, ...kids);

/** Serializes a tree (or a string, or an array of them) as HTML: text and attribute values escaped. */
export function toHtml(n) {
  if (n == null || n === false) return '';
  if (Array.isArray(n)) return n.map(toHtml).join('');
  if (typeof n !== 'object') return escapeHtml(n);
  const inner = n.kids.map(toHtml).join('');
  if (!n.tag) return inner;
  const at = Object.entries(n.attrs).filter(([, v]) => v != null && v !== false)
    .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${escapeHtml(v)}"`)).join('');
  return VOID.has(n.tag) ? `<${n.tag}${at}>` : `<${n.tag}${at}>${inner}</${n.tag}>`;
}

/** Builds real nodes from a tree. → a Node (a DocumentFragment for a list or a tag-less node). */
export function toDom(n, doc = globalThis.document, ns = null) {
  if (Array.isArray(n)) { const f = doc.createDocumentFragment(); for (const k of n) f.appendChild(toDom(k, doc, ns)); return f; }
  if (n == null || n === false) return doc.createDocumentFragment();
  if (typeof n !== 'object') return doc.createTextNode(String(n));
  if (!n.tag) return toDom(n.kids, doc, ns);
  const inSvg = ns === SVG_NS || n.tag === 'svg';
  const el = inSvg ? doc.createElementNS(SVG_NS, n.tag) : doc.createElement(n.tag);
  for (const [k, v] of Object.entries(n.attrs)) {
    if (v == null || v === false) continue;
    // never an event handler or a script URL, whatever a tree carries
    if (/^on/i.test(k)) continue;
    if ((k === 'href' || k === 'src') && /^\s*(?:javascript|data|vbscript):/i.test(String(v))) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of n.kids) el.appendChild(toDom(k, doc, inSvg ? SVG_NS : null));
  return el;
}
/** Replaces an element's content with a tree. */
export function setTree(el, n) { el.replaceChildren(toDom(n, el.ownerDocument)); return el; }

/**
 * One of the code's own SVG icon constants as a tree. Plain tags and double-quoted attributes only; anything else
 * throws at load, so an icon can never smuggle in markup.
 */
export function svg(markup) {
  const root = E(null, null), stack = [root];
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<>]*")*)\s*(\/?)>|([^<]+)/gy;
  let m, at = 0;
  while (at < markup.length && (m = re.exec(markup))) {
    at = re.lastIndex;
    if (m[5] != null) { if (m[5].trim()) throw new Error('svg(): text is not allowed in an icon'); continue; }
    const [, close, tag, rawAttrs, self] = m;
    if (close) { if (stack.length < 2 || stack.at(-1).tag !== tag) throw new Error(`svg(): unbalanced </${tag}>`); stack.pop(); continue; }
    const attrs = {};
    for (const [, k, v] of rawAttrs.matchAll(/([\w:-]+)="([^"]*)"/g)) { if (/^on/i.test(k)) throw new Error('svg(): no handlers'); attrs[k] = v; }
    const node = E(tag, attrs);
    stack.at(-1).kids.push(node);
    if (!self) stack.push(node);
  }
  if (at !== markup.length || stack.length !== 1) throw new Error('svg(): not a plain icon');
  return root.kids.length === 1 ? root.kids[0] : root;
}
