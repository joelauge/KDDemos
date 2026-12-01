#!/usr/bin/env node
// The knowledge map and Sources panel in every "See it as" mode, and its Files switch, end to end in a real browser
// (Playwright) against studio/test/dev-server.mjs (fake knowDrive; never a real service):
//
//   1. desktop, details on (the map shows): the map and Sources show in Chat, Voice, Homepage search, Texts, WhatsApp,
//      Calls and Email, at the same place and size; switching modes keeps the same DOM nodes (nothing re-created, the
//      map's canvas never re-fitted) and the Sources resizer's height; each mode's preview still renders
//   2. Proof keeps the panel; Set up (a full-pane view) still replaces it and hides the Files switch, as before
//   3. hide / show by the Files button (aria-expanded), the command palette, the ⋯ menu and Alt+Shift+F; hidden, the
//      preview gets the whole pane; the choice survives a reload (set before paint); the resizer height comes back
//   4. Manage files while hidden: from the button beside Files (focus returns to it), the palette and the Builder's
//      "Manage files" chip
//   5. details off (the default simple view): Sources in every mode, the map follows the same rule as in Chat
//   6. phone width (390 px): the panel in every mode, the switch reachable with 44 px targets, no overlap with the
//      mode dropdown, no sideways scroll; reduced motion; light and dark; axe clean; no page errors
//
//   npm run panel:smoke            # SHOTS=<dir> keeps the screenshots somewhere else (default: a temp dir)
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import { startDevServer } from './dev-server.mjs';
import { outDir, injectAxe, settled } from './smoke-util.mjs';

delete process.env.KNOWDRIVE_API_KEY;
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = outDir('panel', process.env.SHOTS);

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`  [${ok ? 'ok  ' : 'FAIL'}] ${name}${detail ? ` · ${String(detail).slice(0, 300)}` : ''}`); if (!ok) failures++; return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dev = await startDevServer({ speed: 8 });
const api = (p, init = {}) => fetch(dev.url + p, init);
const DOCS = {
  'hours.md': '# Opening hours\n\nThe Lumen shop opens at 9 am on weekdays and closes at 5 pm.\n',
  'rentals.txt': 'Bike rentals cost $35 per day, helmet included.',
  'warranty.md': '# Warranty\n\nFrames carry a lifetime warranty for the original owner. Batteries are covered for 2 years.\n',
};

