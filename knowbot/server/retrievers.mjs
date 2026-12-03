// KnowBot retrievers — local BM25 over corpus/ and knowDrive REST search.
// Node 22, no dependencies.
import { promises as fsp, watch as fsWatch, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { hitPage, hitSection } from '../lib/knowbot.js';

// ---------------------------------------------------------------- frontmatter

/** Parse a markdown file with optional YAML frontmatter (flat key: value only). */
export function parseFrontmatter(src) {
  const meta = {};
  let body = src.replace(/^﻿/, '');
  const m = body.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (m) {
    body = body.slice(m[0].length);
    let lastKey = null;
    for (const line of m[1].split(/\r?\n/)) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const kv = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (kv) {
        lastKey = kv[1];
        meta[lastKey] = unquote(stripComment(kv[2]));
      } else if (lastKey && /^\s+-\s+/.test(line)) {
        // simple YAML list
        const v = unquote(line.replace(/^\s+-\s+/, '').trim());
        if (!Array.isArray(meta[lastKey])) meta[lastKey] = meta[lastKey] ? [meta[lastKey]] : [];
        meta[lastKey].push(v);
      }
    }
  }
  return { meta, body };
}

function stripComment(v) {
  // strip trailing "  # comment" or "(comment)" only when value is unquoted
  v = v.trim();
  if (/^["']/.test(v)) return v;
  return v.replace(/\s+#.*$/, '').trim();
}

function unquote(v) {
  v = String(v).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  if (v.startsWith('[') && v.endsWith(']')) {
    return v.slice(1, -1).split(',').map((s) => unquote(s)).filter(Boolean);
  }
  return v;
}

// ---------------------------------------------------------------- tokenization

const STOPWORDS = new Set(`a about above after again against all am an and any are aren't as at be because been before
being below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each
few for from further had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself him himself
his how how's i i'd i'll i'm i've if in into is isn't it it's its itself let's me more most mustn't my myself no nor not of
off on once only or other ought our ours ourselves out over own same shan't she she'd she'll she's should shouldn't so some
such than that that's the their theirs them themselves then there there's these they they'd they'll they're they've this
those through to too under until up very was wasn't we we'd we'll we're we've were weren't what what's when when's where
where's which while who who's whom why why's with won't would wouldn't you you'd you'll you're you've your yours yourself
yourselves also just will may might must shall get got tell please us yes s t`.split(/\s+/));

/** Light English stemmer (plural / -ing / -ed / -ly). Deterministic and symmetric for index + query. */
export function stem(w) {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('ing') && w.length > 5) { w = w.slice(0, -3); return undouble(w); }
  if (w.endsWith('edly') && w.length > 6) return undouble(w.slice(0, -4));
  if (w.endsWith('ed') && w.length > 4) { w = w.slice(0, -2); return undouble(w); }
  if (w.endsWith('ly') && w.length > 5) return w.slice(0, -2);
  if (w.endsWith('es') && /(ches|shes|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}
function undouble(w) {
  if (w.length > 3 && /([bdfgmnprt])\1$/.test(w)) return w.slice(0, -1);
  if (w.endsWith('e') && w.length > 4) return w.slice(0, -1);
  return w;
}

export function tokenize(text) {
  const out = [];
  const norm = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  for (const raw of norm.split(/[^a-z0-9']+/)) {
    const w = raw.replace(/^'+|'+$/g, '').replace(/'s$/, '');
    if (!w || STOPWORDS.has(w)) continue;
    if (w.length === 1 && !/[0-9]/.test(w)) continue;
    const s = stem(w.replace(/'/g, ''));
    // also strip trailing 'e' so "ship"/"shipping"/"shipped" & "return"/"returns" & "store"/"stores" align
    out.push(s.length > 4 && s.endsWith('e') ? s.slice(0, -1) : s);
  }
  return out;
}

// ---------------------------------------------------------------- chunking

const wc = (s) => (s.match(/\S+/g) || []).length;

/** Split body into ~120–350-word chunks on heading / paragraph boundaries. */
export function chunkMarkdown(body, { min = 120, max = 350 } = {}) {
  // sections by heading
  const lines = body.split(/\r?\n/);
  const sections = [];
  let cur = { heading: '', lines: [] };
  for (const line of lines) {
    if (/^#{1,6}\s+/.test(line)) {
      if (cur.lines.join('').trim() || cur.heading) sections.push(cur);
      cur = { heading: line.replace(/^#+\s+/, '').trim(), lines: [line] };
    } else cur.lines.push(line);
  }
  if (cur.lines.join('').trim()) sections.push(cur);

  // paragraphs (with heading attached to the following paragraph), splitting oversized ones by sentence
  const paras = [];
  for (const sec of sections) {
    const ps = sec.lines.join('\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    let pendingHeading = '';
    for (const p of ps) {
      if (/^#{1,6}\s+[^\n]*$/.test(p)) { pendingHeading += (pendingHeading ? '\n' : '') + p; continue; }
      const full = pendingHeading ? pendingHeading + '\n' + p : p;
      pendingHeading = '';
      if (wc(full) <= max) paras.push({ text: full, heading: sec.heading });
      else {
        const sentences = full.match(/[^.!?\n]+(?:[.!?]+|\n|$)\s*/g) || [full];
        let buf = '';
        for (const s of sentences) {
          if (buf && wc(buf) + wc(s) > max) { paras.push({ text: buf.trim(), heading: sec.heading }); buf = ''; }
          // pathological single "sentence" longer than max: hard split by words
          if (wc(s) > max) {
            const words = s.split(/\s+/);
            for (let i = 0; i < words.length; i += max) paras.push({ text: words.slice(i, i + max).join(' '), heading: sec.heading });
            continue;
          }
          buf += s;
        }
        if (buf.trim()) paras.push({ text: buf.trim(), heading: sec.heading });
      }
    }
    if (pendingHeading) paras.push({ text: pendingHeading, heading: sec.heading });
  }

  // greedy merge to reach min without exceeding max
  const chunks = [];
  let buf = [], words = 0, heading = '';
  for (const p of paras) {
    const n = wc(p.text);
    if (buf.length && words + n > max) { chunks.push({ text: buf.join('\n\n'), heading }); buf = []; words = 0; }
    if (!buf.length) heading = p.heading;
    buf.push(p.text); words += n;
    if (words >= min) { chunks.push({ text: buf.join('\n\n'), heading }); buf = []; words = 0; }
  }
  if (buf.length) {
    const last = chunks[chunks.length - 1];
    if (last && words < min / 2 && wc(last.text) + words <= max + 60) last.text += '\n\n' + buf.join('\n\n');
    else chunks.push({ text: buf.join('\n\n'), heading });
  }
  return chunks.filter((c) => c.text.trim());
}

// ---------------------------------------------------------------- local retriever

function titleFromFilename(filename) {
  const base = path.basename(String(filename || ''), path.extname(String(filename || '')));
  return base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase()) || String(filename || '');
}

async function walkMd(dir, root = dir, out = []) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkMd(p, root, out);
    else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) out.push(p);
  }
  return out;
}

export class LocalRetriever {
  /**
   * @param {{ corpusDir: string, watch?: boolean, k1?: number, b?: number, titleBoost?: number, maxPerFile?: number, logger?: Function }} opts
   */
  constructor({ corpusDir, watch = true, k1 = 1.2, b = 0.75, titleBoost = 2.0, maxPerFile = 2, logger = () => {} }) {
    this.corpusDir = path.resolve(corpusDir);
    this.k1 = k1; this.b = b; this.titleBoost = titleBoost; this.maxPerFile = maxPerFile;
    this.log = logger;
    this.docs = new Map();   // filename -> { filename, title, url, meta }
    this.chunks = [];        // { filename, title, url, text, tf: Map, len, titleTerms: Set }
    this.df = new Map();
    this.avgLen = 1;
    this.loadedAt = 0;
    this.ready = this.reindex();
    if (watch) this._watch();
  }

  get name() { return 'local'; }
  get fileCount() { return this.docs.size; }
  get chunkCount() { return this.chunks.length; }

  async reindex() {
    const t0 = Date.now();
    const files = await walkMd(this.corpusDir);
    const docs = new Map();
    const chunks = [];
    for (const abs of files.sort()) {
      let src;
      try { src = await fsp.readFile(abs, 'utf8'); } catch { continue; }
      const filename = path.relative(this.corpusDir, abs).split(path.sep).join('/');
      const { meta, body } = parseFrontmatter(src);
      const title = (typeof meta.title === 'string' && meta.title) || firstHeading(body) || titleFromFilename(filename);
      const url = typeof meta.url === 'string' && meta.url ? meta.url : null;
      docs.set(filename, { filename, title, url, meta });
      const titleTerms = new Set(tokenize(title));
      for (const c of chunkMarkdown(body)) {
        const text = `${title}\n\n${c.text}`;
        const terms = tokenize(text);
        const tf = new Map();
        for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
        chunks.push({ filename, title, url, text, tf, len: terms.length, titleTerms, section: hitSection({ breadcrumb: c.heading }, title) });
      }
    }
    const df = new Map();
    for (const c of chunks) for (const t of c.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    this.docs = docs; this.chunks = chunks; this.df = df;
    this.avgLen = chunks.length ? chunks.reduce((a, c) => a + c.len, 0) / chunks.length : 1;
    this.loadedAt = Date.now();
    this.log(`[retriever] indexed ${docs.size} files / ${chunks.length} chunks from ${this.corpusDir} in ${Date.now() - t0}ms`);
    return { files: docs.size, chunks: chunks.length, ms: Date.now() - t0 };
  }

  _watch() {
    let timer = null;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { this.ready = this.reindex().catch((e) => this.log(`[retriever] reindex failed: ${e.message}`)); }, 400);
      timer.unref?.();
    };
    const tryWatch = () => {
      if (!existsSync(this.corpusDir)) {
        // corpus not created yet: poll until it appears
        const iv = setInterval(() => { if (existsSync(this.corpusDir)) { clearInterval(iv); schedule(); tryWatch(); } }, 2000);
        iv.unref?.();
        return;
      }
      try {
        this.watcher = fsWatch(this.corpusDir, { recursive: true, persistent: false }, schedule);
        this.watcher.on('error', () => {});
      } catch (e) {
        this.log(`[retriever] fs.watch unavailable (${e.message}); use /api/reindex`);
      }
    };
    tryWatch();
  }

  close() { try { this.watcher?.close(); } catch {} }

  idf(t) {
    const n = this.chunks.length, d = this.df.get(t) || 0;
    return Math.log(1 + (n - d + 0.5) / (d + 0.5));
  }

  /** Corpus-relative path for a bare file name; ambiguous names are settled by the title found in `text`. */
  resolveBasename(base, text = '') {
    const hits = [...this.docs.values()].filter((d) => d.filename.split('/').pop() === base);
    if (hits.length <= 1) return hits[0]?.filename ?? null;
    const t = String(text).match(/^title:\s*"?(.+?)"?\s*$/m)?.[1];
    return (t && hits.find((d) => d.title === t)?.filename) || null;
  }

  /** Lookup frontmatter for a corpus-relative filename. */
  lookup(filename) {
    if (!filename) return null;
    const f = String(filename).replace(/^\/+/, '');
    return this.docs.get(f) || this.docs.get(f.replace(/^corpus\//, '')) || null;
  }

  async search(query, k = 6) {
    await this.ready;
    k = Math.max(1, Math.min(50, Number(k) || 6));
    const qTerms = [...new Set(tokenize(query))];
    if (!qTerms.length || !this.chunks.length) return { source: 'local', results: [] };
    const idf = new Map(qTerms.map((t) => [t, this.idf(t)]));
    const scored = [];
    for (const c of this.chunks) {
      let s = 0, matched = 0;
      for (const t of qTerms) {
        const f = c.tf.get(t);
        if (f) {
          matched++;
          s += idf.get(t) * (f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + this.b * c.len / this.avgLen));
        }
        if (c.titleTerms.has(t)) s += idf.get(t) * this.titleBoost;
      }
      // canonical answer cards are curated, verified summaries: prefer them when they match as well as the raw files
      if (s > 0 && matched) scored.push({ c, s: s * (0.6 + 0.4 * matched / qTerms.length) * (c.filename.startsWith('canonical/') ? 1.3 : 1) });
    }
    scored.sort((a, b) => b.s - a.s);
    const perFile = new Map();
    const results = [];
    for (const { c, s } of scored) {
      const n = perFile.get(c.filename) || 0;
      if (n >= this.maxPerFile) continue;
      perFile.set(c.filename, n + 1);
      results.push({
        file_id: `local:${c.filename}`,
        filename: c.filename,
        title: c.title,
        url: c.url,
        score: Math.round((s / (s + 8)) * 10000) / 10000, // squash BM25 into (0,1) so it is comparable to knowDrive scores
        bm25: Math.round(s * 1000) / 1000,
        text: c.text,
        ...(c.section ? { section: c.section } : {}), // the chunk's heading, when it is not just the title
      });
      if (results.length >= k) break;
    }
    return { source: 'local', results };
  }
}

function firstHeading(body) {
  const m = body.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : '';
}

// ---------------------------------------------------------------- knowDrive retriever

export class KnowDriveRetriever {
  /**
   * @param {{ baseUrl: string, apiKey: string, store: string, local: LocalRetriever, timeoutMs?: number, logger?: Function }} opts
   */
  constructor({ baseUrl, apiKey, store, tag = 'bucket:ugm', prefix = '', local, timeoutMs = 8000, logger = () => {}, minSimilarity = 0, canonicalMargin = -0.01, rescueMargin = -0.03, exclude = [], cards = true, include = [], dirFilter = true, prefixFilter = true, resolver = null, botId = null, fetchVia = null, any = [], citeFromTags = false,
    external = false, effort = 'low', maxResults = 12, retryDelayMs = 1000 }) {
    this.baseUrl = String(baseUrl || 'https://knowdrive.ai').replace(/\/+$/, '');
    // fetchVia(path, init) → Response: a store reached through someone else's sign-in (a launched bot's customer store,
    // server/kdaccount.mjs), which brings its own Authorization and refreshes it; apiKey is then unused
    this.fetchVia = typeof fetchVia === 'function' ? fetchVia : null;
    this.apiKey = apiKey; this.store = store; this.local = local; this.timeoutMs = timeoutMs; this.log = logger;
    this.minSimilarity = Number(minSimilarity) || 0; this.canonicalMargin = Number(canonicalMargin) || 0; this.rescueMargin = Number(rescueMargin) || 0; this.cards = cards !== false;
    this.exclude = (Array.isArray(exclude) ? exclude : String(exclude || '').split(',')).map((t) => t.trim()).filter(Boolean);
    this.tag = tag; // null: no bucket tag (a connected store searched whole, or by its scope tags only)
    // a connected store (server/instances.mjs external buckets): hits are cited from the pipeline's own metadata
    // (title: tag, breadcrumb, source:<host>), since its files carry no title or URL attributes
    this.citeFromTags = !!citeFromTags;
    // a connected store (external: true) is a big store on someone else's deployment: ONE light hybrid search per question
    // (effort, maxResults; the relevance floor read from its hits' vector distance), one retry after retryDelayMs on a
    // busy answer (503 memory_busy, 429), and the visitor's abort honoured. KnowBot's own stores keep the old path.
    this.external = !!external;
    this.effort = this.external && effort ? String(effort) : null;
    this.maxResults = this.external ? Math.max(1, Math.min(50, Number(maxResults) || 12)) : null;
    this.retryDelayMs = Math.max(0, Number(retryDelayMs) || 0);
    this.extState = { effortOk: true }; // shared by withMask copies: a deployment that rejects `effort` is asked without it
    this.anyOf = (Array.isArray(any) ? any : []).map((t) => String(t).trim().toLowerCase()).filter(Boolean);
    this.prefix = String(prefix || '').replace(/^\/+/, '');
    // KnowDrive tags every file with its folders (dir:<segment>), so the prefix is enforced in the search itself:
    // a same-named file outside the folder can't take a result slot.
    // Tag-scoped buckets (dirFilter/prefixFilter off) are defined by tags alone; the prefix then only shortens names.
    this.dirFilter = dirFilter !== false; this.prefixFilter = prefixFilter !== false;
    // resolve mode (server/evidence.mjs createResolver, KNOWBOT_EVIDENCE=resolve): query() reads the sidecar's ranked
    // window instead of knowDrive's search; null (or any failure): knowDrive's search, as before
    this.resolver = resolver || null;
    this.botId = botId; // the bot this retriever answers for (KNOWBOT_EVIDENCE_BOTS matches it)
    this.resolved = new Map(); // in-flight / recent windows: key -> { at, p }
    this.allOf = [...(this.tag ? [this.tag] : []), ...(this.dirFilter ? this.prefix.split('/').filter(Boolean).map((d) => `dir:${d}`) : []),
      ...(Array.isArray(include) ? include : []).filter(Boolean)];
  }

  get name() { return 'knowdrive'; }

  /** The same retriever narrowed by a mask: extra required tags and extra excluded tags. */
  withMask({ require = [], exclude = [] } = {}) {
    if (!require.length && !exclude.length) return this;
    const r = Object.create(Object.getPrototypeOf(this));
    Object.assign(r, this, { allOf: [...this.allOf, ...require], exclude: [...this.exclude, ...exclude] });
    return r;
  }

  /**
   * Resolve mode: the ranked window for a question under this retriever's tags (plus extraAllOf), shared by the
   * hybrid, vector and card queries of one search (they ask the same question). null: not in resolve mode, or it failed.
   * @returns {Promise<null | { docs: object[], digest: string|null }>}
   */
  resolveWindow(query, extraAllOf = []) {
    if (!this.resolver) return Promise.resolve(null);
    const scope = { tags_all: [...this.allOf, ...extraAllOf], ...(this.anyOf.length ? { tags_any: [...this.anyOf] } : {}), tags_none: [...this.exclude] };
    const key = JSON.stringify([query, scope]);
    const now = Date.now();
    for (const [k, v] of this.resolved) if (now - v.at > 10000) this.resolved.delete(k);
    let hit = this.resolved.get(key);
    if (!hit) {
      hit = { at: now, p: this.resolver.resolve({ store: this.store, question: query, scope, limit: 20, bot: this.botId }).catch(() => null) };
      this.resolved.set(key, hit);
    }
    return hit.p;
  }

  /** One search request per question (connected stores): the answer pipeline then skips its extra similarity and rewrite searches. */
  get oneSearch() { return this.external; }

  async query(query, k, mode, extraAllOf = [], signal = null) {
    if (this.resolver && (mode === 'hybrid' || mode === 'vector')) {
      const w = await this.resolveWindow(query, extraAllOf);
      if (w) {
        // hybrid: resolve's ranked order; vector: the same passages nearest first, scored by similarity as a vector
        // search scores them (score = 1 - distance/2, the passage's cosine with the question)
        if (mode === 'hybrid') return w.docs.slice(0, k);
        return w.docs.filter((d) => d.distance != null).map((d) => ({ ...d, score: 1 - d.distance / 2 })).sort((a, b) => b.score - a.score).slice(0, k);
      }
    }
    const p = `/api/v1/vector_stores/${encodeURIComponent(this.store)}/search`;
    const all = [...this.allOf, ...extraAllOf];
    const filter = all.length || this.anyOf.length || this.exclude.length ? { filter: { ...(all.length ? { all_of: all } : {}), ...(this.anyOf.length ? { any_of: this.anyOf } : {}), ...(this.exclude.length ? { none_of: this.exclude } : {}) } } : {};
    if (this.external) return this.queryExternal(p, { query, max_num_results: k, mode, text: 'raw', fields: 'tags,uri,score,text,file_id,metadata', ...filter }, signal);
    const body = JSON.stringify({ query, max_num_results: k, mode, text: 'raw', ...(this.prefixFilter ? {} : { fields: 'tags,uri,score,text,file_id,metadata' }), ...filter });
    const res = this.fetchVia ? await this.fetchVia(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body, timeout: this.timeoutMs }) : await fetch(`${this.baseUrl}${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${typeof this.apiKey === 'function' ? this.apiKey() : this.apiKey}` },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`knowDrive HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    return Array.isArray(json?.data) ? json.data : [];
  }

  /**
   * A connected store's search request: one deadline (timeoutMs) for the whole call, the caller's abort signal, one
   * retry after retryDelayMs on 503/429 (the store's memory_busy), and, if the deployment rejects `effort` (400), one
   * retry without it (remembered).
   */
  async queryExternal(p, req, signal) {
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const sig = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let busyRetried = false;
    for (;;) {
      const withEffort = !!this.effort && this.extState.effortOk;
      const body = JSON.stringify(withEffort ? { ...req, effort: this.effort } : req);
      const res = await fetch(`${this.baseUrl}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${typeof this.apiKey === 'function' ? this.apiKey() : this.apiKey}` },
        body, signal: sig,
      });
      if (res.ok) { const json = await res.json(); return Array.isArray(json?.data) ? json.data : []; }
      const text = (await res.text()).slice(0, 200);
      if (res.status === 400 && withEffort && /effort/i.test(text)) {
        this.extState.effortOk = false;
        this.log(`[retriever] the connected store rejected effort=${this.effort}; searching without it`);
        continue;
      }
      if ((res.status === 503 || res.status === 429) && !busyRetried) {
        busyRetried = true;
        this.log(`[retriever] the connected store is busy (HTTP ${res.status}); retrying once`);
        await sleepAbortable(this.retryDelayMs, sig);
        continue;
      }
      throw new Error(`knowDrive HTTP ${res.status}: ${text}`);
    }
  }

  /**
   * A connected store: ONE hybrid search. Its hits carry the vector branch's `distance` (similarity = 1 - distance/2),
   * which is the relevance floor; a hit without a distance (the vector branch did not reach it) is kept only when the
   * full-text side matched it (`fts_rank`). Each result carries its `similarity` when known.
   */
  async searchExternal(query, k, signal) {
    const hits = await this.query(query, Math.max(k, this.maxResults), 'hybrid', [], signal);
    const results = [];
    for (const d of hits) {
      const r = d ? this.mapResult(d) : null;
      if (!r || !r.text) continue;
      const dist = d.distance != null && Number.isFinite(Number(d.distance)) ? Number(d.distance) : null;
      if (dist == null && d.fts_rank == null) continue;
      results.push(dist == null ? r : { ...r, similarity: 1 - dist / 2 });
    }
    results.sort((a, b) => b.score - a.score);
    if (!(this.minSimilarity > 0)) return { source: 'knowdrive', results: results.slice(0, k) };
    const sims = results.map((r) => r.similarity).filter((x) => typeof x === 'number');
    if (!sims.length) {
      // no vector distances at all: the floor can't be measured; only full-text matches remain (top unknown)
      return { source: 'knowdrive', results: results.slice(0, k), floor: { top: null, min: this.minSimilarity, canonical: [] } };
    }
    const top = Math.max(...sims);
    if (top < this.minSimilarity) return { source: 'knowdrive', results: [], floor: { top, min: this.minSimilarity } };
    return { source: 'knowdrive', results: results.slice(0, k), floor: { top, min: this.minSimilarity, canonical: [] } };
  }

  async search(query, k = 6, signal = null) {
    k = Math.max(1, Math.min(50, Number(k) || 6));
    try {
      if (this.external) return await this.searchExternal(query, k, signal && typeof signal.addEventListener === 'function' ? signal : null);
      // Hybrid ranks; a parallel vector query supplies an absolute similarity (hybrid scores are rank fusion and
      // ignore max_distance), used for the relevance floor and to surface canonical answer cards first.
      const floor = this.minSimilarity > 0;
      // A third, card-only query: there are few answer cards, so the right one ranks well there even when
      // general hybrid results would crowd it out.
      const wantCards = floor && this.cards && !this.exclude.includes('kind:canonical');
      let [hybrid, vector, cardHits] = await Promise.all([this.query(query, k, 'hybrid'), floor ? this.query(query, 5, 'vector') : [],
        wantCards ? this.query(query, 3, 'vector', ['kind:canonical']) : []]);
      // Production: a pure vector search under a narrow tag filter (a bot's bucket) can come back empty while hybrid,
      // same filter, finds the atoms and still reports each hit's vector `distance`. Use those hits, scored by that
      // distance (similarity = 1 - distance/2), never by the hybrid RRF score.
      const byDistance = (docs) => docs.filter((d) => d && d.distance != null && Number.isFinite(Number(d.distance)))
        .map((d) => ({ ...d, score: 1 - Number(d.distance) / 2 }));
      if (floor && !vector.length && hybrid.length) vector = byDistance(hybrid).sort((a, b) => b.score - a.score).slice(0, 5);
      if (wantCards && !cardHits.length) cardHits = byDistance(await this.query(query, 3, 'hybrid', ['kind:canonical']));
      await this.local?.ready; // title/url lookups need the local frontmatter index
      // defense in depth: when a prefix is configured, only hits under it (tag window is the primary guard)
      const results = hybrid.map((d) => this.mapResult(d)).filter((r) => r && r.text);
      results.sort((a, b) => b.score - a.score);
      // resolve mode: the receipt of the window these results came from (proof page)
      const receipt = this.resolver ? (await this.resolveWindow(query))?.digest || null : null;
      const withReceipt = (r) => (receipt ? { ...r, receipt } : r);
      if (!floor) return withReceipt({ source: 'knowdrive', results });
      const near = vector.map((d) => this.mapResult(d)).filter((r) => r && r.text);
      // Similarities on this embedding sit in a narrow band (~0.70–0.88), so an answer card close to the floor
      // still counts: a card that clears floor + canonicalMargin (default −0.01) keeps the question in scope.
      const cards = [...cardHits.map((d) => this.mapResult(d)), ...near].filter((r, i, a) => r && r.text && r.filename.startsWith('canonical/')
        && r.score >= this.minSimilarity + this.canonicalMargin && a.findIndex((x) => x && x.filename === r.filename) === i);
      const top = near.reduce((m, r) => Math.max(m, r.score), 0);
      // Short questions ("Do you ship to Canada?") embed weakly. Below the floor, a nearby card is still admitted
      // when one of its topics names the question's intent AND its text contains another of the question's words.
      if (top < this.minSimilarity && !cards.length) {
        const rescued = this.rescueCards(query, [...cardHits.map((d) => this.mapResult(d)), ...near]);
        if (rescued.length) cards.push(...rescued);
      }
      if (top < this.minSimilarity && !cards.length) return withReceipt({ source: 'knowdrive', results: [], floor: { top, min: this.minSimilarity } });
      const merged = [...cards, ...results.filter((r) => !cards.some((c) => c.filename === r.filename))].slice(0, k);
      return withReceipt({ source: 'knowdrive', results: merged, floor: { top, min: this.minSimilarity, canonical: cards.map((c) => c.filename) } });
    } catch (e) {
      this.log(`[retriever] knowDrive search failed (${e.name === 'TimeoutError' ? 'timeout' : e.message})${this.local ? '; falling back to local' : ''}`);
      // A folder-scoped instance has no local mirror: no results beats answering from outside its folder.
      if (!this.local) return { source: 'error', results: [], error: String(e.message || e) };
      const r = await this.local.search(query, k);
      return { ...r, source: 'local-fallback', error: String(e.message || e) };
    }
  }

  rescueCards(query, hits) {
    const q = new Set(tokenize(query));
    if (!q.size) return [];
    const out = [];
    for (const r of hits) {
      if (!r || !r.text || !r.filename.startsWith('canonical/') || out.some((c) => c.filename === r.filename)) continue;
      if (r.score < this.minSimilarity + this.rescueMargin) continue;
      const topics = String(this.local?.lookup(r.filename)?.meta?.topics || '');
      const intent = new Set(tokenize(topics.replace(/[[\],-]/g, ' ')));
      const intentHit = [...q].filter((t) => intent.has(t));
      if (!intentHit.length) continue;
      const body = new Set(tokenize(r.text));
      if ([...q].some((t) => !intent.has(t) && t.length >= 4 && body.has(t))) out.push(r);
    }
    return out;
  }

  mapResult(d) {
    const attrs = { ...(d.metadata || {}), ...(d.attributes || {}) };
    const text = Array.isArray(d.content)
      ? d.content.filter((c) => c && typeof c.text === 'string').map((c) => c.text).join('\n')
      : typeof d.content === 'string' ? d.content : (d.text || '');
    // Tag-scoped buckets: knowDrive filters by tag, and every hit is checked again here (fail closed without tags).
    if (!this.prefixFilter) {
      const tags = Array.isArray(d.tags) ? d.tags.map((t) => String(t).toLowerCase()) : null;
      if (!tags || !this.allOf.every((t) => tags.includes(t)) || this.exclude.some((t) => tags.includes(t))) return null;
      if (this.anyOf.length && !this.anyOf.some((t) => tags.includes(t))) return null;
    }
    let full = String(d.filename || d.uri || attrs.path || attrs.filename || '').replace(/^\/+/, '');
    // Production search returns bare file names. The dir: tags in the filter already keep hits inside the
    // folder, so a bare name is resolved to its corpus path through the local mirror.
    if (this.prefix && this.dirFilter && !full.includes('/') && this.allOf.some((t) => t.startsWith('dir:'))) {
      const rel = this.local?.resolveBasename(full, text);
      if (rel) full = this.prefix + rel;
    }
    if (this.prefix && !full.startsWith(this.prefix) && this.prefixFilter) return null;
    const filename = this.prefix && full.startsWith(this.prefix) ? full.slice(this.prefix.length) : full;
    if (!filename) return null;
    const local = this.local?.lookup(filename);
    const cite = this.citeFromTags ? citeFromPipeline(Array.isArray(d.tags) ? d.tags : [], attrs, filename) : null;
    const title = cite?.title || pickStr(attrs.title) || local?.title || titleFromFilename(filename);
    const url = pickStr(attrs.url) || local?.url || null;
    // Where the hit sits: its page (only when knowDrive reports one, e.g. PDFs; never guessed) and its section heading.
    const page = hitPage(attrs), section = hitSection(attrs, title);
    return { file_id: d.file_id || d.id || `kd:${filename}`, filename, title, url, score: Number(d.score) || 0, text,
      ...(cite?.sourceLabel ? { sourceLabel: cite.sourceLabel } : {}), ...(page ? { page } : {}), ...(section ? { section } : {}), ...(d.resolved && d.content_hash ? { content_hash: d.content_hash } : {}) };
  }
}

/** Waits ms, or rejects at once when the signal aborts (the visitor left, or the deadline passed). */
function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => { signal?.removeEventListener?.('abort', on); resolve(); }, ms);
    const on = () => { clearTimeout(t); reject(signal.reason); };
    signal?.addEventListener?.('abort', on, { once: true });
  });
}

function pickStr(v) { return typeof v === 'string' && v.trim() ? v.trim() : null; }

// Short words a pipeline slug keeps that read as acronyms (title:scc-form-affidavit-of-service → "SCC form affidavit of service").
const SLUG_ACRONYMS = new Set(['scc', 'csc', 'ei', 'cra', 'arc', 'ircc', 'cpp', 'rpc', 'oas', 'gst', 'hst', 'tps', 'tvq', 'ltb', 'tal', 'fca', 'caf', 'irb', 'cisr', 'cbsa', 'asfc', 'rcmp', 'grc', 'faq', 'pdf', 'cfr', 'qc', 'bc', 'ns', 'nb', 'nl', 'pei', 'nwt', 'usa', 'uk', 'un', 'eu', 'ai', 'id', 'sin', 'nas']);
/** A slug as a title: words spaced, the first capitalised, acronyms upper-cased ("scc-form-…" → "SCC form …"). */
export function deslug(slug) {
  const words = String(slug || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return '';
  const out = words.map((w, i) => {
    const lw = w.toLowerCase();
    if (SLUG_ACRONYMS.has(lw) || (/^[a-z]{2,5}$/.test(lw) && !/[aeiouy]/.test(lw))) return lw.toUpperCase();
    return i === 0 ? lw.charAt(0).toUpperCase() + lw.slice(1) : lw;
  });
  return out.join(' ');
}

/**
 * A connected store's citation from the pipeline's own metadata: the title: tag (de-slugged), else the breadcrumb's
 * first segment (the document's own heading, e.g. "Residential Tenancy Act"), else the file name; and a source label
 * from source:<host> (plus via:<collector>). Returns { title, sourceLabel } (either may be null).
 */
export function citeFromPipeline(tags, attrs = {}, filename = '') {
  const tagVal = (k) => { for (const t of tags || []) { const m = new RegExp(`^${k}:(.+)$`, 'i').exec(String(t)); if (m) return m[1].trim(); } return null; };
  const slug = tagVal('title');
  let title = slug ? deslug(slug) : null;
  if (!title) {
    const crumb = String(attrs.breadcrumb ?? '').split(' > ')[0].replace(/[*_`#]+/g, '').replace(/\s+/g, ' ').trim();
    if (crumb.length >= 3 && crumb.length <= 160) title = crumb;
  }
  if (!title && filename) title = path.basename(String(filename), path.extname(String(filename))).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || null;
  const host = tagVal('source');
  const via = tagVal('via');
  const sourceLabel = host ? `${host.toLowerCase().replace(/^www\./, '')}${via ? ` (via ${via})` : ''}` : null;
  return { title, sourceLabel };
}

// Production home: "Joel's Store" on knowdrive.ai, windowed to the knowbot/ugm/ folder and bucket:ugm tag.
export const DEFAULT_STORE = 'vs_97c857474b1f4e8892b134c283cf9849';
export const DEFAULT_TAG = 'bucket:ugm';
export const DEFAULT_PREFIX = 'knowbot/ugm/';
// Calibrated on the benchmark (vector similarity of the top hit): off-topic 0.70–0.76, answerable 0.74–0.88.
export const DEFAULT_MIN_SIMILARITY = 0.745;

/** Build the retriever for the given env. */
export function createRetriever({ corpusDir, env = process.env, logger, watch = true, resolver = null } = {}) {
  const local = new LocalRetriever({ corpusDir, logger, watch });
  if (env.KNOWDRIVE_API_KEY || env.KNOWDRIVE_API_KEY_FILE) {
    // A key file is re-read on every search, so a rotated or short-lived credential needs no restart.
    const file = env.KNOWDRIVE_API_KEY_FILE;
    const apiKey = file ? () => { try { return readFileSync(file, 'utf8').trim(); } catch { return ''; } } : env.KNOWDRIVE_API_KEY;
    const kd = new KnowDriveRetriever({
      baseUrl: env.KNOWDRIVE_BASE_URL || 'https://knowdrive.ai', apiKey,
      store: env.KNOWDRIVE_STORE || DEFAULT_STORE, tag: env.KNOWDRIVE_TAG ?? DEFAULT_TAG, prefix: env.KNOWDRIVE_PREFIX ?? DEFAULT_PREFIX, local, logger,
      minSimilarity: Number(env.KNOWDRIVE_MIN_SIMILARITY ?? DEFAULT_MIN_SIMILARITY),
      exclude: env.KNOWDRIVE_EXCLUDE_TAGS || '', // e.g. kind:canonical to A/B the answer cards
      resolver, botId: env.KNOWBOT_BUILTIN_ID || 'ugm',
    });
    return { mode: 'knowdrive', retriever: kd, local };
  }
  return { mode: 'local', retriever: local, local };
}
