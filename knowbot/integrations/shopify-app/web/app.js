// KnowBot's embedded app home (served at /api/shopify/app by server/shopify.mjs). Plain JS, no build step.
// Docs: https://shopify.dev/docs/api/app-home/v1.1/app-bridge-web-components (App Bridge, shopify.idToken())
//       https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing/redirect-plan-selection-page (plan page, _top)
// It never stores anything in the browser (App Store requirement 1.1.1): every call carries a fresh ID token.
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

async function idToken() {
  // App Bridge gives a fresh ID token; on the very first load Shopify also puts one in the URL
  if (window.shopify && typeof window.shopify.idToken === 'function') { try { return await window.shopify.idToken(); } catch { /* fall back */ } }
  return params.get('id_token') || '';
}
async function call(path, retry = true) {
  const res = await fetch(`./${path}`, { method: 'POST', headers: { authorization: `Bearer ${await idToken()}`, 'content-type': 'application/json' }, body: '{}' });
  if (res.status === 401 && retry && res.headers.get('x-shopify-retry-invalid-session-request')) return call(path, false);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(j?.error?.message || `HTTP ${res.status}`); e.code = j?.error?.code; e.data = j?.error; throw e; }
  return j;
}
function say(text, error = false) { const m = $('kb-msg'); m.textContent = text; m.classList.toggle('is-error', error); m.hidden = !text; }
const top = (url) => { try { window.open(url, '_top'); } catch { location.href = url; } };

function item(label, done, doneText, todoText, action = null) {
  const li = document.createElement('li');
  li.className = 'kb-item';
  const text = document.createElement('span');
  const b = document.createElement('b'); b.textContent = label;
  const small = document.createElement('small'); small.textContent = done ? doneText : todoText;
  text.append(b, small);
  if (!done && action) { const a = document.createElement('a'); a.href = action.href; a.target = action.target || '_top'; a.textContent = action.text; small.append(' ', a); }
  const chip = document.createElement('span');
  chip.className = `kb-chip${done ? ' is-done' : ''}`;
  chip.textContent = done ? 'Done' : 'Needs setup';
  li.append(text, chip);
  return li;
}
function planText(p) {
  if (!p?.active) return 'No plan';
  const name = p.name ? `${p.name}, ` : '';
  if (p.status === 'trialing' && p.trialEndsAt) return `${name}free trial until ${new Date(p.trialEndsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`;
  return `${name}active`;
}
function render(s) {
  document.querySelector('main').setAttribute('aria-busy', 'false');
  say('');
  $('kb-plan-go').href = s.planUrl;
  $('kb-plan').hidden = !!s.plan?.active;
  $('kb-build').hidden = !s.plan?.active || !!s.bot;
  $('kb-status').hidden = !s.bot;
  const list = $('kb-list');
  list.replaceChildren();
  if (s.bot) {
    list.append(
      item('Plan', !!s.plan?.active, planText(s.plan), 'Choose a plan to keep your bot answering.', { href: s.planUrl, text: 'Manage plan' }),
      item('Bot', true, `${s.bot.name} is linked to ${s.storefront}. ${s.bot.products ? `${s.bot.products} products imported.` : 'Importing your products.'}${s.bot.launched ? '' : ' Finish going live in the Studio.'}`, ''),
      item('Chat on your store', !!s.embed?.on, `Seen on ${s.embed?.seenOn || s.storefront}.`, 'Turn on the KnowBot embed in your theme, then press Save.', { href: s.embed?.editorUrl, text: 'Open the theme editor' }),
      item('Sale tracking', !!s.pixel?.connected, 'Connected. Orders after a chat are counted automatically.', 'Not connected yet. Open this page again in a minute.'),
    );
  }
}
async function load() {
  if (document.body.dataset.configured !== '1') { say('KnowBot is not set up on this server yet.', true); return; }
  try {
    const s = await call('session');
    // no plan yet: straight to Shopify's plan page (unless the merchant is just back from it)
    if (!s.plan?.active && !params.has('plan_handle') && !params.has('kb_stay')) { say('Opening the plan page…'); top(s.planUrl); }
    render(s);
  } catch (e) {
    say(e.code === 'invalid_session' ? 'Your session ended. Reload the page.' : "Couldn't load your store. Reload the page to try again.", true);
  }
}
$('kb-build-go').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true; btn.textContent = 'Building…';
  say('Building your bot. This page updates when it is ready.');
  try {
    const s = await call('build');
    render(s);
    if (s.studioUrl) { const a = $('kb-studio-link'); a.href = s.studioUrl; a.hidden = false; }
    say('Your bot is ready. Open the Studio to try it and go live.');
  } catch (e) {
    btn.disabled = false; btn.textContent = 'Build your bot';
    if (e.code === 'plan_required' && e.data?.planUrl) { top(e.data.planUrl); return; }
    say(e.code === 'rate_limited' ? e.message : "Couldn't build your bot. Try again in a minute.", true);
  }
});
$('kb-studio').addEventListener('click', async () => {
  try {
    const { studioUrl } = await call('studio');
    const a = $('kb-studio-link'); a.href = studioUrl; a.hidden = false;
    if (!window.open(studioUrl, '_blank', 'noopener')) a.focus();
  } catch { say("Couldn't open the Studio. Try again in a minute.", true); }
});
load();
