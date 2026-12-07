// KnowBot API on Cloudflare: a thin Worker in front of one Container that runs llama-server
// (Qwen2.5-1.5B-Instruct Q4_K_M) and the unchanged KnowBot Node server (server/server.mjs).
// The static site (dashboard + demos) is served separately at knowbot.knowdrive.ai.
import { Container, getContainer } from '@cloudflare/containers';
import { withContainerRetry, replayable } from './retry.js';
import { shopifyWebhook } from './shopify-webhook.js';

export class KnowBotContainer extends Container {
  defaultPort = 8787;
  sleepAfter = '15m'; // scale to zero when idle; the next request wakes it (model load ~10-20 s)
  constructor(ctx, env) {
    super(ctx, env);
    // Secrets live in the Worker (wrangler secret put) and reach the container only as env vars.
    this.envVars = {
      KNOWDRIVE_API_KEY: env.KNOWDRIVE_API_KEY || '',
      // A read-only key for a connected store on another KnowDrive deployment (server/instances.mjs external buckets name
      // it by keyRef; the registry never stores it). Part of the env fingerprint below, so a new key restarts the container.
      ...(env.KNOWDRIVE_PUBLIC_API_KEY ? { KNOWDRIVE_PUBLIC_API_KEY: env.KNOWDRIVE_PUBLIC_API_KEY } : {}),
      KNOWBOT_RATE_LIMIT: env.KNOWBOT_RATE_LIMIT || '30',
      // The commit being deployed: part of the env fingerprint, so a new deploy restarts a warm container on the new image.
      ...(env.KNOWBOT_BUILD ? { KNOWBOT_BUILD: env.KNOWBOT_BUILD } : {}),
      ...(env.KNOWBOT_DASHBOARD_TOKEN ? { KNOWBOT_DASHBOARD_TOKEN: env.KNOWBOT_DASHBOARD_TOKEN } : {}),
      // Required for creating chat instances and uploading files from the dashboard (writes to the knowDrive store).
      ...(env.KNOWBOT_ADMIN_TOKEN ? { KNOWBOT_ADMIN_TOKEN: env.KNOWBOT_ADMIN_TOKEN } : {}),
      // Optional: seals stored OpenAI/Anthropic keys (defaults to the admin token).
      ...(env.KNOWBOT_SECRET_KEY ? { KNOWBOT_SECRET_KEY: env.KNOWBOT_SECRET_KEY } : {}),
      // KnowBot Studio Builder (Claude): the key is a Worker secret (GitHub secret ANTHROPIC_API_KEY); provider and model are plain vars.
      ...(env.ANTHROPIC_API_KEY ? { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY } : {}),
      ...(env.KNOWBOT_STUDIO_PROVIDER ? { KNOWBOT_STUDIO_PROVIDER: env.KNOWBOT_STUDIO_PROVIDER } : {}),
      ...(env.KNOWBOT_STUDIO_MODEL ? { KNOWBOT_STUDIO_MODEL: env.KNOWBOT_STUDIO_MODEL } : {}),
      // Phone channel (server/channels/voice.mjs + voice-live.mjs) and SMS: Worker secrets, passed through only when set, so
      // a missing one leaves that feature off ("channel not configured") instead of breaking the container.
      ...pick(env, ['GEMINI_API_KEY', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER',
        // KnowBot numbers bought and paid for in the Studio (server/numbers.mjs): off unless all four Stripe/Twilio keys are set
        'STRIPE_SECRET_KEY', 'STRIPE_RESTRICTED_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET',
        // The KnowBot plan's own checkout (server/billing.mjs): on whenever a payments key above is set. Its webhook
        // endpoint (/api/studio/billing/webhook) has its own signing secret; the rest are optional plain vars: pinned
        // price ids (else found by lookup key and created on first use), days a cancelled bot keeps answering (default
        // 3), and KNOWBOT_CHECKOUT=knowdrive (the old signed link to knowdrive.ai) or off
        'KNOWBOT_BILLING_WEBHOOK_SECRET', 'KNOWBOT_STRIPE_PRICE_MONTH', 'KNOWBOT_STRIPE_PRICE_YEAR', 'KNOWBOT_BILLING_GRACE_DAYS', 'KNOWBOT_CHECKOUT', 'KNOWBOT_CHECKOUT_URL',
        // plain vars (wrangler.jsonc "vars" or --var), optional
        // (no SHOP_DOMAIN: product links come from each bot's own Shopify store import, never one server-wide store)
        'GEMINI_LIVE_MODEL', 'GEMINI_VOICE', 'KNOWBOT_PUBLIC_URL', 'KNOWBOT_PROOF_URL', 'KNOWBOT_PHONE_MAX_SECONDS', 'KNOWBOT_PHONE_MAX_SESSIONS',
        'KNOWBOT_NUMBER_COST_MONTHLY', 'KNOWBOT_NUMBER_COST_MINUTE', 'KNOWBOT_NUMBER_COST_TEXT']),
      // "Send me this information" (server/sendinfo.mjs): the mail API key (secret) and the sending address (plain var);
      // without the key, answers are offered by text only (or not at all when texting is off too)
      ...pick(env, ['RESEND_API_KEY', 'KNOWBOT_EMAIL_FROM']),
      // Evidence selector (plain vars, optional): KNOWBOT_EVIDENCE=attend turns it on; unset keeps today's search path
      ...pick(env, ['KNOWBOT_EVIDENCE', 'KNOWBOT_EVIDENCE_BOTS', 'KNOWBOT_EVIDENCE_WEAK', 'ATTENDD_URL', 'ATTENDD_FUSION']),
      // Recall and engine (plain vars, optional): the hidden query expansion's searches per question (default 4, 0 off),
      // the website widget's engine (haiku | local; haiku needs ANTHROPIC_API_KEY), the research step's effort (low|medium|high)
      ...pick(env, ['KNOWBOT_QUERY_VARIANTS', 'KNOWBOT_WIDGET_ENGINE', 'KNOWBOT_RESEARCH_EFFORT']),
      // KnowDrive accounts at launch (server/kdaccount.mjs; plain vars, optional): the authorization server and API
      // (default https://knowdrive.ai), the sign-in callback on this API host, off|required, the scopes, a pinned client
      // (else registered dynamically), and KNOWBOT_MODE=owner (skips the account step)
      ...pick(env, ['KNOWBOT_KD_AUTH_URL', 'KNOWBOT_KD_API_URL', 'KNOWBOT_KD_REDIRECT_URI', 'KNOWBOT_KD_ACCOUNTS', 'KNOWBOT_KD_SCOPE', 'KNOWBOT_KD_CLIENT_ID', 'KNOWBOT_KD_CLIENT_SECRET', 'KNOWBOT_MODE']),
      // Lead delivery to the owner's CRM (server/crm): each service's one-click sign-in is offered only when its app's
      // client id and secret are both set (secrets; `wrangler secret put`). Without them HubSpot, Pipedrive and
      // Mailchimp still connect with a pasted key, and the webhook and Zapier need nothing. Optional plain vars: the
      // sign-in callback base (default <public URL>/api/studio/crm/callback) and the Salesforce REST API version.
      ...pick(env, ['KNOWBOT_HUBSPOT_CLIENT_ID', 'KNOWBOT_HUBSPOT_CLIENT_SECRET', 'KNOWBOT_SALESFORCE_CLIENT_ID', 'KNOWBOT_SALESFORCE_CLIENT_SECRET',
        'KNOWBOT_PIPEDRIVE_CLIENT_ID', 'KNOWBOT_PIPEDRIVE_CLIENT_SECRET', 'KNOWBOT_ZOHO_CLIENT_ID', 'KNOWBOT_ZOHO_CLIENT_SECRET',
        'KNOWBOT_MAILCHIMP_CLIENT_ID', 'KNOWBOT_MAILCHIMP_CLIENT_SECRET', 'KNOWBOT_CONSTANTCONTACT_CLIENT_ID', 'KNOWBOT_CONSTANTCONTACT_CLIENT_SECRET',
        'KNOWBOT_CRM_REDIRECT_BASE', 'KNOWBOT_SALESFORCE_API_VERSION']),
      // The KnowBot Shopify app (server/shopify.mjs): off unless its client id and secret are set (secrets). The Partner
      // API org id and token read merchants' plans (secrets); the rest are plain vars: the app's GID and handle, the
      // embed's handle, the App Store listing URL (the Studio's install button), support and privacy URLs, API version
      ...pick(env, ['KNOWBOT_SHOPIFY_CLIENT_ID', 'KNOWBOT_SHOPIFY_CLIENT_SECRET', 'KNOWBOT_SHOPIFY_PARTNER_ORG_ID', 'KNOWBOT_SHOPIFY_PARTNER_TOKEN', 'KNOWBOT_SHOPIFY_APP_GID',
        'KNOWBOT_SHOPIFY_APP_HANDLE', 'KNOWBOT_SHOPIFY_EMBED_HANDLE', 'KNOWBOT_SHOPIFY_INSTALL_URL', 'KNOWBOT_SHOPIFY_SUPPORT_URL', 'KNOWBOT_SHOPIFY_PRIVACY_URL', 'KNOWBOT_SHOPIFY_API_VERSION',
        // KnowBot numbers on the "KnowBot + Phone" plan (server/appevents.mjs): the App Events key (secrets), meter handles
        'KNOWBOT_SHOPIFY_EVENTS_CLIENT_ID', 'KNOWBOT_SHOPIFY_EVENTS_CLIENT_SECRET', 'KNOWBOT_SHOPIFY_METER_NUMBER', 'KNOWBOT_SHOPIFY_METER_MINUTE', 'KNOWBOT_SHOPIFY_METER_TEXT']),
    };
  }

