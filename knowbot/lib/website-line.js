// The Website tool's ONE embed line (lib/embed.js), built the same way everywhere: the Studio's Set up (studio/golive.js)
// and the API (server/devapi.mjs GET /api/studio/trials/:id/devkey → website.line, which AI agents read to install a
// bot). Pure: no DOM, no network, so the server can import it (lib/ ships with the API container).
import { apiForScriptHost } from './site-config.js';

// The answer surfaces, in studio/surfaces.js SURFACE_IDS order (scripts/test/agent-docs.test.mjs checks they match).
export const SURFACE_IDS = ['webchat', 'sms', 'whatsapp', 'email', 'phone', 'webvoice', 'site'];
/** The bot's saved surfaces, known ids only; none at all means the default (the chat bubble). */
const surfacesOf = (list) => {
  const want = new Set(Array.isArray(list) ? list.map((x) => String(x || '').trim().toLowerCase()) : []);
  const out = SURFACE_IDS.filter((id) => want.has(id));
  return out.length ? out : ['webchat'];
};

/** ` data-api="…"` for a snippet, or '' when the hosted embed script already knows its API (lib/site-config.js), so
 *  the website line never names the server (only self-hosted and dev servers need it). */
export function apiAttrFor(siteBase, apiBase) {
  let hosted = null;
  try { hosted = apiForScriptHost(new URL(siteBase).hostname); } catch { hosted = null; }
  return hosted && hosted === String(apiBase || '').replace(/\/+$/, '').replace(/\/api$/, '') ? '' : ` data-api="${apiBase}"`;
}

/** The Website tool's switches as the line writes them: { chat, voice, homepage } (true = on). */
export function websiteSwitches(surfaces) {
  const on = new Set(surfacesOf(surfaces));
  return { chat: on.has('webchat'), voice: on.has('webvoice'), homepage: on.has('site') };
}

/** The line itself. A trial bot with voice on carries its trial key (never invented: 'YOUR_KNOWBOT_KEY' when the
 *  caller has none); a launched bot's line carries no key. */
export function websiteLineText({ siteBase, apiBase, botId, surfaces, key = null, converted = false }) {
  const w = websiteSwitches(surfaces);
  const yes = (x) => (x ? 'on' : 'off');
  const voiceKey = w.voice && !converted ? `\n        data-key="${key || 'YOUR_KNOWBOT_KEY'}"` : '';
  const apiAttr = apiAttrFor(siteBase, apiBase);
  return `<script type="module" src="${siteBase}lib/embed.js"${apiAttr} data-bot="${botId}"\n        data-chat="${yes(w.chat)}" data-voice="${yes(w.voice)}" data-homepage="${yes(w.homepage)}"${voiceKey}></script>`;
}
