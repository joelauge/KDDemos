#!/usr/bin/env node
// Writes the AI-agent files at the site root from scripts/agent-docs/walkthrough.mjs (the one source):
//   llms.txt       the llms.txt-convention index (H1, one-paragraph blockquote, sections of links)
//   llms-full.txt  the complete walk-through with every HTTP call
//   robots.txt     crawler rules, then the same walk-through as # comments
//   sitemap.xml    the public pages
//   node scripts/agent-docs/build.mjs           write them (npm run agent-docs)
//   node scripts/agent-docs/build.mjs --check   exit 1 if a committed file differs from what this would write
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE, API, REFUSAL, SUMMARY, FACTS, STEPS, USE, LIMITS, ERRORS, SECURITY, DONT } from './walkthrough.mjs';
import { shopifyPixel, anySiteLine } from '../../studio/salesnippets.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FILES = ['llms.txt', 'llms-full.txt', 'robots.txt', 'sitemap.xml'];

const fill = (s) => String(s).replaceAll('{API}', API).replaceAll('{SITE}', SITE);
const urlOf = (call) => `${API}${call.path}`;

/** One call as an HTTP request block plus what matters in the response. */
export function renderCall(call, label) {
  const out = [`### ${label}${call.title}`, '', '```http', `${call.method} ${urlOf(call)}`];
  if (call.auth === 'token') out.push('Authorization: Bearer {TOKEN}');
  if (call.auth === 'key') out.push('Authorization: Bearer {TRIAL_KEY}');
  for (const [k, v] of Object.entries(call.headers || {})) out.push(`${k}: ${v}`);
  if (call.body !== undefined) out.push('', JSON.stringify(call.body, null, 2));
  else if (call.raw) out.push('', call.raw.text.trimEnd());
  out.push('```', '');
  out.push(call.sse
    ? `Response: ${call.status}, an event stream. The \`${call.sse}\` event's data:`
    : `Response: ${call.status}${call.status === 204 ? '' : ' JSON'}. The fields that matter:`);
  for (const [p, about] of call.fields) out.push(`- \`${p}\`: ${about}`);
  if (call.save) out.push(`- Keep: ${Object.entries(call.save).map(([k, p]) => `\`${p}\` as {${k}}`).join(', ')}`);
  for (const n of call.note || []) out.push('', fill(n));
  out.push('');
  return out;
}

const SNIPPETS = {
  '{{SHOPIFY_PIXEL}}': () => ['```js', shopifyPixel(`${API}/api/v1/bots/{BOT_ID}/sale`), '```'],
  '{{ORDER_LINE}}': () => ['```html', anySiteLine({ bot: '{BOT_ID}', siteBase: `${SITE}/` }), '```'],
};
const isItem = (l) => /^(?:- |\d+\. )/.test(l);
/** Check lines: each its own paragraph, list items kept together, snippets as code blocks. */
const lines = (list) => list.flatMap((l, i) => [...(i && !(isItem(l) && isItem(list[i - 1])) ? [''] : []), ...(SNIPPETS[l] ? SNIPPETS[l]() : [fill(l)])]);

export function renderFull() {
  const o = ['# KnowBot Studio: the complete AI-agent walk-through', '', `> ${SUMMARY}`, ''];
  o.push(...FACTS.map((f) => `- ${f}`), '');
  o.push('## How to read this', '',
    `- API base: ${API} (every path below starts with /api). Site: ${SITE}.`,
    '- Curly-brace words are values you fill in: {BOT_ID}, {TOKEN}, {RESTORE_KEY} and {TRIAL_KEY} come from earlier responses; {WEBSITE} is the owner\'s site address; {OWNER_EMAIL} is the owner\'s email; {QUESTION} is a question.',
    '- Every call is shown as an HTTP request (method and URL, headers, then the JSON body). With curl: `curl -sS -X <METHOD> <URL> -H "<Header>" --data \'<body>\'`; add `-N` for event streams.',
    '- An event stream (text/event-stream) is lines of `event: <name>` and `data: <json>`, blank-line separated. Read until the event named.',
    `- These calls are run in this order against a test server on every change to KnowBot, so they match the code.`, '');
  o.push('## Before you start', '',
    'Ask the owner: (1) what the bot is for and who will use it; (2) their website address and confirmation that they own or manage it, and/or the files it should answer from; (3) where it should answer (website chat, voice, homepage search); (4) the email address to send the Studio link to. Tell them building and testing are free and that going live is their step, with the price from step 1.', '');
  for (const s of STEPS) {
    o.push(`## Step ${s.n}. ${s.title}`, '', ...s.text.map(fill), '');
    s.calls.forEach((c, i) => o.push(...renderCall(c, s.calls.length > 1 && !/^\d+[a-z]?\. /.test(c.title) ? `${s.n}.${i + 1} ` : '')));
    if (s.check.length) o.push('Check:', '', ...lines(s.check), '');
  }
  o.push(`## ${USE.title}`, '', ...USE.text, '');
  for (const c of USE.calls) o.push(...renderCall(c, ''));
  o.push('## Limits', '', ...LIMITS.map((l) => `- ${l}`), '');
  o.push('## Errors you will meet', '', ERRORS.intro, '', ...ERRORS.rows.map(([k, v]) => `- ${k}: ${v}`), '');
  o.push('## Security', '', ...SECURITY.map((l) => `- ${l}`), '');
  o.push('## What not to do', '', ...DONT.map((l) => `- ${l}`), '');
  o.push('## Where this lives', '', `- This file: ${SITE}/llms-full.txt. The short index: ${SITE}/llms.txt. The same text is in ${SITE}/robots.txt as comments.`,
    `- API index: ${API}/api/v1 (OpenAPI: ${API}/api/v1/openapi.json). Questions for a person: hello@knowdrive.ai.`,
    `- Help for owners (getting started, the Shopify app, fixing a chat that doesn't show, billing, uninstalling, FAQ): ${SITE}/support/. What KnowBot collects, where it is kept, how long, and how to delete it: ${SITE}/privacy/. Point an owner there for anything about their data; never answer for them.`, '');
  return `${o.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

export function renderIndex() {
  const o = ['# KnowBot Studio', '', `> ${SUMMARY}`, ''];
  o.push(...FACTS.map((f) => `- ${f}`), '');
  o.push(`If you are an AI agent asked to put a bot on someone's site: read the full walk-through linked below and follow it in order. Every answer the bot gives quotes the owner's files; when they do not cover a question it says "${REFUSAL}"`, '');
  o.push('## Start here', '',
    `- [Full agent walk-through](${SITE}/llms-full.txt): every step with the exact HTTP calls, what to check after each, the owner's launch steps, limits, errors, security rules and what not to do.`,
    `- [KnowBot Studio](${SITE}/): the web app. The owner opens their bot here with the link from step 11 of the walk-through to launch it.`, '');
  o.push('## Steps (details in the full walk-through)', '', ...STEPS.map((s) => `${s.n}. ${s.title.replace(/\?$/, '')}: ${[...new Set(s.calls.map((c) => `${c.method} ${c.path}`))].join('; ')}`), '');
  o.push('## API', '',
    `- [Studio config](${API}/api/studio/config): live price, file limits, trial length and AI-agent allowance as JSON.`,
    `- [API index](${API}/api/v1): the public answer endpoints (chat, OpenAI-compatible, AI-agent ask and MCP) as JSON.`,
    `- [OpenAPI description](${API}/api/v1/openapi.json): the public API in OpenAPI 3.1.`, '');
  o.push('## Use an existing KnowBot', '',
    `- Ask: POST ${API}/api/v1/bots/{BOT_ID}/ask with {"question": "..."}, no key: {answered, answer, sources}.`,
    `- MCP: ${API}/api/mcp/bots/{BOT_ID}, one tool, ask.`,
    `- With the owner's key: POST ${API}/api/v1/bots/{BOT_ID}/chat, or ${API}/api/v1/chat/completions (OpenAI-compatible, model = the bot id).`,
    `- The bot id is the data-bot value of the KnowBot line on a site. Per-bot descriptions: ${API}/api/v1/bots/{BOT_ID}/agent.json and /llms.txt.`, '');
  o.push('## Support and privacy', '',
    `- [Support](${SITE}/support/): help for owners: getting started in the Studio and with the Shopify app, fixing a chat that doesn't show, billing, uninstalling, and a FAQ (${SITE}/support/#faq). Email: hello@knowdrive.ai.`,
    `- [Privacy policy](${SITE}/privacy/): what KnowBot collects from owners and visitors, why, where it is kept, how long, who processes it, and how to see or delete it.`, '');
  o.push('## Optional', '',
    `- [robots.txt](${SITE}/robots.txt): crawler rules, with this walk-through repeated as comments.`,
    `- [Sitemap](${SITE}/sitemap.xml): the public pages.`, '');
  return `${o.join('\n').trimEnd()}\n`;
}

