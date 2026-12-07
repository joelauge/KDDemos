// KnowBot Studio: Stats & Leads, a full view (not a dialog).
//
//   openLeads(opts?)   opens the view over the Studio at #stats (deep-linkable, reload-safe; Back, Esc and the back arrow
//                      return to the bot). It shows, for a time range (7 / 30 / 90 days, or All):
//                        - totals
//                        - Questions by day: a labelled chart (answered / not in your files), each day a button; picking
//                          a day shows that day's questions
//                        - Question history: every question, newest first, grouped by day, paged; filters (day, channel,
//                          outcome, search, Studio tests on/off); the answer and its sources for answered questions;
//                          "Add what's missing" on the ones the files could not answer
//                        - What people ask (most asked + gaps), Interactions by channel, AI agents, the Leads table
//                          (sortable; a lead's question opens it in the history), Checkout links sent
//                        - Clicks & sales: links opened from the bot's answers on the website (chat bubble, Homepage
//                          search, voice mode), the click rate, a per-day chart, top products and questions, and the
//                          orders the owner's order page reported after a click (or how to turn that on); two CSVs
//                        - Connect your CRM (studio/crm.js): send new leads to a CRM, an email list, Zapier or a webhook
//                        - Track links, Download leads CSV, Download questions CSV
//                      opts.section 'crm' | 'sales' scrolls to (and focuses) that section once the view is painted.
//   initStatsRoute()   wires #stats: opens the view when the page loads on it, and follows Back / Forward.
//
// Data: GET /api/studio/trials/:id/leads[.csv], /attribution, /clicks.csv, /sales.csv (server/leads.mjs), /history[.csv] (server/questions.mjs questionHistory)
// and /insights. Days and times are the viewer's own (the browser's UTC offset is sent as `tz`).
// The report itself is studio/statsview.js (shared with the Shopify app home); this file is the Studio's full view
// around it: the #stats route, Back, Esc, focus and the page title. Styles in leads.css, loaded on first open.
import * as api from './api.js';
import { getState } from './store.js';
import { crmSection } from './crm.js';
import { createStatsView, ensureCss, CHANNEL_LABEL, RANGES, OUTCOMES } from './statsview.js';

const ROUTE = '#stats';

// ---- the route: #stats[?range=&day=&dayEnd=&ch=&out=&q=&tests=0]
function parseRoute(hash = location.hash) {
  if (!/^#stats(?:$|\?)/.test(hash)) return null;
  const sp = new URLSearchParams(hash.slice(ROUTE.length + 1));
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('day') || '') ? sp.get('day') : '';
  return {
    range: RANGES.some(([v]) => v === sp.get('range')) ? sp.get('range') : '30',
    day, dayEnd: day && /^\d{4}-\d{2}-\d{2}$/.test(sp.get('dayEnd') || '') ? sp.get('dayEnd') : '',
    channel: CHANNEL_LABEL[sp.get('ch')] ? sp.get('ch') : '',
    outcome: OUTCOMES.some(([v]) => v && v === sp.get('out')) ? sp.get('out') : '',
    q: (sp.get('q') || '').slice(0, 120),
    tests: sp.get('tests') !== '0',
  };
}
function routeOf(f) {
  const sp = new URLSearchParams();
  if (f.range !== '30') sp.set('range', f.range);
  if (f.day) { sp.set('day', f.day); if (f.dayEnd) sp.set('dayEnd', f.dayEnd); }
  if (f.channel) sp.set('ch', f.channel);
  if (f.outcome) sp.set('out', f.outcome);
  if (f.q) sp.set('q', f.q);
  if (!f.tests) sp.set('tests', '0');
  const s = sp.toString();
  return `${ROUTE}${s ? `?${s}` : ''}`;
}

let view = null;     // the open view: { el, close(fromHistory), apply(filters) }
let hooks = {};      // { addMissing(question, invoker) } from app.js
let routed = false;