async function newTrial() {
  const t = await (await api('/api/studio/trials', { method: 'POST' })).json();
  const H = { authorization: `Bearer ${t.token}` };
  for (const [n, text] of Object.entries(DOCS)) await api(`/api/studio/trials/${t.trialId}/files`, { method: 'POST', headers: { ...H, 'x-filename': n, 'content-type': 'application/octet-stream' }, body: Buffer.from(text) });
  for (let i = 0; i < 600; i++) {
    const j = await (await api(`/api/studio/trials/${t.trialId}/files`, { headers: H })).json();
    if (j.files.length >= Object.keys(DOCS).length && j.files.every((f) => f.stage === 'ready' || f.stage === 'failed')) return t;
    await sleep(100);
  }
  throw new Error('files never became ready');
}
async function studioPage(browser, t, { theme = 'light', viewport = { width: 1440, height: 900 }, details = 'on', sources = null, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme, reducedMotion });
  await context.addInitScript(({ trial, theme: th, det, src }) => {
    try {
      localStorage.setItem('kb-landing', 'skip');
      localStorage.setItem('knowbot-theme', th);
      localStorage.setItem('kb-studio-details', det);
      localStorage.setItem('kb-ftue', JSON.stringify({ status: 'dismissed' }));
      // only the first load: a reload must keep what the page saved
      if (!sessionStorage.getItem('panel-smoke-init')) {
        sessionStorage.setItem('panel-smoke-init', '1');
        localStorage.setItem('kb-studio:v1', JSON.stringify({ trial: { id: trial.trialId, token: trial.token, expiresAt: trial.expiresAt }, ui: { view: 'bot' }, milestones: { firstFile: 1, firstReady: 1, firstCited: 1 } }));
        if (src) localStorage.setItem('kb-studio-sources', src); else localStorage.removeItem('kb-studio-sources');
      }
    } catch { /* ignore */ }
  }, { trial: t, theme, det: details, src: sources });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(dev.studioUrl, { waitUntil: 'domcontentloaded' });
  await ready(page);
  return { context, page, errors };
}
async function ready(page) {
  await page.waitForFunction(() => !!window.__studio?.mods?.ingest && !!document.querySelector('#in-intake-slot .in-panel') && !!document.querySelector('#st-files-tgl') && !!document.querySelector('#sb-shape-bar .sh-bar'), null, { timeout: 30000 });
  await settled(page, 2000);
}
async function axe(page, sel) {
  await settled(page, 2500);
  return injectAxe(page).then(() => page.evaluate(async (s) => (await window.axe.run(document.querySelector(s), { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v) => `${v.id}: ${v.nodes.length} (${v.nodes.slice(0, 6).map((n) => n.target.join(' ')).join(', ')})`), sel))
    .catch((e) => [`axe did not run: ${e.message}`]);
}

const MODES = [
  // [shape, tool, label, a selector that proves its preview rendered]
  ['webchat', 'website', 'Chat', '#sb-composer-slot textarea, #sb-input'],
  ['voice', 'website', 'Voice', '.sh-voice .sh-voice-mount > *'],
  ['site', 'website', 'Homepage search', '.sh-site iframe.sh-site-frame'],
  ['sms', 'number', 'Texts', '.sh-sms .sh-screen .sh-msg-in'],
  ['whatsapp', 'number', 'WhatsApp', '.sh-whatsapp .sh-screen .sh-msg-in'],
  ['phone', 'number', 'Calls', '.sh-phone button'],
  ['email', 'email', 'Email', '.sh-email .sh-em-compose textarea'],
];
async function setMode(page, shape, tool, phone) {
  if (phone) await page.selectOption('#sb-shape-bar .sh-compact', shape);
  else {
    await page.click(`.sh-tool[data-tool="${tool}"]`);
    const v = page.locator(`.sh-view[data-shape="${shape}"]`);
    if (await v.isVisible()) await v.click();
  }
  await page.waitForFunction((s) => (s === 'webchat' ? !document.getElementById('st-bot').dataset.shape : document.getElementById('st-bot').dataset.shape === s), shape, { timeout: 5000 });
}
/** Geometry and identity of the panel: the slots, their first children and the map canvas are the nodes recorded first. */
const panelState = (page) => page.evaluate(() => {
  const map = document.getElementById('in-map-slot'), intake = document.getElementById('in-intake-slot');
  const r = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), h: Math.round(b.height), w: Math.round(b.width) }; };
  const vis = (el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
  const canvas = map.querySelector('canvas');
  const P = window.__panelNodes ||= { map, intake, band: map.firstElementChild, panel: intake.querySelector('.in-panel'), canvas, rows: intake.querySelector('.in-rows') };
  return {
    map: r(map), intake: r(intake), mapShown: vis(map), intakeShown: vis(intake),
    same: P.map === map && P.intake === intake && P.band === map.firstElementChild && P.panel === intake.querySelector('.in-panel') && P.canvas === canvas && P.rows === intake.querySelector('.in-rows') && P.panel.isConnected && P.canvas?.isConnected !== false,
    canvas: canvas ? `${canvas.width}x${canvas.height}` : null,
    userH: intake.style.getPropertyValue('--in-user-h') || null,
    sources: document.documentElement.getAttribute('data-sources'),
    expanded: document.getElementById('st-files-tgl')?.getAttribute('aria-expanded'),
  };
});
const frameBox = (page) => page.evaluate(() => { const f = document.getElementById('sb-shape-frame'); const b = f.getBoundingClientRect(); return { top: Math.round(b.top), h: Math.round(b.height), hidden: f.hidden }; });
async function paletteRun(page, text) {
  await page.keyboard.press('Control+k');
  await page.locator('.st-palette-input').waitFor({ timeout: 5000 });
  await page.locator('.st-palette-input').fill(text);
  await sleep(150);
  const first = await page.locator('.st-palette-item[aria-selected="true"]').first().textContent();
  await page.keyboard.press('Enter');
  await page.locator('.st-palette').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  await sleep(250);   // the palette runs its command on the next task, after it closes
  return first;
}
async function menuRun(page, re) {
  await page.click('#st-more');
  const item = page.locator('[role="menuitem"]', { hasText: re }).first();
  await item.waitFor({ timeout: 5000 });
  await item.click();
}

