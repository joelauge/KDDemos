#!/usr/bin/env node
// Manage files, end to end in a real browser (Playwright) against studio/test/dev-server.mjs (fake knowDrive, fake
// website; never a real service):
//
//   1. the Sources section's "Manage files" expands the files view over the bot pane (labelled dialog, focus inside);
//      every file is listed with its type, where it came from, size, status and when; axe clean (light)
//   2. filter by name and by kind, with the count
//   3. make it bigger and smaller: drag the bottom edge, arrow keys, double-click resets (remembered per browser);
//      Full screen; Escape collapses it and focus returns to "Manage files"
//   4. "Use in answers" off and on: the bot stops answering from the file, then answers again
//   5. edit a Markdown file: the warning, unsaved changes prompt before closing, save, "Edited", the bot answers with
//      the new text
//   6. refresh an imported page: "Updated" and the new text answers; "No changes" the second time; refresh all from the
//      site: progress and a summary
//   7. "Manage files" from the chat's file list opens the view
//   8. phone width (full screen, no sideways scroll) and dark, axe clean
//
//   npm run files:smoke            # SHOTS=<dir> keeps the screenshots somewhere else (default: a temp dir)
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import { startDevServer } from './dev-server.mjs';
import { outDir, injectAxe, settled } from './smoke-util.mjs';

delete process.env.KNOWDRIVE_API_KEY;
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = outDir('files', process.env.SHOTS);

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`  [${ok ? 'ok  ' : 'FAIL'}] ${name}${detail ? ` · ${String(detail).slice(0, 300)}` : ''}`); if (!ok) failures++; return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dev = await startDevServer({ speed: 8 });
const api = (p, init = {}) => fetch(dev.url + p, init);
const DOCS = {
  'hours.md': '# Opening hours\n\nThe Lumen shop opens at 9 am on weekdays and closes at 5 pm.\n',
  'rentals.txt': 'Bike rentals cost $35 per day, helmet included.',
};

