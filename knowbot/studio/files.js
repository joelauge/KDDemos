// KnowBot Studio: Manage files. The Sources section, expanded into a larger view over the bot pane (on a phone: the
// whole screen), where the owner manages every source the bot answers from.
//
//   openFiles(ctx, { invoker?, edit? })   opens the view (or focuses it); `edit`: a Markdown file id to open in the editor
//   closeFiles()                          collapses it back (Escape, or the Collapse button), focus back on the invoker
//
// What it shows, per file: name, type, where it came from (an upload, or the website page it was imported from), size and
// atoms, status, when it was added or last updated, Sample / Edited marks, and its "Use in answers" switch (off = never
// used in answers on any surface: the same spec.sources switch as everywhere else). Filters by name and kind, and the
// count of files on and off. Per file: Edit (Markdown; samples open read only), Refresh (a website page: read again
// from its address; asks first when the owner edited it), New version (an upload: KnowBot can't fetch the owner's own
// copy again), Remove. Per website: "Refresh all from <site>", a background job (progress and the summary come on the
// events stream as `refresh`, so it goes on when the view is closed and after a reload).
//
// Size: drag the bottom edge (or focus it and use the arrow keys, Home / End; double-click resets) to make the view
// taller or shorter over the bot pane; "Full screen" takes the whole window. Both are remembered per browser.
//
// Server: GET /files, PATCH spec.sources (via spec:request), /files/:id/content (GET, PUT), /files/:id/version,
// /files/:id/refresh, /files/refresh (server/trials.mjs "Manage files"). A launched bot's files live in the owner's
// own KnowDrive store; when its sign-in needs reconnecting, the view says so and offers the existing reconnect step.
// Self-contained: prefix fm-, styles in files.css (loaded on first open).
import * as api from './api.js';
import { getState, emit, on } from './store.js';
import { icon, fileIcon } from './icons.js';

const SIZE_KEY = 'kb-studio-files-h';
const FULL_KEY = 'kb-studio-files-full';
const PAGE = 100;
const KINDS = [
  ['all', 'All files'], ['page', 'Website pages'], ['upload', 'Your uploads'], ['pdf', 'PDFs'], ['md', 'Markdown'], ['edited', 'Edited'], ['off', 'Turned off'], ['sample', 'Samples'],
];
const TYPE_LABEL = { pdf: 'PDF', md: 'Markdown', docx: 'Document (DOCX)', pptx: 'Slides (PPTX)', xlsx: 'Spreadsheet (XLSX)', html: 'Web page (HTML)', txt: 'Text', image: 'Image', audio: 'Audio' };
const PAGE_LABEL = { product: 'product page', faq: 'FAQ page', policy: 'policy page', help: 'help page', collection: 'collection page', blog: 'blog post', page: 'page', pdf: 'PDF' };

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
const ico = (name, size = 15) => h('span', { class: 'fm-ico-i', 'aria-hidden': 'true', html: icon(name, size) });
const sr = (t) => h('span', { class: 'fm-sr' }, t);
const extOf = (n) => (/\.([a-z0-9]{1,8})$/i.exec(String(n || ''))?.[1] || '').toLowerCase();
const isMd = (f) => f.kind === 'md' || /\.(?:md|markdown)$/i.test(f.path || f.name || '');
const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
function fmtSize(b) {
  const n = Number(b) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.max(1, Math.round(n / 1024))} KB`;
  const mb = n / 1048576;
  return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
}
function ago(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
const fullTime = (iso) => { const t = Date.parse(iso || ''); return t ? new Date(t).toLocaleString() : ''; };
function safeUrl(u) { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch { return null; } }
function shortUrl(u) { try { const x = new URL(u); const p = x.pathname.replace(/\/$/, ''); return `${x.hostname.replace(/^www\./, '')}${p.length > 34 ? `${p.slice(0, 33)}…` : p}`; } catch { return u; } }
const plural = (n, w) => `${fmtInt(n)} ${w}${n === 1 ? '' : 's'}`;

/** A small, safe Markdown preview (escaped text; headings, lists, quotes, code, bold, italics, links). */
export function mdPreview(md) {
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
  const out = [];
  let list = null, para = [], code = null;
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of String(md || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (code != null) { if (/^```/.test(line)) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = null; } else code.push(line); continue; }
    if (/^```/.test(line)) { flush(); code = []; continue; }
    let m;
    if (!line.trim()) { flush(); continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flush(); const n = Math.min(6, m[1].length + 2); out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
    if ((m = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(line))) {
      const kind = m[1] ? 'ol' : 'ul';
      if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; }
      if (list !== kind) { if (list) out.push(`</${list}>`); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline(m[2])}</li>`); continue;
    }
    if ((m = /^>\s?(.*)$/.exec(line))) { flush(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    if (list) { out.push(`</${list}>`); list = null; }
    para.push(line.trim());
  }
  if (code != null) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flush();
  return out.join('');
}

