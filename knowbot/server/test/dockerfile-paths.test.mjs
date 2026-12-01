// Files the API server reads at runtime must be in the server image: the Dockerfile copies chosen folders only, so a
// new runtime folder that is not copied works in tests (run from the whole repo) and fails in production. This caught
// the Shopify app page (integrations/shopify-app/web) being left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WEB_DIR } from '../shopify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const copied = readFileSync(path.join(ROOT, 'cloudflare/Dockerfile'), 'utf8').split('\n')
  .map((l) => /^COPY\s+(?!--from)(\S+)\s+\S+/.exec(l.trim())?.[1]).filter(Boolean).map((p) => p.replace(/\/$/, ''));
const inImage = (abs) => { const rel = path.relative(ROOT, abs).split(path.sep).join('/'); return copied.some((c) => rel === c || rel.startsWith(`${c}/`)); };

test('runtime folders the server reads are copied into the server image', () => {
  for (const dir of [WEB_DIR, path.join(ROOT, 'studio/kb'), path.join(ROOT, 'studio/samples'), path.join(ROOT, 'server'), path.join(ROOT, 'lib')]) {
    assert.ok(inImage(dir), `${path.relative(ROOT, dir)} is read by the server but not copied in cloudflare/Dockerfile`);
  }
});
