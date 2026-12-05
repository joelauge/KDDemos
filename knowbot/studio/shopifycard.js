// KnowBot Studio: the "Shopify" card in Set up (studio/golive.js puts it in the Channels panel). Prefix gl-shop-.
//
// Shown for a bot whose website import found a Shopify store, a bot linked to a store by the KnowBot Shopify app, or a
// bot whose owner said their site is on Shopify (PUT …/shopify {shop}). Everyone else sees one line: "Store on
// Shopify? Show Shopify setup".
//
// A short checklist with a live status per step (Done / Needs setup), the way the rest of Set up reads:
//   1. Add KnowBot to your store: the KnowBot app (when its listing is live: config shopify.installUrl), or by hand
//      (the website line, pasted into the theme) only while there is no app to install. Once the app is listed, the
//      app is the only path offered (App Store requirement 5.1.1: no theme code changes) and the store's address is
//      never asked for (2.3.1: installation starts from the App Store listing, which knows the store).
//   2. Turn on the KnowBot embed (app path): the theme editor's App embeds, with the embed switched on for preview
//      https://shopify.dev/docs/apps/build/online-store/theme-app-extensions/configuration (app embed deep link)
//   3. Sale tracking: automatic with the app (its web pixel); by hand, the one-paste custom pixel (salesnippets.js)
//   4. Products: how many the import found, and Refresh products (the Studio's refresh of imported pages)
//   5. Check: "Seen on <store>" once the bot has answered there (GET …/shopify → seen)
// Owner-facing only. Plain words, no em dashes.

const BAG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h14l-1 12H6L5 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>';