async function newTrial() {
  const t = await (await api('/api/studio/trials', { method: 'POST' })).json();
  const H = { authorization: `Bearer ${t.token}` };
  const T = (p) => `/api/studio/trials/${t.trialId}${p}`;
  for (const [n, text] of Object.entries(DOCS)) await api(T('/files'), { method: 'POST', headers: { ...H, 'x-filename': n, 'content-type': 'application/octet-stream' }, body: Buffer.from(text) });
  // the website import (the dev server's fake shop), read to its end
  const r = await api(T('/store'), { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ url: dev.shopUrl, owner: true }) });
  await r.text();
  const files = await waitReady(t);
  return { ...t, H, T, files };
}
async function waitReady(t, ms = 60000) {
  const t0 = Date.now();
  let j = null;
  while (Date.now() - t0 < ms) {
    j = await (await api(`/api/studio/trials/${t.trialId}/files`, { headers: { authorization: `Bearer ${t.token}` } })).json();
    if (j.files.length && j.files.every((f) => f.stage === 'ready' || f.stage === 'failed')) return j.files;
    await sleep(150);
  }
  throw new Error(`files never became ready: ${JSON.stringify(j?.files?.map((f) => [f.name, f.stage]))}`);
}
async function ask(t, question) {
  const r = await api(`/api/studio/trials/${t.trialId}/ask`, { method: 'POST', headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ question }) });
  const text = await r.text();
  const fr = text.split('\n\n').find((x) => /^event: final$/m.test(x));
  return fr ? JSON.parse(/^data: (.*)$/m.exec(fr)[1]) : { status: 'error', text };
}
async function studioPage(browser, t, { theme = 'light', viewport = { width: 1440, height: 1000 } } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme });
  await context.addInitScript(({ trial, theme: th }) => {
    try {
      localStorage.setItem('kb-landing', 'skip');
      localStorage.setItem('knowbot-theme', th);
      localStorage.setItem('kb-studio:v1', JSON.stringify({ trial: { id: trial.trialId, token: trial.token, expiresAt: trial.expiresAt }, ui: { view: 'bot' }, milestones: { firstFile: 1, firstReady: 1, firstCited: 1 } }));
    } catch { /* ignore */ }
  }, { trial: t, theme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(dev.studioUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__studio?.mods?.ingest && [...document.querySelectorAll('#in-intake-slot .in-btn-manage')].some((b) => b.offsetParent), null, { timeout: 30000 });
  return { context, page, errors };
}
async function axe(page, sel) {
  await settled(page, 2500);
  return injectAxe(page).then(() => page.evaluate(async (s) => (await window.axe.run(document.querySelector(s), { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v) => `${v.id}: ${v.nodes.length} (${v.nodes.slice(0, 8).map((n) => n.target.join(' ')).join(', ')})`), sel))
    .catch((e) => [`axe did not run: ${e.message}`]);
}
const rowOf = (page, name) => page.locator('.fm-row', { has: page.locator('.fm-name-t', { hasText: name }) }).first();

let browser;
try {
  browser = await chromium.launch({ headless: !process.env.HEADED });
  await fsp.mkdir(SHOTS, { recursive: true });
  const t = await newTrial();
  const total = t.files.length;
  console.log(`   (a bot with ${total} files: 2 uploads and the pages of ${dev.shopUrl})`);

  console.log('1. Manage files expands the Sources section into the files view');
  const A = await studioPage(browser, t);
  const page = A.page;
  await settled(page, 2000);
  await page.screenshot({ path: path.join(SHOTS, 'manager-collapsed-light.png') });
  await page.locator('.in-btn-manage:visible').first().click();
  await page.locator('.fm').waitFor({ timeout: 10000 });
  await page.locator('.fm-row').first().waitFor({ timeout: 10000 });
  const fm = page.locator('.fm');
  check('a labelled dialog over the bot pane', (await fm.getAttribute('role')) === 'dialog' && (await fm.getAttribute('aria-labelledby')) === 'fm-title' && /Manage files/.test(await page.locator('#fm-title').textContent()));
  const geo = await page.evaluate(() => { const a = document.querySelector('.fm').getBoundingClientRect(), b = document.getElementById('st-bot').getBoundingClientRect(); return { a: [a.left, a.top, a.width, a.height].map(Math.round), b: [b.left, b.top, b.width, b.height].map(Math.round), size: document.querySelector('.fm').dataset.size }; });
  check('it covers the bot pane', geo.size === 'pane' && Math.abs(geo.a[0] - geo.b[0]) <= 2 && Math.abs(geo.a[1] - geo.b[1]) <= 2 && Math.abs(geo.a[2] - geo.b[2]) <= 2 && Math.abs(geo.a[3] - geo.b[3]) <= 2, JSON.stringify(geo));
  check('focus moved into the view', await page.evaluate(() => !!document.activeElement?.closest('.fm')));
  check('every file is listed', (await page.locator('.fm-row').count()) === total, `${await page.locator('.fm-row').count()} of ${total}`);
  const sum = await page.locator('#fm-sum').textContent();
  check('the count of files on and off', sum === `${total} files · ${total} on · 0 off`, sum);
  const refundRow = rowOf(page, 'Refund policy');
  const meta = (await refundRow.locator('.fm-meta').innerText()).replace(/\s+/g, ' ');
  check('a website page: its type, the page it came from, size, status, when', /Website policy page/.test(meta) && /From 127\.0\.0\.1\/policies\/refund-policy/.test(meta) && /KB|B/.test(meta) && /Ready/.test(meta) && /Added/.test(meta), meta);
  check('the page link opens in a new tab', (await refundRow.locator('a.fm-link').getAttribute('target')) === '_blank' && /\/policies\/refund-policy$/.test(await refundRow.locator('a.fm-link').getAttribute('href')));
  const upMeta = (await rowOf(page, 'rentals.txt').locator('.fm-meta').innerText()).replace(/\s+/g, ' ');
  check('an upload: Text · Uploaded', /^Text/.test(upMeta) && /Uploaded/.test(upMeta), upMeta);
  check('actions fit each file: Edit for Markdown, Refresh for pages, New version for uploads',
    await rowOf(page, 'hours.md').locator('[data-act="edit"]').count() === 1 && await refundRow.locator('[data-act="refresh"]').count() === 1 && await rowOf(page, 'rentals.txt').locator('[data-act="version"]').count() === 1
    && await rowOf(page, 'rentals.txt').locator('[data-act="edit"]').count() === 0);
  check('the website line offers Refresh all', /Refresh all from 127\.0\.0\.1/.test(await page.locator('.fm-refresh-all').textContent()));
  let v = await axe(page, '.fm');
  check('axe: no WCAG A/AA violations (light)', !v.length, v.join(', '));
  await page.screenshot({ path: path.join(SHOTS, 'manager-expanded-light.png') });

  console.log('2. filters');
  await page.locator('#fm-q').fill('refund');
  await sleep(300);
  check('by name', (await page.locator('.fm-row').count()) === 1 && /Showing 1 of/.test(await page.locator('.fm-count').textContent()), await page.locator('.fm-count').textContent());
  await page.locator('#fm-q').fill('');
  await page.locator('#fm-kind').selectOption('upload');
  await sleep(200);
  check('by kind (Your uploads)', (await page.locator('.fm-row').count()) === 2, String(await page.locator('.fm-row').count()));
  await page.locator('#fm-kind').selectOption('page');
  await sleep(200);
  check('by kind (Website pages)', (await page.locator('.fm-row').count()) === total - 2);
  await page.locator('#fm-kind').selectOption('all');

  console.log('3. bigger and smaller; full screen; Escape');
  const h0 = await fm.evaluate((el) => el.getBoundingClientRect().height);
  await page.locator('.fm-sizer').focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
  const h1 = await fm.evaluate((el) => el.getBoundingClientRect().height);
  check('arrow keys make it shorter, and the size is remembered', h1 < h0 - 100 && Number(await page.evaluate(() => localStorage.getItem('kb-studio-files-h'))) === Math.round(h1), `${h0} → ${h1}`);
  check('the separator says its size', Number(await page.locator('.fm-sizer').getAttribute('aria-valuenow')) === Math.round(h1));
  const sb = await page.locator('.fm-sizer').boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + 80, { steps: 6 });
  await page.mouse.up();
  const h2 = await fm.evaluate((el) => el.getBoundingClientRect().height);
  check('dragging the edge makes it taller', h2 > h1 + 60, `${h1} → ${h2}`);
  await page.screenshot({ path: path.join(SHOTS, 'manager-resized-light.png') });
  await page.locator('.fm-sizer').dblclick();
  await sleep(100);
  const h3 = await fm.evaluate((el) => el.getBoundingClientRect().height);
  check('double-click resets it to the whole pane', Math.abs(h3 - h0) <= 2 && (await page.evaluate(() => localStorage.getItem('kb-studio-files-h'))) === null, `${h3} vs ${h0}`);
  await page.locator('.fm-full').click();
  const full = await page.evaluate(() => { const r = document.querySelector('.fm').getBoundingClientRect(); return [r.left, r.top, r.width, r.height, innerWidth, innerHeight, document.querySelector('.fm').dataset.size]; });
  check('Full screen takes the window', full[6] === 'full' && full[0] === 0 && full[1] === 0 && Math.round(full[2]) === full[4] && Math.round(full[3]) === full[5], JSON.stringify(full));
  await page.locator('.fm-full').click();
  await page.locator('#fm-q').focus();
  await page.keyboard.press('Escape');
  await page.locator('.fm').waitFor({ state: 'detached', timeout: 5000 });
  check('Escape collapses it; focus is back on Manage files', await page.evaluate(() => document.activeElement?.classList.contains('in-btn-manage')));
  await page.keyboard.press('Enter');
  await page.locator('.fm-row').first().waitFor({ timeout: 10000 });
  check('Enter on Manage files opens it again (keyboard)', await page.locator('.fm').isVisible());

  console.log('4. Use in answers: off, then on');
  let a = await ask(t, 'How much does a bike rental cost per day?');
  check('before: the bot answers from rentals.txt', a.status === 'grounded' && /\$35/.test(a.text), `${a.status}: ${a.text}`);
  const sw = rowOf(page, 'rentals.txt').locator('input[role="switch"]');
  check('the switch has a name: Use in answers', (await sw.evaluate((el) => el.closest('label').textContent)).includes('Use in answers'));
  await sw.uncheck();
  await page.waitForFunction(() => /1 off/.test(document.getElementById('fm-sum').textContent), null, { timeout: 5000 }).catch(() => {});
  let specSrc = null;
  for (let i = 0; i < 40; i++) { specSrc = (await (await api(t.T(''), { headers: t.H })).json()).spec.sources; if (Object.values(specSrc).includes(false)) break; await sleep(100); }
  const rentalsId = t.files.find((f) => f.name === 'rentals.txt').id;
  check('off: saved, marked Off, counted', specSrc[rentalsId] === false && await rowOf(page, 'rentals.txt').locator('.fm-chip', { hasText: 'Off' }).count() === 1 && /1 off/.test(await page.locator('#fm-sum').textContent()));
  a = await ask(t, 'How much does a bike rental cost per day?');
  check('off: the bot never answers from it', a.status !== 'grounded' && !/\$35/.test(a.text || ''), `${a.status}: ${a.text}`);
  await sw.check();
  for (let i = 0; i < 40; i++) { specSrc = (await (await api(t.T(''), { headers: t.H })).json()).spec.sources; if (specSrc[rentalsId] !== false) break; await sleep(100); }
  a = await ask(t, 'How much does a bike rental cost per day?');
  check('on again: it answers from it', a.status === 'grounded' && /\$35/.test(a.text), `${a.status}: ${a.text}`);

  console.log('5. edit a Markdown file');
  await rowOf(page, 'hours.md').locator('[data-act="edit"]').click();
  await page.locator('.fm-ed').waitFor({ timeout: 10000 });
  const ed = page.locator('.fm-ed');
  check('the editor is a labelled modal dialog', (await ed.getAttribute('aria-modal')) === 'true' && /Edit hours\.md/.test(await page.locator('#fm-ed-t').textContent()));
  const warn = await page.locator('#fm-ed-warn').textContent();
  check('it warns: the text may differ from what was first imported, and answers quote the edit', /may differ from what was first imported from the original source/.test(warn) && /answers will quote your edited version/.test(warn), warn);
  check('the file text, in a monospaced box', /opens at 9 am/.test(await page.locator('#fm-ed-text').inputValue()) && /mono|Mono|monospace/i.test(await page.locator('#fm-ed-text').evaluate((el) => getComputedStyle(el).fontFamily)));
  await page.locator('#fm-ed-text').fill('# Opening hours\n\nThe Lumen shop opens at 10 am on weekdays and closes at 7 pm.\n\n- Saturdays: 10 am to 4 pm\n');
  await page.locator('.fm-ed-head button[aria-pressed]').click();
  check('Preview shows the Markdown', /Saturdays: 10 am to 4 pm/.test(await page.locator('.fm-ed-prev').innerText()) && await page.locator('.fm-ed-prev li').count() === 1);
  v = await axe(page, '.fm-ed');
  check('axe: the editor', !v.length, v.join(', '));
  await page.screenshot({ path: path.join(SHOTS, 'editor-warning-light.png') });
  await page.locator('.fm-ed-head button[aria-pressed]').click();
  await page.locator('#fm-ed-text').focus();
  await page.keyboard.press('Escape');
  const asked = await page.locator('.st-confirm', { hasText: 'Discard your changes?' }).waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  check('unsaved changes: it asks before closing', asked);
  await page.locator('.st-confirm button', { hasText: 'Cancel' }).click();
  await sleep(300);
  check('Cancel keeps the editor and the text', await page.locator('.fm-ed').isVisible() && /10 am/.test(await page.locator('#fm-ed-text').inputValue()));
  await page.locator('.fm-ed-save').click();
  await page.locator('.fm-ed').waitFor({ state: 'detached', timeout: 15000 });
  await page.locator('.fm-row', { has: page.locator('.fm-chip-edited') }).first().waitFor({ timeout: 10000 });
  check('saved: the file is marked Edited', await rowOf(page, 'hours.md').locator('.fm-chip-edited').count() === 1);
  check('…and says so', /Saved/.test(await rowOf(page, 'hours.md').locator('.fm-msg').textContent().catch(() => '')));
  await waitReady(t);
  a = await ask(t, 'What time does the shop open on weekdays?');
  check('the bot answers with the new text', a.status === 'grounded' && /10 am/.test(a.text) && !/9 am/.test(a.text), `${a.status}: ${a.text}`);
  await page.screenshot({ path: path.join(SHOTS, 'manager-edited-light.png') });

  console.log('6. refresh an imported page; refresh all');
  dev.shop.setPage('/policies/refund-policy', { title: 'Refund policy', body: '<p>Unridden bikes can be returned within 45 days of delivery for a full refund.</p><p>Ridden bikes can be exchanged within 14 days.</p>' });
  await rowOf(page, 'Refund policy').locator('[data-act="refresh"]').click();
  const upd = await page.waitForFunction(() => [...document.querySelectorAll('.fm-row')].some((r) => /Refund policy/.test(r.textContent) && /Updated just now/.test(r.querySelector('.fm-msg')?.textContent || '')), null, { timeout: 20000 }).then(() => true).catch(() => false);
  check('Refresh: the changed page is updated in place', upd);
  check('…and shows "Updated <time>"', /Updated just now/.test(await rowOf(page, 'Refund policy').locator('.fm-meta').innerText()));
  await waitReady(t);
  a = await ask(t, 'How many days do I have to return an unridden bike?');
  check('the bot answers from the new version only', a.status === 'grounded' && /45 days/.test(a.text) && !/30 days/.test(a.text), `${a.status}: ${a.text}`);
  await rowOf(page, 'Refund policy').locator('[data-act="refresh"]').click();
  const same = await page.waitForFunction(() => [...document.querySelectorAll('.fm-row')].some((r) => /Refund policy/.test(r.textContent) && /No changes/.test(r.querySelector('.fm-msg')?.textContent || '')), null, { timeout: 20000 }).then(() => true).catch(() => false);
  check('Refresh again: No changes', same);
  dev.shop.setPage('/policies/shipping-policy', { title: 'Shipping policy', body: '<p>Orders ship within 1 business day. Shipping is free in the US on orders over $50.</p>' });
  await page.locator('.fm-refresh-all').click();
  const sawJob = await page.locator('.fm-job').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
  check('Refresh all: progress on screen', sawJob);
  const doneJob = await page.locator('.fm-job[data-state="done"]').waitFor({ timeout: 60000 }).then(() => true).catch(() => false);
  const jobText = doneJob ? (await page.locator('.fm-job').innerText()).replace(/\s+/g, ' ') : '';
  check('…and a summary: updated, unchanged, failed, gone', doneJob && /1 updated/.test(jobText) && /\d+ unchanged/.test(jobText) && /\d+ failed/.test(jobText) && /\d+ gone/.test(jobText), jobText);
  await page.screenshot({ path: path.join(SHOTS, 'refresh-summary-light.png') });
  dev.shop.setPage('/policies/refund-policy', undefined);
  dev.shop.setPage('/policies/shipping-policy', undefined);
  check('no page errors', !A.errors.length, A.errors.join(' | '));

  console.log('7. Manage files from the chat');
  await page.locator('.fm-close').click();
  await page.locator('.fm').waitFor({ state: 'detached', timeout: 5000 });
  // the chat's file list ("Searching: N files") shows with Show details on
  await page.evaluate(() => document.documentElement.setAttribute('data-details', 'on'));
  const scope = page.locator('.sb-scope').first();
  await scope.click();
  const item = page.locator('[role="menuitem"]', { hasText: 'Manage files' }).first();
  check('the chat’s file list is now one line and "Manage files"', await item.waitFor({ timeout: 5000 }).then(() => true).catch(() => false) && await page.locator('[role="menuitemcheckbox"]').count() === 0);
  await item.click();
  check('…which opens the files view', await page.locator('.fm-row').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  await A.context.close();

  console.log('8. phone width and dark');
  for (const [theme, viewport, name] of [['dark', { width: 1440, height: 1000 }, 'manager-expanded-dark.png'], ['dark', { width: 390, height: 844 }, 'manager-phone-dark.png'], ['light', { width: 390, height: 844 }, 'manager-phone-light.png']]) {
    const P = await studioPage(browser, t, { theme, viewport });
    if (viewport.width < 600) await P.page.evaluate(() => window.__studio.store.emit('files:open', {}));
    else await P.page.locator('.in-btn-manage:visible').first().click();
    await P.page.locator('.fm-row').first().waitFor({ timeout: 15000 });
    const g = await P.page.evaluate(() => { const r = document.querySelector('.fm').getBoundingClientRect(); return { size: document.querySelector('.fm').dataset.size, w: Math.round(r.width), h: Math.round(r.height), iw: innerWidth, ih: innerHeight, sx: document.scrollingElement.scrollWidth, fx: document.querySelector('.fm-body').scrollWidth - document.querySelector('.fm-body').clientWidth, dark: document.documentElement.dataset.theme }; });
    if (viewport.width < 600) check('phone: the view is full screen, nothing scrolls sideways', g.size === 'full' && g.w === g.iw && g.h === g.ih && g.sx <= g.iw && g.fx <= 0, JSON.stringify(g));
    check(`${theme}${viewport.width < 600 ? ' phone' : ''}: the theme is applied`, theme === 'dark' ? g.dark === 'dark' : g.dark !== 'dark', JSON.stringify(g));
    v = await axe(P.page, '.fm');
    check(`axe: no WCAG A/AA violations (${theme}, ${viewport.width}px)`, !v.length, v.join(', '));
    if (viewport.width < 600) {
      const tgt = await P.page.evaluate(() => [...document.querySelectorAll('.fm button:not([hidden]), .fm .fm-sw')].filter((b) => b.offsetParent).filter((b) => b.getBoundingClientRect().height < 40).map((b) => b.className + ':' + Math.round(b.getBoundingClientRect().height)));
      check('phone: touch targets are at least 40 px tall', tgt.length === 0, tgt.join(', '));
    }
    await P.page.screenshot({ path: path.join(SHOTS, name) });
    if (viewport.width < 600 && theme === 'dark') {
      await P.page.locator('.fm-row', { hasText: 'hours.md' }).locator('[data-act="edit"]').click();
      await P.page.locator('.fm-ed').waitFor({ timeout: 10000 });
      await P.page.screenshot({ path: path.join(SHOTS, 'editor-phone-dark.png') });
      v = await axe(P.page, '.fm-ed');
      check('axe: the editor (dark, phone)', !v.length, v.join(', '));
    }
    check('no page errors', !P.errors.length, P.errors.join(' | '));
    await P.context.close();
  }
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await browser?.close();
  await dev.close();
}
console.log(failures ? `\nfiles smoke: ${failures} failure(s). Screenshots: ${SHOTS}` : `\nfiles smoke: all checks passed. Screenshots: ${SHOTS}`);
process.exit(failures ? 1 : 0);