let cssReady = null;
function ensureCss() {
  if (cssReady) return cssReady;
  if (document.querySelector('link[data-kb-files]')) return (cssReady = Promise.resolve());
  const href = new URL('./files.css', import.meta.url);
  href.search = new URL(import.meta.url).search;
  cssReady = new Promise((resolve) => {
    const link = h('link', { rel: 'stylesheet', href: href.href, 'data-kb-files': '' });
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => resolve(), { once: true });
    document.head.append(link);
    setTimeout(resolve, 1500);
  });
  return cssReady;
}

let V = null;   // the open view

export async function openFiles(ctx = {}, opts = {}) {
  await ensureCss();
  if (V) { V.focusFirst(); if (opts.edit) V.edit(opts.edit); return V; }
  V = createView(ctx, opts);
  if (opts.edit) V.edit(opts.edit);
  return V;
}
export function closeFiles({ force = false } = {}) { if (V) V.close({ force }); }
export const filesOpen = () => !!V;

function createView(ctx, { invoker = null } = {}) {
  const announce = (t) => { try { ctx.announce ? ctx.announce(t, 'polite') : emit('announce', { text: t }); } catch { /* ignore */ } };
  const toast = (kind, text) => emit('toast', { kind, text });
  const confirmAsk = (o) => new Promise((done) => emit('confirm:ask', { ...o, done }));
  const offs = [];
  const opener = invoker || document.activeElement;
  const phone = () => window.matchMedia('(max-width: 720px)').matches;
  let files = [], hosts = [], job = null, editLimit = 99614720, loaded = false, shown = PAGE;
  const notes = new Map();      // file id → { kind, text } (the last per-file result: "No changes", "Updated just now" …)
  const busy = new Set();       // file ids with a request in flight
  let reconnect = false;

  // ---------------------------------------------------------------- shell
  const titleId = 'fm-title';
  const sumEl = h('p', { class: 'fm-sum', id: 'fm-sum' });
  const fullBtn = h('button', { type: 'button', class: 'btn btn-ghost fm-btn fm-full', 'aria-pressed': 'false', onclick: () => setFull(!full) }, ico('table'), h('span', { class: 'fm-btn-l' }, 'Full screen'));
  const addBtn = h('button', { type: 'button', class: 'btn btn-ghost fm-btn', onclick: () => emit('intake:pick', {}) }, ico('plus'), h('span', { class: 'fm-btn-l' }, 'Add files'));
  const closeBtn = h('button', { type: 'button', class: 'btn btn-ghost fm-btn fm-close', onclick: () => close() }, ico('chevronDown'), h('span', { class: 'fm-btn-l' }, 'Collapse'));
  const head = h('header', { class: 'fm-head' },
    h('div', { class: 'fm-head-l' }, h('h2', { class: 'fm-title', id: titleId, tabindex: '-1' }, 'Manage files'), sumEl),
    h('div', { class: 'fm-head-r' }, addBtn, fullBtn, closeBtn));
  const kdNote = h('div', { class: 'alert alert-warn fm-kd', hidden: true },
    h('span', null, 'Your KnowDrive sign-in needs reconnecting before your bot’s files can change.'),
    h('button', { type: 'button', class: 'btn btn-ghost fm-btn fm-btn-sm', onclick: (e) => emit('kd:reconnect', { invoker: e.currentTarget }) }, 'Reconnect KnowDrive'));
  const sites = h('div', { class: 'fm-sites' });
  const q = h('input', { type: 'search', id: 'fm-q', class: 'input fm-q', placeholder: 'Name or address', autocomplete: 'off', spellcheck: 'false' });
  const kindSel = h('select', { id: 'fm-kind', class: 'input fm-kind' }, KINDS.map(([v, l]) => h('option', { value: v }, l)));
  const countEl = h('p', { class: 'fm-count', role: 'status' });
  const tools = h('div', { class: 'fm-tools' },
    h('div', { class: 'fm-field' }, h('label', { for: 'fm-q', class: 'fm-label' }, 'Filter by name'), q),
    h('div', { class: 'fm-field' }, h('label', { for: 'fm-kind', class: 'fm-label' }, 'Show'), kindSel),
    countEl);
  const list = h('ul', { class: 'fm-list', 'aria-label': 'Files', 'aria-describedby': 'fm-sum' });
  const empty = h('p', { class: 'fm-empty', hidden: true });
  const more = h('button', { type: 'button', class: 'btn btn-ghost fm-btn fm-more', hidden: true, onclick: () => { shown += PAGE; render(); } }, 'Show more');
  const body = h('div', { class: 'fm-body' }, kdNote, sites, tools, list, empty, more);
  const sizer = h('div', { class: 'fm-sizer', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': 'Resize the files view', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '100',
    title: 'Drag to resize · double-click to reset' }, h('span', { class: 'fm-sizer-grip', 'aria-hidden': 'true' }));
  const panel = h('div', { class: 'fm-panel' }, head, body);
  const root = h('div', { class: 'fm', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': titleId }, panel, sizer);
  const verInput = h('input', { type: 'file', hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  root.append(verInput);
  document.body.append(root);
  document.documentElement.setAttribute('data-files-open', '');

  // ---------------------------------------------------------------- size: over the bot pane (resizable), or full screen
  let full = false, userH = null;
  try { full = localStorage.getItem(FULL_KEY) === '1'; const v = Number(localStorage.getItem(SIZE_KEY)); if (v > 0) userH = v; } catch { /* private mode */ }
  const pane = () => ctx.slots?.bot || document.getElementById('st-bot');
  const bounds = () => { const r = pane()?.getBoundingClientRect(); const max = Math.max(260, Math.round(r && r.height > 200 ? r.height : window.innerHeight)); return [Math.min(240, max), max]; };
  function place() {
    const isFull = full || phone();
    root.dataset.size = isFull ? 'full' : 'pane';
    fullBtn.hidden = phone();
    fullBtn.setAttribute('aria-pressed', String(full));
    sizer.hidden = isFull;
    if (isFull) { for (const k of ['top', 'left', 'width', 'height']) root.style.removeProperty(k); return; }
    const r = pane()?.getBoundingClientRect();
    if (!r || r.width < 200) { root.dataset.size = 'full'; sizer.hidden = true; return; }
    const [lo, hi] = bounds();
    const hgt = Math.round(Math.min(hi, Math.max(lo, userH || hi)));
    Object.assign(root.style, { top: `${Math.round(r.top)}px`, left: `${Math.round(r.left)}px`, width: `${Math.round(r.width)}px`, height: `${hgt}px` });
    sizer.setAttribute('aria-valuemin', String(lo)); sizer.setAttribute('aria-valuemax', String(hi)); sizer.setAttribute('aria-valuenow', String(hgt));
    sizer.setAttribute('aria-valuetext', `${Math.round((hgt / hi) * 100)}% of the bot pane`);
  }
  function setH(px, save) {
    userH = px == null ? null : Math.round(px);
    if (save) { try { if (userH == null) localStorage.removeItem(SIZE_KEY); else localStorage.setItem(SIZE_KEY, String(Math.round(Math.min(bounds()[1], Math.max(bounds()[0], userH))))); } catch { /* ignore */ } }
    place();
  }
  function setFull(v) {
    full = !!v;
    try { localStorage.setItem(FULL_KEY, full ? '1' : '0'); } catch { /* ignore */ }
    place();
    announce(full ? 'Files view is full screen.' : 'Files view is over the bot pane.');
  }
  let lastTap = 0;
  sizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const top = root.getBoundingClientRect().top, y0 = e.clientY;
    let moved = false;
    sizer.setPointerCapture?.(e.pointerId); root.dataset.sizing = 'yes';
    const move = (ev) => { if (Math.abs(ev.clientY - y0) > 3) moved = true; if (moved) setH(ev.clientY - top, false); };
    const up = () => {
      sizer.removeEventListener('pointermove', move); sizer.removeEventListener('pointerup', up); sizer.removeEventListener('pointercancel', up);
      delete root.dataset.sizing;
      if (moved) { lastTap = 0; setH(root.getBoundingClientRect().height, true); return; }
      const t = performance.now();
      if (t - lastTap < 400) { lastTap = 0; setH(null, true); } else lastTap = t;
    };
    sizer.addEventListener('pointermove', move); sizer.addEventListener('pointerup', up); sizer.addEventListener('pointercancel', up);
  });
  sizer.addEventListener('dblclick', () => setH(null, true));
  sizer.addEventListener('keydown', (e) => {
    const cur = root.getBoundingClientRect().height;
    const step = e.shiftKey ? 96 : 32;
    if (e.key === 'ArrowDown') setH(cur + step, true);
    else if (e.key === 'ArrowUp') setH(cur - step, true);
    else if (e.key === 'Home') setH(bounds()[0], true);
    else if (e.key === 'End') setH(bounds()[1], true);
    else if (e.key === 'Enter') setH(null, true);
    else return;
    e.preventDefault();
  });
  const onResize = () => place();
  window.addEventListener('resize', onResize);
  offs.push(() => window.removeEventListener('resize', onResize));
  let ro = null;
  try { ro = new ResizeObserver(onResize); if (pane()) ro.observe(pane()); offs.push(() => ro.disconnect()); } catch { /* old browser: window resize only */ }
  place();

  // ---------------------------------------------------------------- data
  const specSources = () => getState().spec?.sources || {};
  const isOn = (f) => { const s = specSources(); return f.id in s ? s[f.id] !== false : f.enabled !== false; };
  const fromSite = (f) => f.origin === 'store';
  const catOf = (f) => ({ page: fromSite(f) && f.kind !== 'pdf', upload: !fromSite(f) && !f.sample, pdf: f.kind === 'pdf', md: isMd(f), edited: !!f.edited, off: !isOn(f), sample: !!f.sample });
  async function load({ quiet = false } = {}) {
    if (!quiet) root.setAttribute('aria-busy', 'true');
    try {
      const r = await api.listFiles();
      files = Array.isArray(r?.files) ? r.files : [];
      hosts = Array.isArray(r?.hosts) ? r.hosts : [];
      if (r && 'refreshJob' in r) job = r.refreshJob || job;
      if (r?.editLimit) editLimit = Number(r.editLimit) || editLimit;
      loaded = true;
    } catch (err) {
      if (!loaded) { empty.hidden = false; empty.textContent = 'Couldn’t load your files just now. Try again in a moment.'; }
      if (err?.code === 'kd_reconnect') setReconnect(true);
    } finally { root.removeAttribute('aria-busy'); }
    render();
  }
  function setReconnect(v) { reconnect = !!v; kdNote.hidden = !reconnect; }

  // ---------------------------------------------------------------- render
  function counts() {
    const live = files.filter((f) => f.stage !== 'rejected');
    const on = live.filter(isOn).length;
    return { total: live.length, on, off: live.length - on };
  }
  function filtered() {
    const text = q.value.trim().toLowerCase();
    const kind = kindSel.value;
    return files.filter((f) => (kind === 'all' || catOf(f)[kind]) && (!text || `${f.name} ${f.url || ''} ${f.path || ''}`.toLowerCase().includes(text)));
  }
  function render() {
    const c = counts();
    sumEl.textContent = c.total ? `${plural(c.total, 'file')} · ${fmtInt(c.on)} on · ${fmtInt(c.off)} off` : 'No files yet';
    renderSites();
    const list0 = filtered();
    const page = list0.slice(0, shown);
    const filtering = q.value.trim() || kindSel.value !== 'all';
    countEl.textContent = !loaded ? 'Loading your files…' : filtering ? `Showing ${fmtInt(list0.length)} of ${plural(c.total, 'file')}` : `${plural(c.total, 'file')}`;
    // keep the keyboard where it was: the focused control is found again by file id and role after the rebuild
    const ae = document.activeElement;
    const keep = ae && list.contains(ae) ? { id: ae.closest('[data-id]')?.dataset.id, act: ae.dataset.act } : null;
    list.replaceChildren(...page.map(row));
    if (keep?.id) list.querySelector(`[data-id="${CSS.escape(keep.id)}"] [data-act="${CSS.escape(keep.act || '')}"]`)?.focus({ preventScroll: true });
    empty.hidden = !loaded || page.length > 0;
    if (loaded && !page.length) empty.textContent = c.total ? 'No files match. Clear the filter to see them all.' : 'No files yet. Add files, or import pages from your website.';
    more.hidden = list0.length <= shown;
    more.textContent = `Show more (${fmtInt(list0.length - shown)} left)`;
  }
  function renderSites() {
    const items = [];
    for (const s of hosts) {
      const running = job && job.state === 'running' && job.host === s.host;
      const btn = h('button', { type: 'button', class: 'btn btn-ghost fm-btn fm-btn-sm fm-refresh-all', dataset: { host: s.host }, disabled: !!(job && job.state === 'running') || reconnect,
        onclick: () => refreshAll(s.host) }, ico('refresh', 14), `Refresh all from ${s.host}`);
      items.push(h('div', { class: 'fm-site' }, h('p', { class: 'fm-site-l' }, ico('link', 14), h('span', null, `${plural(s.files, 'page')} from ${s.host}`)), running ? null : btn));
    }
    if (job && (job.state === 'running' || job.finishedAt)) items.push(jobBox());
    sites.replaceChildren(...items);
    sites.hidden = !items.length;
  }
  function jobBox() {
    const j = job;
    const c = j.counts || {};
    if (j.state === 'running') {
      const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
      return h('div', { class: 'fm-job', dataset: { state: 'running' } },
        h('p', { class: 'fm-job-t' }, `Refreshing pages from ${j.host}: ${fmtInt(j.done)} of ${fmtInt(j.total)}`),
        h('div', { class: 'fm-job-bar', role: 'progressbar', 'aria-label': `Refreshing pages from ${j.host}`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, h('span', { style: `width:${pct}%` })),
        h('p', { class: 'fm-job-s' }, `${fmtInt(c.updated || 0)} updated · ${fmtInt(c.unchanged || 0)} unchanged · ${fmtInt(c.failed || 0)} failed · ${fmtInt(c.gone || 0)} gone`,
          h('button', { type: 'button', class: 'btn btn-ghost fm-btn fm-btn-sm', onclick: () => api.cancelRefresh().catch(() => {}) }, 'Stop')));
    }
    const head0 = j.state === 'done' ? `Refreshed ${j.host} ${ago(j.finishedAt)}` : j.state === 'cancelled' ? `Refresh of ${j.host} stopped` : `Refresh of ${j.host} didn’t finish`;
    const parts = [`${fmtInt(c.updated || 0)} updated`, `${fmtInt(c.unchanged || 0)} unchanged`, `${fmtInt(c.failed || 0)} failed`, `${fmtInt(c.gone || 0)} gone (not found)`];
    if (c.skipped) parts.push(`${fmtInt(c.skipped)} kept with your edits`);
    return h('div', { class: 'fm-job', dataset: { state: j.state } },
      h('p', { class: 'fm-job-t' }, head0, j.error === 'kd_reconnect' ? ': reconnect KnowDrive and try again.' : j.error === 'quota' ? ': your bot is at its storage limit.' : ''),
      h('p', { class: 'fm-job-s' }, parts.join(' · ')),
      j.gone?.length ? h('details', { class: 'fm-gone' }, h('summary', null, `Pages no longer on the site (${fmtInt(j.gone.length)})`),
        h('ul', null, j.gone.map((g) => h('li', null, g.name)))) : null,
      h('button', { type: 'button', class: 'fm-link fm-job-x', onclick: () => { job = null; render(); } }, 'Dismiss'));
  }
  function row(f) {
    const on = isOn(f);
    const site = fromSite(f);
    const url = site ? safeUrl(f.url) : null;
    const failed = f.stage === 'failed';
    const ready = f.stage === 'ready';
    const status = failed ? 'Couldn’t learn' : ready ? 'Ready' : 'Learning';
    const when = f.edited || f.refreshed ? `Updated ${ago(f.createdAt)}` : f.createdAt ? `Added ${ago(f.createdAt)}` : '';
    const nameId = `fm-n-${f.id}`;
    const sw = h('input', { type: 'checkbox', role: 'switch', class: 'fm-sw-in', dataset: { act: 'toggle' }, disabled: !f.id || failed || reconnect, 'aria-describedby': nameId });
    sw.checked = on;
    sw.addEventListener('change', () => toggle(f, sw.checked));
    const acts = [];
    const btn = (act, label, icoName, run, { primary = false } = {}) => h('button', { type: 'button', class: `btn ${primary ? 'btn-ghost' : 'btn-ghost'} fm-btn fm-btn-sm fm-act`, dataset: { act }, disabled: busy.has(f.id), onclick: run },
      ico(icoName, 14), h('span', null, label), sr(` ${f.name}`));
    if (f.id && isMd(f)) acts.push(f.sample ? btn('view', 'View', 'eye', () => edit(f.id)) : btn('edit', 'Edit', 'edit', () => edit(f.id)));
    if (f.id && site && !f.sample) acts.push(btn('refresh', busy.has(f.id) ? 'Refreshing…' : 'Refresh', 'refresh', () => refreshOne(f)));
    if (f.id && !site && !f.sample) acts.push(btn('version', 'New version', 'upload', () => newVersion(f)));
    if (f.id && !f.sample) acts.push(btn('remove', 'Remove', 'x', () => remove(f)));
    const tags = [
      f.sample ? h('span', { class: 'chip violet is-label fm-chip' }, 'Sample') : null,
      f.edited ? h('span', { class: 'chip is-label fm-chip fm-chip-edited' }, 'Edited') : null,
      !on ? h('span', { class: 'chip gray is-label fm-chip' }, 'Off') : null,
    ];
    const note = notes.get(f.id);
    const typeLabel = site && f.kind !== 'pdf' ? `Website ${PAGE_LABEL[f.page] || 'page'}` : (TYPE_LABEL[f.kind] || (extOf(f.name) || 'file').toUpperCase());
    return h('li', { class: 'fm-row', dataset: { id: f.id || '', off: on ? '' : 'off', stage: f.stage || '' } },
      h('span', { class: 'fm-fico', 'aria-hidden': 'true', html: fileIcon(f.kind, { size: 22 }) }),
      h('div', { class: 'fm-main' },
        h('p', { class: 'fm-name' }, h('span', { class: 'fm-name-t', id: nameId, title: f.name }, f.name), ...tags),
        h('p', { class: 'fm-meta' },
          h('span', null, typeLabel),
          site ? (url ? h('span', null, 'From ', h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: 'fm-link', title: url }, shortUrl(url), sr(' (opens in a new tab)'))) : h('span', null, 'From your website'))
            : h('span', null, f.sample ? 'Sample file' : 'Uploaded'),
          h('span', null, fmtSize(f.bytes)),
          f.atoms ? h('span', null, plural(f.atoms, 'atom')) : null,
          h('span', { class: `fm-st fm-st-${failed ? 'bad' : ready ? 'ok' : 'busy'}` }, status),
          when ? h('span', { title: fullTime(f.createdAt) }, when) : null),
        failed && f.error?.message ? h('p', { class: 'fm-msg', dataset: { kind: 'bad' } }, f.error.message) : null,
        note ? h('p', { class: 'fm-msg', dataset: { kind: note.kind } }, note.text) : null),
      h('div', { class: 'fm-side' },
        h('label', { class: 'fm-sw', title: on ? 'Used in answers' : 'Not used in answers' }, sw, h('span', { class: 'fm-sw-ui', 'aria-hidden': 'true' }), h('span', { class: 'fm-sw-t' }, 'Use in answers')),
        acts.length ? h('div', { class: 'fm-acts' }, acts) : null));
  }

  // ---------------------------------------------------------------- actions
  function toggle(f, on) {
    emit('spec:request', { patch: { sources: { ...specSources(), [f.id]: on } }, by: 'scope' });
    announce(`${f.name} ${on ? 'is used in answers' : 'is off. It is never used in answers'}.`);
    render();
  }
  const failText = (err, fallback) => (err?.status && err.status < 500 && err.message && !/^HTTP \d/.test(err.message) ? err.message : fallback);
  function handleErr(err, fallback) {
    if (err?.code === 'kd_reconnect') { setReconnect(true); render(); toast('warn', 'Reconnect KnowDrive to change your bot’s files.'); return; }
    toast('error', failText(err, fallback));
  }
  function afterReplace(r) {
    if (r?.sources && typeof r.sources === 'object') {
      // the on/off switch moved to the new version's id on the server: the open Studio follows without a new PATCH
      const s = getState();
      const sources = { ...(s.spec?.sources || {}) };
      for (const k of Object.keys(sources)) if (!(k in r.sources) && files.some((f) => f.id === k)) delete sources[k];
      Object.assign(sources, r.sources);
      emit('spec:local', { sources });
    }
  }
  async function refreshOne(f, { overwriteEdits = false } = {}) {
    if (f.edited && !overwriteEdits) {
      const ok = await confirmAsk({ title: `Replace your edits to ${f.name}?`, body: `You edited this page. Refreshing it from ${shortUrl(f.url || '') || 'its page'} replaces your edits with the page as it is now.`, confirm: 'Refresh and replace edits' });
      if (!ok) return;
      overwriteEdits = true;
    }
    busy.add(f.id); notes.delete(f.id); render();
    try {
      const r = await api.refreshFile(f.id, { overwriteEdits });
      afterReplace(r);
      const id = r?.file?.id || f.id;
      const text = r.status === 'updated' ? `Updated just now. Your bot answers from the new copy once it is read.` : r.status === 'unchanged' ? 'No changes: the page is the same as your copy.'
        : r.status === 'gone' ? 'This page is no longer on the site (not found). Remove it if your bot shouldn’t use it.' : `Couldn’t read the page just now${r.message ? `: ${r.message}` : '.'}`;
      notes.set(id, { kind: r.status === 'updated' ? 'ok' : r.status === 'unchanged' ? 'muted' : 'warn', text });
      announce(`${f.name}: ${text}`);
    } catch (err) { handleErr(err, `Couldn’t refresh ${f.name}. Try again.`); }
    finally { busy.delete(f.id); }
    await load({ quiet: true });
  }
  async function refreshAll(host) {
    try { const r = await api.refreshAll({ host }); job = r.job; render(); announce(`Refreshing pages from ${host}.`); }
    catch (err) { handleErr(err, 'Couldn’t start the refresh. Try again.'); }
  }
  let verTarget = null;
  function newVersion(f) {
    verTarget = f;
    const ext = extOf(f.path || f.name);
    verInput.accept = ext ? `.${ext}` : '';
    verInput.value = '';
    verInput.click();
  }
  verInput.addEventListener('change', async () => {
    const file = verInput.files?.[0]; const f = verTarget; verTarget = null;
    if (!file || !f) return;
    const want = extOf(f.path || f.name);
    if (want && extOf(file.name) !== want) { toast('warn', `Choose a .${want} file: it replaces ${f.name} in place.`); return; }
    busy.add(f.id); render();
    try {
      const r = await api.uploadVersion(f.id, file);
      afterReplace(r);
      notes.set(r?.file?.id || f.id, { kind: 'ok', text: 'New version uploaded. Your bot answers from it once it is read.' });
      announce(`New version of ${f.name} uploaded.`);
    } catch (err) { handleErr(err, `Couldn’t upload the new version of ${f.name}. Try again.`); }
    finally { busy.delete(f.id); }
    await load({ quiet: true });
  });
  async function remove(f) {
    // the Sources panel's own Remove (same confirm, same delete); a file it doesn't list is removed here
    const handled = await new Promise((done) => { emit('files:remove', { id: f.id, done }); setTimeout(() => done(null), 15000); });
    if (handled === false) {
      const ok = await confirmAsk({ title: `Remove ${f.name}?`, body: 'Your bot will stop answering from it. You can add it again any time.', confirm: 'Remove file' });
      if (!ok) return;
      try { await api.deleteFile(f.id); announce(`${f.name} removed`); } catch (err) { if (err?.status !== 404) handleErr(err, `Couldn’t remove ${f.name}. Try again.`); }
    }
    await load({ quiet: true });
    (list.querySelector('[data-act]') || q).focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- the Markdown editor (a modal over the view)
  let E = null;
  async function edit(id) {
    if (E) return;
    let doc;
    try { doc = await api.fileContent(id); }
    catch (err) { handleErr(err, 'Couldn’t open this file just now.'); return; }
    const f = files.find((x) => x.id === id) || { id, name: doc.name };
    const ro = !doc.editable;
    const startText = doc.text;
    const ta = h('textarea', { id: 'fm-ed-text', class: 'input fm-ed-ta', spellcheck: 'true', 'aria-describedby': 'fm-ed-warn fm-ed-size', ...(ro ? { readonly: true } : {}) });
    ta.value = startText;
    const prev = h('div', { class: 'fm-ed-prev', hidden: true, tabindex: '0', role: 'region', 'aria-label': 'Preview' });
    const prevBtn = h('button', { type: 'button', class: 'btn btn-ghost fm-btn fm-btn-sm', 'aria-pressed': 'false' }, ico('eye', 14), 'Preview');
    const size = h('span', { class: 'fm-ed-size', id: 'fm-ed-size' });
    const save = h('button', { type: 'button', class: 'btn btn-primary fm-btn fm-ed-save', hidden: ro }, 'Save to your bot');
    const cancel = h('button', { type: 'button', class: 'btn btn-ghost fm-btn' }, ro ? 'Close' : 'Cancel');
    const err = h('p', { class: 'alert alert-danger fm-ed-err', role: 'alert', hidden: true });
    const src = f.origin === 'store' && safeUrl(doc.url || f.url) ? shortUrl(doc.url || f.url) : null;
    const warn = ro ? 'Sample files can’t be edited. Add your own file to change what your bot says.'
      : `Saving replaces this file in your bot. The new text may differ from what was first imported from the original source${src ? ` (${src})` : ''}, and your bot’s answers will quote your edited version.${src ? ' Refreshing this page from its website later replaces your edits.' : ''}`;
    const box = h('div', { class: 'fm-ed-box' },
      h('header', { class: 'fm-ed-head' }, h('h3', { id: 'fm-ed-t', class: 'fm-ed-t' }, `${ro ? 'View' : 'Edit'} ${f.name}`), prevBtn),
      h('p', { class: 'alert alert-warn fm-ed-warn', id: 'fm-ed-warn' }, warn),
      h('label', { for: 'fm-ed-text', class: 'fm-sr' }, 'Markdown text'), ta, prev, err,
      h('footer', { class: 'fm-ed-foot' }, size, h('span', { class: 'fm-ed-btns' }, cancel, save)));
    const layer = h('div', { class: 'fm-ed', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'fm-ed-t', 'aria-describedby': 'fm-ed-warn' }, h('div', { class: 'fm-ed-scrim', 'aria-hidden': 'true' }), box);
    root.append(layer);
    const before = document.activeElement;
    const bytesOf = () => new Blob([ta.value]).size;
    const dirty = () => !ro && ta.value !== startText;
    const paintSize = () => {
      const b = bytesOf();
      size.textContent = `${fmtSize(b)} of ${fmtSize(editLimit)}${dirty() ? ' · unsaved changes' : ''}`;
      size.dataset.over = b > editLimit ? 'yes' : '';
      save.disabled = !dirty() || b > editLimit || !ta.value.trim();
    };
    paintSize();
    ta.addEventListener('input', paintSize);
    prevBtn.addEventListener('click', () => {
      const on = prevBtn.getAttribute('aria-pressed') !== 'true';
      prevBtn.setAttribute('aria-pressed', String(on));
      if (on) prev.innerHTML = mdPreview(ta.value);
      prev.hidden = !on; ta.hidden = on;
      (on ? prev : ta).focus();
    });
    const onUnload = (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onUnload);
    async function done(force = false) {
      if (!force && dirty()) {
        const ok = await confirmAsk({ title: 'Discard your changes?', body: `Your edits to ${f.name} aren’t saved yet.`, confirm: 'Discard changes' });
        if (!ok) { ta.hidden ? prev.focus() : ta.focus(); return; }
      }
      window.removeEventListener('beforeunload', onUnload);
      layer.remove(); E = null;
      (before && before.isConnected ? before : list.querySelector(`[data-id="${CSS.escape(id)}"] [data-act]`) || q).focus({ preventScroll: true });
    }
    cancel.addEventListener('click', () => done());
    save.addEventListener('click', async () => {
      err.hidden = true;
      save.disabled = true; save.textContent = 'Saving…';
      try {
        const r = await api.saveFileContent(id, ta.value);
        afterReplace(r);
        notes.set(r?.file?.id || id, { kind: 'ok', text: 'Saved. Your bot answers from your edited text once it is read.' });
        toast('success', `Saved ${f.name}. Your bot answers from the new text once it is read.`);
        announce(`Saved ${f.name}.`);
        await done(true);
        await load({ quiet: true });
      } catch (e) {
        if (e?.code === 'kd_reconnect') setReconnect(true);
        err.textContent = e?.code === 'kd_reconnect' ? 'Your KnowDrive sign-in needs reconnecting before this file can be saved. Your text is still here.' : failText(e, 'Couldn’t save just now. Your text is still here; try again.');
        err.hidden = false;
        save.textContent = 'Save to your bot';
        paintSize();
      }
    });
    layer.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); return; }
      if (e.key === 'Tab') {
        const els = [...box.querySelectorAll('button, textarea, [tabindex="0"], a[href]')].filter((x) => !x.hidden && !x.disabled && x.offsetParent !== null);
        if (!els.length) return;
        const i = els.indexOf(document.activeElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); els[els.length - 1].focus(); }
        else if (!e.shiftKey && i === els.length - 1) { e.preventDefault(); els[0].focus(); }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !ro) { e.preventDefault(); if (!save.disabled) save.click(); }
    });
    E = { layer, close: done };
    ta.focus({ preventScroll: true });
    try { ta.setSelectionRange(0, 0); ta.scrollTop = 0; } catch { /* ignore */ }
  }

  // ---------------------------------------------------------------- open / close, live updates
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !E && !e.defaultPrevented) { e.preventDefault(); close(); }
  });
  let qTimer = 0;
  q.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { shown = PAGE; render(); }, 150); });
  kindSel.addEventListener('change', () => { shown = PAGE; render(); });
  let reloadTimer = 0;
  const reloadSoon = (ms = 500) => { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => load({ quiet: true }), ms); };
  offs.push(on('change:spec', () => render()));
  offs.push(on('files:replaced', () => reloadSoon(200)));
  offs.push(on('file:removed', () => reloadSoon(200)));
  offs.push(on('files:added', () => reloadSoon(800)));
  offs.push(on('file:ready', () => reloadSoon(600)));
  offs.push(on('files:refresh', (d) => {
    if (!d) return;
    const finished = job && job.state === 'running' && d.state !== 'running';
    job = d; render();
    if (finished || d.state !== 'running') {
      reloadSoon(150);
      if (finished) { const c = d.counts || {}; announce(`Refresh of ${d.host} finished: ${c.updated || 0} updated, ${c.unchanged || 0} unchanged, ${c.failed || 0} failed, ${c.gone || 0} gone.`); }
    }
  }));
  offs.push(on('kd:event', (d) => { if (d && d.status) { setReconnect(d.status === 'reconnect'); render(); } }));
  const tick = setInterval(() => { if (!E && !root.contains(document.activeElement)) render(); }, 30000);
  offs.push(() => clearInterval(tick));

  // force: the bot changed or the landing came back (the view belongs to the bot that was open): no prompt, unsaved
  // edits to that bot's file are dropped
  function close({ force = false } = {}) {
    if (E && !force) { E.close(); return; }
    if (E) E.close(true);
    for (const off of offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    clearTimeout(reloadTimer); clearTimeout(qTimer);
    root.remove();
    document.documentElement.removeAttribute('data-files-open');
    V = null;
    announce('Files view collapsed.');
    // back to the opener, or to a Manage files button that is on screen (the Sources one, or the one beside Files when
    // the files are hidden)
    const back = opener && opener.isConnected && opener.offsetParent ? opener
      : [...document.querySelectorAll('.in-btn-manage, #st-files-manage, #st-files-tgl')].find((b) => b.offsetParent);
    try { back?.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  function focusFirst() { (loaded && files.length ? q : root.querySelector('.fm-title')).focus({ preventScroll: true }); }

  render();
  load().then(() => { if (!E) focusFirst(); });
  root.querySelector('.fm-title').focus({ preventScroll: true });
  announce('Files view expanded.');
  return { close, focusFirst, edit, el: root, reload: () => load({ quiet: true }) };
}