/** The theme editor's App embeds panel; with the app's id, the KnowBot embed is switched on there for preview. */
export function themeEditorLink(domain, { clientId = null, embedHandle = 'knowbot-embed' } = {}) {
  const d = String(domain || '').toLowerCase().replace(/^https?:\/\//, '').split(/[/?#:]/)[0];
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(d)) return null;
  const u = `https://${d}/admin/themes/current/editor?context=apps`;
  return clientId ? `${u}&template=index&activateAppId=${encodeURIComponent(clientId)}/${encodeURIComponent(embedHandle)}` : u;
}
/** The store's theme list (Online Store > Themes), where "Edit code" opens theme.liquid. */
export function themesLink(domain) {
  const d = String(domain || '').toLowerCase().replace(/^https?:\/\//, '').split(/[/?#:]/)[0];
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(d) ? `https://${d}/admin/themes` : null;
}

/**
 * The card. → { el, refresh(), destroy() }
 * @param {object} o
 * @param {Function} o.h            DOM helper (golive.js)
 * @param {object} o.api            studio/api.js
 * @param {Function} o.icon         icon(name, size) → svg
 * @param {Function} o.announce
 * @param {Function} o.copyButton   checkout.js copyButton(getText, label, opts)
 * @param {Function} o.websiteLine  () → Promise<{copy, display}>
 * @param {Function} o.pixelCode    () → the one-paste Shopify custom pixel
 * @param {Function} [o.onBilling]  () → opens Manage billing
 */
export function shopifyCard({ h, api, icon, announce, copyButton, websiteLine, pixelCode, onBilling = null }) {
  const el = h('section', { class: 'card gl-si gl-shop', id: 'gl-shop', 'aria-labelledby': 'gl-shop-t', 'aria-busy': 'true' });
  let data = null, sale = null, path = null, busy = false, gone = false, line = null;
  const done = (x) => h('span', { class: `chip ${x ? 'green' : 'gray'} is-label gl-shop-chip` }, x ? 'Done' : 'Needs setup');
  const ext = (href, text, cls = 'st-link-btn') => h('a', { class: cls, href, target: '_blank', rel: 'noopener' }, text, h('span', { class: 'gl-sr' }, ' (opens in a new tab)'));
  const more = (id, title, ...kids) => h('details', { class: 'gl-ag-more gl-shop-more', id }, h('summary', null, title), h('div', { class: 'gl-ag-more-b' }, ...kids));
  const step = (key, title, ok, text, ...actions) => h('li', { class: `gl-shop-step${ok ? ' is-done' : ''}`, dataset: { step: key, done: ok ? '1' : '0' } },
    h('div', { class: 'gl-shop-step-t' }, h('b', null, title), done(ok)),
    h('p', { class: 'gl-shop-step-p' }, text),
    actions.filter(Boolean).length ? h('div', { class: 'gl-shop-acts' }, ...actions.filter(Boolean)) : null);

  async function load() {
    try {
      const [d, a] = await Promise.all([api.shopifyStatus(), typeof api.attribution === 'function' ? api.attribution(30).catch(() => null) : null]);
      data = d; sale = a;
    } catch { data = null; }
    if (!gone) paint();
  }

  function askLine() {
    // the app is listed: no address to type, the App Store listing knows the store (App Store requirement 2.3.1)
    if (data?.app?.app && data.app.installUrl) {
      const show = h('button', { type: 'button', class: 'st-link-btn', id: 'gl-shop-ask' }, 'Show Shopify setup');
      show.addEventListener('click', async () => {
        show.disabled = true;
        try { data = await api.shopifyMark(); paint(); announce('Shopify setup is shown.', 'polite'); el.querySelector('#gl-shop-t')?.focus(); }
        catch { show.disabled = false; announce("Couldn't show the Shopify setup. Try again.", 'assertive'); }
      });
      return h('div', { class: 'gl-shop-ask' }, h('p', { class: 'gl-shop-ask-p' }, 'Store on Shopify? ', show));
    }
    const form = h('form', { class: 'gl-shop-ask-form', hidden: true },
      h('label', { class: 'gl-shop-ask-l', for: 'gl-shop-domain' }, 'Your store address'),
      h('input', { class: 'input gl-shop-domain', id: 'gl-shop-domain', name: 'shop', placeholder: 'yourstore.myshopify.com', autocomplete: 'url', inputmode: 'url', 'aria-describedby': 'gl-shop-ask-err' }),
      h('button', { type: 'submit', class: 'btn btn-primary is-small' }, 'Show Shopify setup'),
      h('p', { class: 'gl-shop-err', id: 'gl-shop-ask-err', role: 'alert' }));
    const open = h('button', { type: 'button', class: 'st-link-btn', id: 'gl-shop-ask', 'aria-expanded': 'false' }, 'Show Shopify setup');
    open.addEventListener('click', () => { form.hidden = false; open.setAttribute('aria-expanded', 'true'); open.hidden = true; form.querySelector('input').focus(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = form.querySelector('.gl-shop-err');
      err.textContent = '';
      try { data = await api.shopifyMark(form.querySelector('input').value); paint(); announce('Shopify setup is shown.', 'polite'); el.querySelector('#gl-shop-t')?.focus(); }
      catch (x) { err.textContent = x?.message || "That doesn't look like a store address."; form.querySelector('input').setAttribute('aria-invalid', 'true'); }
    });
    return h('div', { class: 'gl-shop-ask' }, h('p', { class: 'gl-shop-ask-p' }, 'Store on Shopify? ', open), form);
  }

  function paint() {
    el.removeAttribute('aria-busy');
    el.replaceChildren();
    el.classList.toggle('is-ask', !data?.shopify);
    if (!data) { el.append(h('p', { class: 'gl-sale-note' }, "Couldn't load the Shopify setup. Reload to try again.")); return; }
    if (!data.shopify) { el.append(askLine()); return; }
    const app = data.app || {};
    const canApp = !!(app.app && app.installUrl) || !!app.linked;
    // once the app can be installed (or is), it is the only path: no theme code to paste (App Store requirement 5.1.1)
    // a bot the app made never gets the by-hand path, even once the app is gone (install it again instead)
    path = app.linked || canApp || app.madeByApp ? 'app' : 'hand';
    const shop = data.shop || data.storefront;
    const storeName = data.storefront || shop || 'your store';
    const seenOk = !!data.seen?.match;
    const viaPixel = sale?.saleTracking?.via === 'pixel' || (sale?.saleTracking?.status === 'detected' && sale?.saleTracking?.via === 'pixel');
    const count = Number(data.products?.count) || 0;
    const steps = [];
    if (path === 'app') {
      steps.push(step('add', 'Add KnowBot to your store', !!app.linked, app.linked ? 'The KnowBot app is installed and linked to this bot.' : 'Install the KnowBot app. It links your store to this bot.',
        !app.linked && app.installUrl ? ext(app.installUrl, 'Install the KnowBot app', 'btn btn-primary is-small gl-shop-install') : null));
      const editor = themeEditorLink(shop, { clientId: app.clientId, embedHandle: app.embedHandle });
      steps.push(step('embed', 'Turn on the KnowBot embed', seenOk, seenOk ? 'The embed is on.' : 'In the theme editor, switch on KnowBot under App embeds, then press Save.',
        !seenOk && editor ? ext(editor, 'Open the theme editor') : null));
      steps.push(step('sales', 'Sale tracking', !!app.pixel || viaPixel, app.pixel || viaPixel ? 'Automatic with the app.' : 'Turns on by itself once the app is linked.'));
    } else {
      const copyLine = copyButton(() => line?.copy || '', 'Copy the line', { small: true, what: 'Website line copied', aria: 'Copy your KnowBot website line' });
      const themes = themesLink(shop);
      steps.push(step('add', 'Add KnowBot to your store', seenOk, seenOk ? 'Your website line is on your store.' : 'Paste your website line into your theme, just before </body> in theme.liquid.',
        copyLine, themes ? ext(themes, 'Open your themes') : null,
        more('gl-shop-line', 'Show the line and the steps',
          h('ol', { class: 'gl-sale-steps' }, h('li', null, 'Open Online Store, then Themes.'), h('li', null, 'On your current theme, press the menu, then Edit code.'), h('li', null, 'Open layout/theme.liquid, paste the line just before </body>, and press Save.')),
          h('pre', { class: 'gl-shop-pre', tabindex: '0', 'aria-label': 'Your website line' }, h('code', null, line?.display || 'Loading…')))));
      const copyPixel = copyButton(() => pixelCode(), 'Copy the pixel', { small: true, what: 'Pixel code copied', aria: 'Copy the Shopify custom pixel' });
      steps.push(step('sales', 'Sale tracking', viaPixel, viaPixel ? 'Your pixel reports orders.' : 'Paste one custom pixel in Shopify so orders after a chat are counted.',
        copyPixel, more('gl-shop-pixel', 'Show the steps',
          h('ol', { class: 'gl-sale-steps' }, h('li', null, 'In your Shopify admin, open Settings, then Customer events.'), h('li', null, 'Press Add custom pixel and name it KnowBot.'), h('li', null, 'Paste the code, press Save, then Connect.')),
          h('pre', { class: 'gl-shop-pre', tabindex: '0', 'aria-label': 'The Shopify custom pixel' }, h('code', null, pixelCode())))));
    }
    const refresh = h('button', { type: 'button', class: 'btn btn-ghost is-small gl-shop-refresh', disabled: busy || data.refreshing ? true : null, 'aria-busy': busy || data.refreshing ? 'true' : null },
      h('span', { html: icon('refresh', 14), 'aria-hidden': 'true' }), busy || data.refreshing ? 'Refreshing…' : 'Refresh products');
    refresh.addEventListener('click', () => refreshProducts(refresh));
    steps.push(step('products', 'Products', count > 0, count > 0 ? `${count.toLocaleString()} products imported.` : 'No products imported yet.', refresh));
    steps.push(step('check', 'Check', seenOk, seenOk ? `Seen on ${data.seen.host}.` : 'Not seen yet. Open your store once the steps above are done.'));
    const allDone = steps.every((s) => s.dataset.done === '1');

    const bill = data.billing?.via === 'shopify' ? h('p', { class: 'gl-shop-bill' }, 'Billed through Shopify', data.billing.planName ? `: ${data.billing.planName}` : '', '. ',
      onBilling ? h('button', { type: 'button', class: 'st-link-btn', onclick: () => onBilling() }, 'Manage billing') : null) : null;
    el.append(
      h('div', { class: 'gl-si-head' },
        h('span', { class: 'gl-chcard-ico', 'aria-hidden': 'true', html: BAG }),
        h('div', { class: 'gl-si-text' }, h('h3', { class: 'gl-si-t', id: 'gl-shop-t', tabindex: '-1' }, 'Shopify'),
          h('p', { class: 'gl-si-help' }, `Get KnowBot on ${storeName}.`, !canApp && !app.linked ? ' The KnowBot app for Shopify is coming soon.' : '')),
        h('span', { class: `chip ${allDone ? 'green' : 'gray'} is-label gl-si-state gl-shop-state` }, allDone ? 'Ready' : 'Needs setup')),
      h('div', { class: 'gl-shop-body' }, bill, h('ol', { class: 'gl-shop-steps', 'aria-label': 'Shopify setup steps' }, ...steps),
        data.marked && !data.detected && !app.linked ? h('p', { class: 'gl-sale-note' }, h('button', { type: 'button', class: 'st-link-btn', id: 'gl-shop-unmark', onclick: unmark }, 'Not on Shopify? Hide this')) : null));
    el.dataset.path = path;
    el.dataset.status = allDone ? 'ready' : 'setup';
    if (path === 'hand' && !line) websiteLine().then((l) => { line = l; if (!gone && path === 'hand') { const c = el.querySelector('#gl-shop-line code'); if (c) c.textContent = l.display; } }).catch(() => {});
  }
  async function refreshProducts(btn) {
    if (busy) return;
    busy = true; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); btn.lastChild.textContent = 'Refreshing…';
    try {
      const host = (data?.hosts || [])[0] || null;
      await api.refreshAll({ host });
      announce('Refreshing your products. This can take a few minutes.', 'polite');
    } catch (e) {
      announce(e?.status === 409 ? 'A refresh is already running.' : e?.status === 429 ? (e.message || 'Too many refreshes. Try again later.') : "Couldn't refresh your products. Try again in a minute.", 'assertive');
    } finally { busy = false; load(); }
  }
  async function unmark() {
    try { data = await api.shopifyUnmark(); paint(); announce('Shopify setup is hidden.', 'polite'); } catch { announce("Couldn't change that. Try again.", 'assertive'); }
  }
  load();
  return { el, refresh: load, destroy: () => { gone = true; } };
}