let browser;
try {
  browser = await chromium.launch({ headless: !process.env.HEADED });
  await fsp.mkdir(SHOTS, { recursive: true });
  const t = await newTrial();

  console.log('1. desktop (details on): the map and Sources in every mode, the same nodes, the same size');
  const A = await studioPage(browser, t);
  const page = A.page;
  // open the Sources list (it folds to one line when every file is ready) and give it a height of its own
  if (await page.locator('#in-intake-slot .in-chip').isVisible()) await page.locator('#in-intake-slot .in-chip').click();
  await page.locator('#in-intake-slot .in-sizer').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('#in-intake-slot .in-sizer').focus();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await settled(page, 1500);
  const base = await panelState(page);
  check('chat: the map and Sources show', base.mapShown && base.intakeShown, JSON.stringify(base));
  check('the Files switch says the panel is shown', base.expanded === 'true' && base.sources === 'on', JSON.stringify(base));
  check('the Sources list has the height the resizer gave it', !!base.userH, base.userH);
  await page.screenshot({ path: path.join(SHOTS, 'chat-panel-light.png') });
  // any element added to or removed from the two slots (or the band / panel inside them) counts as a re-create
  await page.evaluate(() => {
    window.__panelMut = 0;
    const mo = new MutationObserver((l) => { for (const m of l) window.__panelMut += m.addedNodes.length + m.removedNodes.length; });
    for (const el of [document.getElementById('in-map-slot'), document.getElementById('in-intake-slot'), document.querySelector('#in-intake-slot .in-panel')]) mo.observe(el, { childList: true });
  });
  for (const [shape, tool, label, proof] of [...MODES.slice(1), MODES[0]]) {
    await setMode(page, shape, tool, false);
    const rendered = await page.locator(proof).first().waitFor({ state: 'attached', timeout: 15000 }).then(() => true).catch(() => false);
    await sleep(250);
    const s = await panelState(page);
    check(`${label}: the map and Sources show`, s.mapShown && s.intakeShown, JSON.stringify(s));
    check(`${label}: the same nodes at the same place and size`, s.same && Math.abs(s.map.top - base.map.top) <= 1 && Math.abs(s.map.h - base.map.h) <= 1 && Math.abs(s.intake.top - base.intake.top) <= 1 && Math.abs(s.intake.h - base.intake.h) <= 1 && s.userH === base.userH,
      `${JSON.stringify(s)} vs ${JSON.stringify(base)}`);
    check(`${label}: the map's canvas kept its size (no re-fit)`, s.canvas === base.canvas, `${s.canvas} vs ${base.canvas}`);
    if (shape !== 'webchat') {
      const f = await frameBox(page);
      check(`${label}: its preview renders below the panel, with room`, rendered && !f.hidden && f.top >= s.intake.top + s.intake.h - 1 && f.h >= 150, JSON.stringify(f));
    } else check('Chat: the composer is back', rendered && await page.locator('#sb-composer-slot').isVisible());
    if (shape === 'voice') { await page.screenshot({ path: path.join(SHOTS, 'voice-panel-light.png') }); }
    if (shape === 'site') { await page.locator('.sh-site iframe').waitFor({ timeout: 10000 }).catch(() => {}); await sleep(800); await page.screenshot({ path: path.join(SHOTS, 'homepage-search-panel-light.png') }); }
  }
  check('switching modes added or removed nothing in the panel', (await page.evaluate(() => window.__panelMut)) === 0, String(await page.evaluate(() => window.__panelMut)));
  let v = await axe(page, '#st-bot');
  check('axe: the bot pane, chat with the panel (light)', !v.length, v.join(', '));
  await setMode(page, 'voice', 'website', false);
  v = await axe(page, '#st-bot');
  check('axe: the bot pane, voice with the panel (light)', !v.length, v.join(', '));

  console.log('2. Proof and Set up');
  await setMode(page, 'webchat', 'website', false);
  await page.click('.st-seg-btn[data-view="proof"]');
  let s = await panelState(page);
  check('Proof keeps the map and Sources', s.mapShown && s.intakeShown && s.same);
  await page.click('.st-seg-btn[data-view="bot"]');
  await page.click('.st-seg-btn.st-seg-setup');
  await page.locator('#sb-setup-slot:not([hidden])').waitFor({ timeout: 10000 });
  s = await panelState(page);
  check('Set up is a full-pane view: the panel and the Files switch wait behind it', !s.mapShown && !s.intakeShown && !(await page.locator('#st-files-tgl').isVisible()));
  await page.click('.st-seg-btn.st-seg-setup');
  await page.locator('#sb-setup-slot').waitFor({ state: 'hidden', timeout: 5000 });
  s = await panelState(page);
  check('closing Set up brings the panel back, unchanged', s.mapShown && s.intakeShown && s.same && s.userH === base.userH, JSON.stringify(s));

  console.log('3. hide and show: button, palette, menu, keys, reload');
  await setMode(page, 'voice', 'website', false);
  const fShown = await frameBox(page);
  await page.click('#st-files-tgl');
  s = await panelState(page);
  const fHidden = await frameBox(page);
  check('the Files button hides both (aria-expanded false, remembered)', !s.mapShown && !s.intakeShown && s.expanded === 'false' && s.sources === 'off' && await page.evaluate(() => localStorage.getItem('kb-studio-sources')) === 'off', JSON.stringify(s));
  const paneBottom = await page.evaluate(() => Math.round(document.getElementById('st-bot').getBoundingClientRect().bottom));
  check('hidden, the preview gets the whole pane', fHidden.top < fShown.top && fHidden.h >= fShown.h + base.map.h + base.intake.h - 4 && Math.abs(fHidden.top + fHidden.h - paneBottom) <= 2,
    `${JSON.stringify(fShown)} → ${JSON.stringify(fHidden)}, pane bottom ${paneBottom}`);
  check('focus stays on the Files button', await page.evaluate(() => document.activeElement?.id === 'st-files-tgl'));
  await page.screenshot({ path: path.join(SHOTS, 'voice-panel-hidden-light.png') });
  await setMode(page, 'webchat', 'website', false);
  check('hidden in Chat too: the thread starts under the header', !(await panelState(page)).intakeShown);
  await page.screenshot({ path: path.join(SHOTS, 'chat-panel-hidden-light.png') });
  v = await axe(page, '#st-bot');
  check('axe: the bot pane, panel hidden (light)', !v.length, v.join(', '));
  await page.click('#st-files-tgl');
  s = await panelState(page);
  check('the Files button shows them again: the same nodes, the same size, the resizer height kept', s.mapShown && s.intakeShown && s.same && s.expanded === 'true' && s.userH === base.userH && Math.abs(s.intake.h - base.intake.h) <= 1, JSON.stringify(s));
  await page.waitForFunction((c) => { const k = document.querySelector('#in-map-slot canvas'); return k && `${k.width}x${k.height}` === c; }, base.canvas, { timeout: 3000 }).catch(() => {});
  check('…and the map re-fits its canvas to the same size', (await panelState(page)).canvas === base.canvas, `${(await panelState(page)).canvas} vs ${base.canvas}`);
  let label = await paletteRun(page, 'hide files');
  s = await panelState(page);
  check('palette: "Hide files…" hides them', !s.intakeShown && s.sources === 'off', label);
  label = await paletteRun(page, 'show files');
  s = await panelState(page);
  check('palette: "Show files…" shows them', s.intakeShown && s.sources === 'on', label);
  await menuRun(page, /Hide files/);
  s = await panelState(page);
  check('⋯ menu: "Hide files (map and Sources)", next to Hide details', !s.intakeShown && s.sources === 'off');
  await page.click('#st-more');
  const order = await page.locator('[role="menuitem"]').allTextContents();
  const iDet = order.findIndex((x) => /details/i.test(x)), iFiles = order.findIndex((x) => /files \(map and Sources\)/i.test(x));
  check('…and the menu then offers "Show files" right after the details option', iFiles === iDet + 1 && /Show files/.test(order[iFiles]), order.join(' | '));
  await page.keyboard.press('Escape');
  await menuRun(page, /Show files/);
  check('⋯ menu: "Show files" shows them', (await panelState(page)).intakeShown);
  await page.locator('#st-setup-composer').click();     // typing focus: the shortcut has modifiers, so it works anywhere
  await page.keyboard.press('Alt+Shift+F');
  check('Alt+Shift+F hides them', !(await panelState(page)).intakeShown);
  await page.keyboard.press('Alt+Shift+F');
  check('Alt+Shift+F shows them', (await panelState(page)).intakeShown);
  check('the switch names its shortcut', (await page.getAttribute('#st-files-tgl', 'aria-keyshortcuts')) === 'Alt+Shift+F');
  await page.click('#st-files-tgl');
  await page.reload({ waitUntil: 'domcontentloaded' });
  check('reload: hidden before paint (no flash of the panel)', (await page.evaluate(() => document.documentElement.getAttribute('data-sources'))) === 'off');
  await ready(page);
  s = await panelState(page);
  check('reload: still hidden, and the switch says so', !s.mapShown && !s.intakeShown && s.expanded === 'false', JSON.stringify(s));

  console.log('4. Manage files while hidden');
  const mg = page.locator('#st-files-manage');
  check('a Manage files button sits beside Files while hidden', await mg.isVisible() && (await mg.getAttribute('aria-label')) === 'Manage files');
  await mg.click();
  check('…it opens the files view', await page.locator('.fm-row').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  await page.keyboard.press('Escape');
  await page.locator('.fm').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  check('Escape closes it; focus is back on that button', await page.evaluate(() => document.activeElement?.id === 'st-files-manage'));
  await paletteRun(page, 'manage files');
  check('palette: "Manage files" opens it while hidden', await page.locator('.fm-row').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  await page.keyboard.press('Escape');
  await page.locator('.fm').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  check('…and focus lands on a visible control after it closes', await page.evaluate(() => !!document.activeElement && document.activeElement !== document.body && !!document.activeElement.offsetParent));
  await page.locator('#st-setup-composer').fill('list my files');
  await page.keyboard.press('Enter');
  const chip = page.locator('.st-chip[data-chip="manage-files"]').last();
  const gotChip = await chip.waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
  if (check('the Builder offers its "Manage files" chip', gotChip)) {
    await chip.click();
    check('…which opens the files view while the panel is hidden', await page.locator('.fm-row').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
    check('…and the panel stays hidden', !(await panelState(page)).intakeShown);
    await page.keyboard.press('Escape');
    await page.locator('.fm').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  }
  await page.click('#st-files-tgl');
  check('shown again after the reload: the resizer height came back', (await panelState(page)).userH === base.userH);
  check('no page errors (desktop)', !A.errors.length, A.errors.join(' | '));
  await A.context.close();

  console.log('5. details off (the default view): Sources in every mode, the map as in Chat');
  const B = await studioPage(browser, t, { details: 'off' });
  const chat0 = await panelState(B.page);
  check('chat: Sources show', chat0.intakeShown);
  for (const [shape, tool, lbl] of MODES.slice(1)) {
    await setMode(B.page, shape, tool, false);
    const x = await panelState(B.page);
    check(`${lbl}: Sources show, the map as in Chat (${chat0.mapShown ? 'shown' : 'hidden'})`, x.intakeShown && x.mapShown === chat0.mapShown && x.same && Math.abs(x.intake.top - chat0.intake.top) <= 1 && Math.abs(x.intake.h - chat0.intake.h) <= 1, JSON.stringify(x));
  }
  check('no page errors (details off)', !B.errors.length, B.errors.join(' | '));
  await B.context.close();

  console.log('6. dark, and phone width (light + dark, reduced motion)');
  const D = await studioPage(browser, t, { theme: 'dark' });
  await setMode(D.page, 'voice', 'website', false);
  await settled(D.page, 1500);
  await D.page.screenshot({ path: path.join(SHOTS, 'voice-panel-dark.png') });
  v = await axe(D.page, '#st-bot');
  check('axe: voice with the panel (dark)', !v.length, v.join(', '));
  await D.page.click('#st-files-tgl');
  await D.page.screenshot({ path: path.join(SHOTS, 'voice-panel-hidden-dark.png') });
  v = await axe(D.page, '#st-bot');
  check('axe: panel hidden (dark)', !v.length, v.join(', '));
  check('no page errors (dark)', !D.errors.length, D.errors.join(' | '));
  await D.context.close();

  for (const theme of ['light', 'dark']) {
    const P = await studioPage(browser, t, { theme, viewport: { width: 390, height: 844 }, reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
    const p = P.page;
    await p.locator('.st-tab', { hasText: 'Your bot' }).first().click().catch(() => {});
    await settled(p, 1000);
    const ph0 = await panelState(p);
    check(`phone ${theme}: chat shows Sources`, ph0.intakeShown, JSON.stringify(ph0));
    for (const [shape, , lbl] of MODES.slice(1)) {
      await setMode(p, shape, null, true);
      const x = await panelState(p);
      check(`phone ${theme} · ${lbl}: the panel, same nodes and size`, x.intakeShown && x.mapShown === ph0.mapShown && x.same && Math.abs(x.intake.h - ph0.intake.h) <= 1 && Math.abs(x.intake.top - ph0.intake.top) <= 1, JSON.stringify(x));
      if (shape === 'voice' || shape === 'site') { await sleep(600); await p.screenshot({ path: path.join(SHOTS, `phone-${shape === 'site' ? 'homepage-search' : shape}-panel-${theme}.png`) }); }
    }
    const geo = await p.evaluate(() => {
      const r = (s) => { const b = document.querySelector(s)?.getBoundingClientRect(); return b ? { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) } : null; };
      return { sel: r('#sb-shape-bar .sh-compact'), tgl: r('#st-files-tgl'), seg: r('.st-bothead .st-seg'), sw: document.documentElement.scrollWidth, iw: innerWidth };
    });
    check(`phone ${theme}: the Files switch is a 44 px target, clear of the mode dropdown, no sideways scroll`,
      geo.tgl && geo.tgl.w >= 44 && geo.tgl.h >= 44 && geo.sel && geo.sel.r <= geo.tgl.l && geo.sel.w >= 80 && geo.tgl.r <= geo.seg.l && geo.seg.r <= geo.iw && geo.sw <= geo.iw, JSON.stringify(geo));
    await p.click('#st-files-tgl');
    const hid = await panelState(p);
    const mg2 = await p.evaluate(() => { const b = document.getElementById('st-files-manage').getBoundingClientRect(); const s = document.querySelector('#sb-shape-bar .sh-compact').getBoundingClientRect(); return { w: b.width, h: b.height, clear: s.right <= b.left || s.right <= document.getElementById('st-files-tgl').getBoundingClientRect().left, sw: document.documentElement.scrollWidth <= innerWidth }; });
    check(`phone ${theme}: hidden by the switch; Manage files beside it (44 px), still no overlap or sideways scroll`, !hid.intakeShown && hid.expanded === 'false' && mg2.w >= 44 && mg2.h >= 44 && mg2.clear && mg2.sw, JSON.stringify(mg2));
    await p.screenshot({ path: path.join(SHOTS, `phone-email-panel-hidden-${theme}.png`) });
    v = await axe(p, '#st-bot');
    check(`axe: phone, panel hidden (${theme})`, !v.length, v.join(', '));
    await p.click('#st-files-manage');
    check(`phone ${theme}: Manage files opens while hidden`, await p.locator('.fm-row').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
    await p.keyboard.press('Escape');
    await p.locator('.fm').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    await p.click('#st-files-tgl');
    check(`phone ${theme}: shown again`, (await panelState(p)).intakeShown);
    v = await axe(p, '#st-bot');
    check(`axe: phone, panel shown (${theme})`, !v.length, v.join(', '));
    check(`no page errors (phone ${theme})`, !P.errors.length, P.errors.join(' | '));
    await P.context.close();
  }
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await browser?.close();
  await dev.close?.();
}
console.log(failures ? `\npanel smoke: ${failures} failure(s) · screenshots in ${SHOTS}` : `\npanel smoke: all checks passed · screenshots in ${SHOTS}`);
process.exit(failures ? 1 : 0);
