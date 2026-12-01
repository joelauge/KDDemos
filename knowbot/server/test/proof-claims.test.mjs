// Proof claims count cited statements, not lines, and a line the search picked but the answer had no room for is not an
// unsupported claim. A long policy page used to fail the Proof Run at random as "unsupported claim" while every sentence
// of the answer was a quote from the file. Fakes only: an in-memory bot, never knowDrive or a real model.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runAnswer } from '../answer.mjs';

const URL = 'https://shop.example/policies/privacy-policy';
const SENTENCES = Array.from({ length: 18 }, (_, i) => `Under our privacy policy, clause ${i + 1}: we may collect or process personal information of category ${i + 1} as permitted by law.`);

function bot() {
  const adapter = {
    // six passages of three sentences each, as a policy page is read: more lines than an answer has room for (12)
    retrieve: async () => ({ vector: [0, 1, 2, 3, 4, 5].map((k) => ({ fileId: 'f1', atomId: `a${k}`, seq: k, text: SENTENCES.slice(k * 3, k * 3 + 3).join('\n'), similarity: 0.9 - k * 0.001 })), hybridOnly: [], top: 0.9 }),
    sources: async (hits) => ({ sources: hits.map((h) => ({ file_id: h.fileId, filename: 'Privacy Policy.md', title: 'Privacy policy', url: URL, text: h.text, score: h.similarity })), srcHit: hits }),
    fileName: () => 'Privacy Policy.md',
    products: async () => [],
  };
  // the selector picks every line it was shown (more than an answer has room for)
  const pickAll = (m) => {
    const p = String(m.map((x) => x.content).join('\n'));
    if (!/select lines/i.test(p)) return '{"verdict":"yes"}';
    const ids = [...new Set([...p.matchAll(/\bL(\d{1,3})\b/g)].map((x) => `L${x[1]}`))];
    return ids.join(', ') || 'L1';
  };
  return (channel) => runAnswer({ question: 'What is your privacy policy?', persona: { name: 'Bot', org: 'Shop' }, floor: 0.5, adapter, channel, complete: async (m) => pickAll(m) });
}

describe('proof claims', () => {
  for (const channel of ['studio', 'web']) {
    test(`${channel}: every cited statement is a claim, all verified, none unsupported`, async () => {
      const a = await bot()(channel);
      assert.equal(a.refused, false, a.text);
      // cited statements: every [n] except a "Here's what … says [n]:" pointer, which only names the place
      const markers = a.text.split('\n').filter((l) => !/\[\d{1,3}\]:\s*$/.test(l)).join('\n').match(/\[\d{1,3}\]/g)?.length || 0;
      assert.ok(markers >= 2, a.text);
      assert.equal(a.proof.claims.length, markers, `one claim per cited statement (${channel}): ${a.text}`);
      assert.ok(a.proof.claims.every((c) => c.verified), JSON.stringify(a.proof.claims.filter((c) => !c.verified)).slice(0, 400));
      assert.equal(a.proof.unsupported, 0, `picked ${a.proof.picked.length}, shown ${markers}`);
    });
  }
});
