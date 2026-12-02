// What a shopper reads in the website chat (lib/widget.js) and the Homepage search (site/overlay.js): plain words about
// the business, no em dashes, no store or engine names, no timings. The rendered storefront is checked in a browser by
// studio/test/shopify-home-smoke.mjs; these are the strings and the rules in the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHOPPER_TEXT, renderMarkdown } from '../widget.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
/** String and template literals of a source file (comments left out). */
const literals = (code) => [...code.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)].map((m) => m[0]);

test('shopper text: subtitle, greeting and status lines are plain, grammatical, with no em dash or internals', () => {
  assert.equal(SHOPPER_TEXT.subtitle('Lumen Bikes'), 'Answers from Lumen Bikes', 'no "Bikes\'s"');
  assert.equal(SHOPPER_TEXT.greeting('Lumen Bikes'), 'Hi! Ask me anything about Lumen Bikes. Every answer shows where it came from.');
  assert.equal(SHOPPER_TEXT.private, 'Chat opens when the store opens.');
  for (const s of [SHOPPER_TEXT.subtitle('Acme'), SHOPPER_TEXT.greeting('Acme'), SHOPPER_TEXT.searching, SHOPPER_TEXT.writing, SHOPPER_TEXT.private]) {
    assert.doesNotMatch(s, /—|knowDrive|engine|\bfiles?\b|KnowBot/i, s);
  }
});

test('widget: the developer details (knowDrive, engine, timing, file names) only behind dev', () => {
  const lines = src('lib/widget.js').split('\n');
  const leaks = lines.map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .filter(([, l]) => /knowDrive|engine: \$|toFixed\(1\)\}s|kb-src-file|Sources matched automatically/.test(l) && !/this\.dev/.test(l));
  assert.deepEqual(leaks, [], 'every shopper-visible internal is gated by this.dev');
  assert.ok(!literals(src('lib/widget.js')).some((s) => /—/.test(s)), 'no em dash in the widget\'s strings');
  assert.ok(!/Answers cite|every answer cites the files/.test(src('lib/widget.js')));
});

test('Homepage search and voice mode: no em dash in what they show; no "Name\'s" after a name ending in s', () => {
  for (const f of ['site/overlay.js', 'lib/voice-mode.js', 'lib/voice-launcher.js', 'lib/embed.js']) {
    const bad = literals(src(f)).filter((s) => /—/.test(s));
    assert.deepEqual(bad, [], f);
  }
  assert.doesNotMatch(src('site/overlay.js'), /\$\{(?:s\.)?name\}'s own pages/, 'the name goes through poss()');
});

test('the chat renders an answer\'s links as links (new tab), never as Markdown', () => {
  const html = renderMarkdown('In [“FAQ”](https://lumen-bikes.example/pages/faq), it says: **“Yes, we ship to Canada”** [1]');
  assert.doesNotMatch(html, /\]\(http|\*\*/);
  assert.match(html, /<a href="https:\/\/lumen-bikes\.example\/pages\/faq" target="_blank" rel="noopener noreferrer nofollow">“FAQ”/);
  assert.doesNotMatch(renderMarkdown('[x](javascript:alert(1)) <img src=x onerror=alert(1)>'), /<a |<img/, 'only http(s) links; text is escaped');
});