  // A running container keeps the env and image it started with. When `wrangler secret put` changes a secret (rotated
  // admin token, new knowDrive key) or a deploy ships new code (KNOWBOT_BUILD), compare a fingerprint of the env on
  // every request and restart the container once when it changed.
  // Long phone calls and web voice sessions: @cloudflare/containers 0.3.7 counts a proxied WebSocket as an in-flight
  // request until it closes (containerFetch → inflightRequests; isActivityExpired() is false while any is open, and every
  // forwarded message renews the activity timeout), so sleepAfter never puts a container to sleep mid-call. The restart
  // below would cut a call, though, so it waits until nothing is in flight; the next request after that restarts it.
  // Checked with `wrangler dev --local-protocol https` and a stand-in container: wss upgrades on the media stream and web
  // voice paths reach the container with Upgrade: websocket and x-forwarded-proto https; other upgrade paths get 404.
  // Background work is not a request: a website import (server/trials.mjs) runs for up to 20 minutes after its request
  // closed. So before restarting for a new fingerprint the container is asked GET /api/internal/busy (store imports,
  // phone calls, web voice sessions); while it says busy the restart waits like it does for in-flight requests, but
  // never longer than MAX_RESTART_DEFER_MS after the fingerprint changed: then it restarts anyway and the server resumes
  // the interrupted import from what it saved (server/trials.mjs resumeStoreJob).
  async fetch(request) {
    const fp = await fingerprint(this.envVars);
    let started = null, changedAt = null;
    try { started = this.ctx.storage.kv.get(ENV_FP_KEY) ?? null; } catch { /* storage unavailable: no restart check */ }
    try { changedAt = JSON.parse(this.ctx.storage.kv.get(ENV_FP_CHANGED_KEY) || 'null'); } catch { changedAt = null; }
    if (started !== fp) {
      let busy = this.container.running && Number(this.inflightRequests || 0) > 0;
      if (!busy && this.container.running && started !== null) {
        // when this fingerprint was first seen: the deferral is counted from there
        if (!changedAt || changedAt.fp !== fp) {
          changedAt = { fp, at: Date.now() };
          try { this.ctx.storage.kv.put(ENV_FP_CHANGED_KEY, JSON.stringify(changedAt)); } catch { /* ignore */ }
        }
        if (Date.now() - changedAt.at < MAX_RESTART_DEFER_MS) busy = await this.backgroundBusy();
      }
      if (!busy) {
        if (this.container.running) {
          await this.destroy();
          for (let i = 0; i < 50 && this.container.running; i++) await new Promise((r) => setTimeout(r, 100));
        }
        try { this.ctx.storage.kv.put(ENV_FP_KEY, fp); this.ctx.storage.kv.delete(ENV_FP_CHANGED_KEY); } catch { /* ignore */ }
      }
    }
    return super.fetch(request);
  }