/** Wire #stats to the view (once): open on load when the page is on it, follow Back / Forward. */
export function initStatsRoute(opts = {}) {
  hooks = { ...hooks, ...opts };
  if (routed) return;
  routed = true;
  const sync = () => {
    const f = parseRoute();
    if (f && !view) openLeads({ filters: f, push: false });
    else if (f && view) view.apply(f);
    else if (!f && view) view.close(true);
  };
  window.addEventListener('popstate', sync);
  window.addEventListener('hashchange', sync);
  if (parseRoute()) sync();
}

/** Opens Stats & Leads as a full view (one at a time). Resolves when it is shown. */
export async function openLeads({ filters = null, push = true, invoker = null, section = null } = {}) {
  if (view) { if (filters && view.el.isConnected) view.apply({ ...parseRoute(ROUTE), ...filters }); if (section) view.show(section); else view.el.querySelector('#kb-stats-title')?.focus(); return; }
  if (!getState().trial?.id) return;
  const opener = invoker || (document.activeElement && document.activeElement !== document.body ? document.activeElement : null);
  const f = { ...(parseRoute() || parseRoute(ROUTE)), ...(filters || {}) };
  const prevTitle = document.title;
  const app = document.getElementById('st-app');

  // claim the route first (so two quick opens make one view), then build
  if (!parseRoute()) {
    if (push) history.pushState({ ...(history.state || {}), kbStats: true }, '', `${location.pathname}${location.search}${routeOf(f)}`);
    else history.replaceState(history.state, '', `${location.pathname}${location.search}${routeOf(f)}`);
  }
  const botName = (getState().spec?.name || '').trim();
  const core = createStatsView({ api, filters: f, section, botName,
    onBack: () => close(),
    onFilters: (nf) => { if (view) history.replaceState(history.state, '', `${location.pathname}${location.search}${routeOf(nf)}`); },
    addMissing: () => hooks.addMissing || null,
    // a bot made by the KnowBot app for Shopify sends its leads to Shopify's own Customers instead (Built for Shopify 3.1.5)
    crm: getState().trial?.shopifyApp ? null : (o) => crmSection(o),
    onSaleSetup: () => { close(); document.dispatchEvent(new CustomEvent('knowbot:open-sale-setup')); } });
  const el = core.el;
  const titleId = 'kb-stats-title';
  const onKey = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t && t.matches?.('input[type="search"]') && t.value) return; // Esc clears a search first
    if (t && t.matches?.('select')) return;
    e.preventDefault();
    close();
  };
  document.addEventListener('keydown', onKey);
  let ready = false; // a route change that lands while the styles load only updates the filters: the first load picks them up
  view = { el, close, show: core.show, apply: (nf) => { if (!ready) { Object.assign(core.filters, nf); return; } core.apply(nf); } }; // claimed before the first await
  await ensureCss();
  if (!view || view.el !== el) return; // closed while the styles loaded
  document.body.append(el);
  if (app) { app.inert = true; app.setAttribute('aria-hidden', 'true'); }
  document.documentElement.classList.add('kb-stats-open');
  document.title = `Stats & Leads${botName ? ` · ${botName}` : ''}`;
  el.querySelector(`#${titleId}`).focus({ preventScroll: true });
  setTimeout(() => { ready = true; core.start(); }, 0);

  /** Leave the view. fromHistory: Back / Forward already changed the URL. */
  function close(fromHistory = false) {
    if (!view) return;
    view = null;
    core.destroy();
    document.removeEventListener('keydown', onKey);
    el.remove();
    if (app) { app.inert = false; app.removeAttribute('aria-hidden'); }
    document.documentElement.classList.remove('kb-stats-open');
    document.title = prevTitle;
    if (!fromHistory && parseRoute()) {
      if (history.state?.kbStats) history.back(); // we pushed #stats: Back is the same as closing
      else history.replaceState(history.state, '', `${location.pathname}${location.search}`); // opened by a deep link
    }
    const t = opener && opener.isConnected && opener.offsetParent !== null ? opener : (document.getElementById('st-leads')?.offsetParent ? document.getElementById('st-leads') : document.getElementById('st-more'));
    t?.focus?.();
  }
}