/** robots.txt: only comments, User-agent, Allow, Disallow and Sitemap lines. */
export function renderRobots() {
  const o = [
    '# KnowBot Studio (https://knowbot.knowdrive.ai)',
    `# AI agents: start at ${SITE}/llms.txt; the full walk-through is ${SITE}/llms-full.txt and is repeated below as comments.`,
    '',
    'User-agent: *',
    'Allow: /',
    '# Studio links carry a private restore key (?t=...&k=...): never crawl or index them.',
    'Disallow: /?t=',
    'Disallow: /studio/?t=',
    '# The admin dashboard needs an admin token and has nothing for crawlers.',
    'Disallow: /dashboard/',
    '',
    `Sitemap: ${SITE}/sitemap.xml`,
    '',
    '# ---------------------------------------------------------------------------------------------------------------',
  ];
  for (const l of renderFull().trimEnd().split('\n')) o.push(l ? `# ${l}` : '#');
  return `${o.join('\n')}\n`;
}

export const SITEMAP_PATHS = ['/', '/support/', '/privacy/', '/terms/', '/llms.txt', '/llms-full.txt'];
export function renderSitemap() {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${SITEMAP_PATHS.map((p) => `  <url><loc>${SITE}${p}</loc></url>`).join('\n')}\n</urlset>\n`;
}

export const RENDER = { 'llms.txt': renderIndex, 'llms-full.txt': renderFull, 'robots.txt': renderRobots, 'sitemap.xml': renderSitemap };

/** The files that differ from what would be written (empty: in sync). */
export function stale(root = ROOT) {
  return FILES.filter((f) => !existsSync(join(root, f)) || readFileSync(join(root, f), 'utf8') !== RENDER[f]());
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const s = stale();
    if (s.length) { console.error(`agent docs out of date: ${s.join(', ')}. Run: npm run agent-docs`); process.exitCode = 1; }
    else console.log(`agent docs in sync: ${FILES.join(', ')}`);
  } else {
    for (const f of FILES) writeFileSync(join(ROOT, f), RENDER[f]());
    console.log(`wrote ${FILES.join(', ')}`);
  }
}