  // sleepAfter counts proxied requests only: an import running with no browser attached would be put to sleep after
  // 15 minutes. Stay up while the server says it is busy (an import ends within its 20-minute budget).
  async onActivityExpired() {
    if (this.container.running && await this.backgroundBusy(true)) { this.renewActivityTimeout(); return; }
    return super.onActivityExpired();
  }

  /**
   * GET /api/internal/busy straight to the running container's port (no wake-up, not counted as a request), with the
   * header secret derived from KNOWBOT_ADMIN_TOKEN. Answers are cached for BUSY_CACHE_MS. Anything but a clear
   * {busy:true} (no admin token, an older image without the endpoint, a timeout) counts as not busy: never block a deploy.
   */
  async backgroundBusy(fresh = false) {
    const token = this.envVars.KNOWBOT_ADMIN_TOKEN;
    if (!token || !this.container.running) return false;
    if (!fresh && this.busyCache && Date.now() - this.busyCache.at < BUSY_CACHE_MS) return this.busyCache.busy;
    let busy = false;
    try {
      const res = await this.container.getTcpPort(this.defaultPort).fetch('http://container/api/internal/busy', {
        headers: { [INTERNAL_HEADER]: await internalSecret(token) }, signal: AbortSignal.timeout(3000) });
      if (res.ok) busy = (await res.json())?.busy === true;
    } catch { busy = false; }
    this.busyCache = { at: Date.now(), busy };
    return busy;
  }
}

