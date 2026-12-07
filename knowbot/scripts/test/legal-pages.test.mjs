// The public Support and Privacy pages (support/index.html, privacy/index.html): linked from the Shopify App Store
// listing (https://knowbot.knowdrive.ai/support/#faq included) and the app home, so they must exist and stay plain:
// a title, one h1, the #faq anchor, no em dashes, no third-party vendor names, in the sitemap, and the app's default links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, SITEMAP_PATHS } from '../agent-docs/build.mjs';
import { shopifyConfigOf, SUPPORT_URL, PRIVACY_URL } from '../../server/shopify.mjs';

const PAGES = { support: 'support/index.html', privacy: 'privacy/index.html', terms: 'terms/index.html' };
const VENDORS = ['Stripe', 'Cloudflare', 'Anthropic', 'Claude', 'OpenAI', 'Google', 'Gemini', 'Twilio', 'Resend', 'GitHub'];
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const text = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ');

for (const [name, file] of Object.entries(PAGES)) {
  test(`${name}: exists with a title, a description, one h1 and the last-updated date`, () => {
    assert.ok(existsSync(join(ROOT, file)), `${file} is missing`);
    const html = read(file);
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<title>[^<]*\S[^<]*<\/title>/);
    assert.match(html, /<meta name="description" content="[^"]{40,}">/);
    assert.match(html, /<meta name="viewport" content="width=device-width/);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'one h1');
    assert.match(html, /<time datetime="20\d\d-\d\d-\d\d">/);
    assert.match(html, /hello@knowdrive\.ai/);
    assert.match(html, /Recourse Software Inc\./);
  });
  test(`${name}: no em dashes and no third-party vendor names`, () => {
    const html = read(file);
    assert.ok(!/[—]|&mdash;/.test(html), 'em dash');
    // the data processing terms name their subprocessors, in their own section only
    const words = text(name === 'terms' ? html.replace(/<h2 id="subprocessors">[\s\S]*?(?=<h2 )/, ' ') : html);
    for (const v of VENDORS) assert.ok(!new RegExp(`\\b${v}\\b`, 'i').test(words), `names ${v}`);
  });
  test(`${name}: loads nothing from other sites, and every local link resolves`, () => {
    const html = read(file);
    for (const m of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
      const u = m[1];
      if (/^(?:mailto:|#)/.test(u)) continue;
      if (/^https?:/.test(u)) { assert.ok(/<link rel="canonical"/.test(html) && u.startsWith('https://knowbot.knowdrive.ai/'), `external reference ${u}`); continue; }
      const path = u.split('#')[0];
      const abs = join(ROOT, file, '..', path);
      const target = path.endsWith('/') || path === '' ? join(abs, 'index.html') : abs;
      assert.ok(existsSync(target), `${file}: ${u} does not resolve`);
    }
  });
  test(`${name}: in the sitemap`, () => {
    assert.ok(SITEMAP_PATHS.includes(`/${name}/`));
    assert.ok(read('sitemap.xml').includes(`<loc>https://knowbot.knowdrive.ai/${name}/</loc>`));
  });
}

test('support: the FAQ anchor the listing links, with real questions', () => {
  const html = read(PAGES.support);
  assert.match(html, /id="faq"/);
  const faq = html.slice(html.indexOf('id="faq"'));
  const qs = [...faq.matchAll(/<summary><h3>([^<]+)<\/h3><\/summary>/g)].map((m) => m[1]);
  assert.ok(qs.length >= 8 && qs.length <= 12, `${qs.length} questions`);
  for (const q of qs) assert.match(q, /\?$/, q);
  assert.match(html, /href="\.\.\/privacy\/"/, 'links the privacy policy');
});

test('privacy: covers the topics the Shopify listing and the code require', () => {
  const t = text(read(PAGES.privacy));
  for (const must of ['customer data request', 'Customer erasure', 'Store erasure', '90 days', 'Global Privacy Control', 'never sends the buyer', 'children under 13',
    'current list of subprocessors', 'data processing terms', 'access, correct, delete or export', 'KnowDrive', 'payment processor', "don't record calls"]) {
    assert.ok(t.toLowerCase().includes(must.toLowerCase()), `mentions "${must}"`);
  }
});

test('the Shopify app home links the two pages unless the environment names others', () => {
  assert.equal(SUPPORT_URL, 'https://knowbot.knowdrive.ai/support/');
  assert.equal(PRIVACY_URL, 'https://knowbot.knowdrive.ai/privacy/');
  const d = shopifyConfigOf({});
  assert.equal(d.supportUrl, SUPPORT_URL);
  assert.equal(d.privacyUrl, PRIVACY_URL);
  const o = shopifyConfigOf({ KNOWBOT_SHOPIFY_SUPPORT_URL: 'https://example.com/help', KNOWBOT_SHOPIFY_PRIVACY_URL: 'https://example.com/privacy' });
  assert.equal(o.supportUrl, 'https://example.com/help');
  assert.equal(o.privacyUrl, 'https://example.com/privacy');
  const bad = shopifyConfigOf({ KNOWBOT_SHOPIFY_SUPPORT_URL: 'javascript:alert(1)', KNOWBOT_SHOPIFY_PRIVACY_URL: 'http://plain.example' });
  assert.equal(bad.supportUrl, SUPPORT_URL);
  assert.equal(bad.privacyUrl, PRIVACY_URL);
});

test('terms: the subprocessor list names every service production is configured with', () => {
  const html = read('terms/index.html');
  const sec = /<h2 id="subprocessors">([\s\S]*?)<h2 /.exec(html)?.[1] || '';
  for (const v of ['Cloudflare', 'GitHub', 'KnowDrive', 'Anthropic', 'Gemini', 'Twilio', 'Resend', 'Stripe']) assert.match(sec, new RegExp(`\\b${v}\\b`), v);
  assert.match(sec, /30 days/);
  assert.match(html, /within 72 hours/);
});