const pick = (env, names) => Object.fromEntries(names.filter((n) => env[n]).map((n) => [n, String(env[n])]));

const ENV_FP_KEY = 'knowbot-env-fingerprint';
const ENV_FP_CHANGED_KEY = 'knowbot-env-fingerprint-changed';
const MAX_RESTART_DEFER_MS = 30 * 60 * 1000; // a busy container is restarted for a new deploy within 30 minutes anyway
const BUSY_CACHE_MS = 15000;
// Shared with server/server.mjs (INTERNAL_HEADER, internalSecret): HMAC-SHA256(KNOWBOT_ADMIN_TOKEN, label), hex.
const INTERNAL_HEADER = 'x-knowbot-internal';
async function internalSecret(token) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(token)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('knowbot-internal-v1')));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function fingerprint(vars) {
  const data = new TextEncoder().encode(JSON.stringify(Object.entries(vars || {}).sort()));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...hash.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization, x-filename, x-knowbot-preview', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS' };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/' || url.pathname === '/healthz') {
      return Response.json({ service: 'knowbot-api', ok: true, site: env.SITE_URL || 'https://knowbot.knowdrive.ai' }, { headers: CORS });
    }
    if (!url.pathname.startsWith('/api/')) return new Response('not found', { status: 404, headers: CORS });
    // internal endpoints (GET /api/internal/busy) are for this Worker only, never proxied from the internet
    if (url.pathname.startsWith('/api/internal/')) return new Response('not found', { status: 404, headers: CORS });
    // WebSocket upgrades: only the phone channel's Twilio Media Streams path and the web voice assistant's socket go to the
    // container (the Container class proxies the socket both ways); any other upgrade is refused here.
    const upgrade = (request.headers.get('upgrade') || '').toLowerCase() === 'websocket';
    if (upgrade && !/^\/api\/v1\/(?:channels\/[^/]+\/voice\/media|bots\/[^/]+\/voice\/live)\/?$/.test(url.pathname)) return new Response('not found', { status: 404 });
    // One instance: sessions, the dashboard event feed and SSE all live in the same Node process.
    const box = getContainer(env.KNOWBOT, 'main');
    // Shopify webhooks: signature checked and answered here at once, then handed to the container in the background
    // (cloudflare/shopify-webhook.js): Shopify allows 5 s, a sleeping container takes 10-20 s to wake
    const hook = await shopifyWebhook(request, env, ctx, (req) => {
      const h = new Headers(req.headers);
      h.set('x-forwarded-for', request.headers.get('cf-connecting-ip') || '0.0.0.0');
      h.set('x-forwarded-proto', url.protocol.replace(':', ''));
      return box.fetch(new Request(req, { headers: h }));
    });
    if (hook) return hook;
    const headers = new Headers(request.headers);
    // The server only trusts X-Forwarded-For behind a proxy (KNOWBOT_TRUST_PROXY=1): set it, never append.
    headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') || '0.0.0.0');
    // Twilio signs the https URL it called and media streams must be wss: tell the server the public scheme.
    headers.set('x-forwarded-proto', url.protocol.replace(':', ''));
    try {
      // a deploy or a cold start: Cloudflare's "no container yet" answers are retried for up to 25 s (cloudflare/retry.js)
      if (replayable(request)) {
        const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.arrayBuffer();
        return await withContainerRetry((r) => box.fetch(r), () => new Request(request.url, { method: request.method, headers, body, redirect: 'manual' }),
          { retryThrows: request.method === 'GET' || request.method === 'HEAD' });
      }
      return await box.fetch(new Request(request, { headers }));
    } catch (e) {
      if (upgrade) return new Response('KnowBot is waking up, try again in a few seconds', { status: 503, headers: { 'retry-after': '5' } });
      return Response.json({ error: { status: 503, message: `KnowBot is waking up, try again in a few seconds (${e.message || e})` } }, { status: 503, headers: { ...CORS, 'retry-after': '5' } });
    }
  },
};
