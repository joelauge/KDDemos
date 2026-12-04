# KnowBot for Shopify: what the owner does, in order

The app's server is the KnowBot API (`server/shopify.mjs`, routes under `https://agent.knowbot.app/api/shopify/`).
This folder holds what Shopify needs on its side: the app config (`shopify.app.toml`), the theme app embed
(`extensions/knowbot-theme`) and the web pixel (`extensions/knowbot-pixel`). Nothing here holds a real id or secret.

1. **Partner account.** Sign up at partners.shopify.com (free). Turn on passkeys or 2FA for everyone who can change the
   app. Add an emergency developer contact (App Store requirement 4.5.6).
2. **Create the app** in the Dev Dashboard (Apps > Create app > "Start from Dev Dashboard"), named **KnowBot**, public
   distribution. Note its **client id** and **client secret**.
3. **Set the secrets in GitHub** (the `github-pages` environment, like the other Worker secrets):
   - `KNOWBOT_SHOPIFY_CLIENT_ID`, `KNOWBOT_SHOPIFY_CLIENT_SECRET`
   - for plan checks: create a Partner API client (Partner Dashboard > Settings > Partner API clients) with the
     **Manage apps** permission, then set `KNOWBOT_SHOPIFY_PARTNER_ORG_ID` (your Partner id, the number in the
     Partner Dashboard URL) and `KNOWBOT_SHOPIFY_PARTNER_TOKEN`.
   - plain vars in `cloudflare/wrangler.jsonc` `vars`: `KNOWBOT_SHOPIFY_APP_GID` (`gid://shopify/App/<app id>`),
     and later `KNOWBOT_SHOPIFY_INSTALL_URL` (step 9). `KNOWBOT_SHOPIFY_SUPPORT_URL` and `KNOWBOT_SHOPIFY_PRIVACY_URL`
     are optional: unset, the app home links https://knowbot.knowdrive.ai/support/ and /privacy/.
   Deploy (the "Deploy KnowBot API to Cloudflare" workflow). Without the two client values the Shopify features stay
   off and the workflow prints a notice.
4. **Restrict API access to the API's IP addresses** in the Dev Dashboard (Shopify requires this for public apps from
   2026-11-20): list the egress addresses the Cloudflare container uses. Check with Cloudflare which addresses those
   are; if they are not fixed, ask Shopify Partner support before submitting.
5. **Automatic deploys (recommended).** Create an app automation token for the KnowBot app (Dev Dashboard > KnowBot >
   Settings > App automation tokens) and save it as the GitHub secret `SHOPIFY_APP_AUTOMATION_TOKEN` on
   Recourse-Software-Inc/knowbot (environment `github-pages`, beside `KNOWBOT_SHOPIFY_CLIENT_ID`). From then on every publish
   (`npm run publish` from a kddemos checkout, `scripts/publish.sh`) that changes `shopify.app.toml` or `extensions/`
   releases a new app version (`.github/workflows/deploy-shopify-app.yml`); "Run workflow" on that workflow deploys by hand.
   The step below is only needed without the token.
6. **Deploy the config and extensions by hand** with Shopify CLI, from this folder, on your own machine:
   ```bash
   npm i -g @shopify/cli@latest
   git clone https://github.com/Recourse-Software-Inc/knowbot.git knowbot-app   # a fresh copy, not an old kddemos checkout
   cd knowbot-app/integrations/shopify-app
   npm install                                    # the extensions' dependencies (@shopify/web-pixels-extension)
   sed -i '' 's/REPLACE_WITH_KNOWBOT_SHOPIFY_CLIENT_ID/<client id>/' shopify.app.toml   # macOS sed; the id is public
   shopify app deploy                             # app config (scopes, URLs, webhooks) + the theme embed + the pixel
   git checkout shopify.app.toml                  # keep the real client id out of git
   ```
   The client id is the app's Client ID in the Dev Dashboard (the same value as `KNOWBOT_SHOPIFY_CLIENT_ID`). Do not use
   `shopify app config link` on an app that already has a released version: it can rewrite this file from the released
   config and drop new scopes. When the deploy says "Could not resolve @shopify/web-pixels-extension", run `npm install`
   in this folder. The theme check's `RemoteAsset` warning is expected (the chat script is served from the KnowBot site).
   After a deploy that adds scopes, open the app in each store and approve the new permissions.
   The embed's handle is `knowbot-embed` (its file name); if Shopify reports another, set `KNOWBOT_SHOPIFY_EMBED_HANDLE`.
7. **Development store.** Dev Dashboard > Dev stores > Create. Install the app from the Dev Dashboard ("Test on dev
   store"), open it in the store's admin, and check: the plan page opens, "Build your bot" makes the bot, the Studio
   opens, the theme editor link switches the embed on, the chat shows on the storefront, a test order after a chat
   click shows in Stats & Leads (sale tracking), and uninstalling pauses the bot.
8. **Plans** (Shopify App Pricing): in the Partner Dashboard, Apps > KnowBot > Distribution > Manage listing >
   Pricing, choose **Shopify App Pricing (managed pricing)** and add the plan(s). The price is higher than the Studio's
   $549/month plan and is not decided yet: put the decided amount here only. Add the free trial days if any. Test with
   the dev store (test charges are free).
   **Phone numbers** (KnowBot numbers billed by Shopify, `server/numbers.mjs`): add a second public plan,
   **KnowBot + Phone**: billing **Monthly** (usage meters cannot go on a yearly plan), the same monthly fee,
   **free trial 0 days** (choosing it is how a merchant skips the trial: Shopify bills no usage during a trial), and
   three usage meters, each **Fixed** pricing with no included units. The handles must match exactly:
   | Meter | Handle | Unit price (today's prices) |
   | - | - | - |
   | Phone number, per month | `phone_number` | $11.38 (KnowBot sends 1 each billing cycle) |
   | Call minutes | `call_minute` | $0.0102 a minute (rounded up per call) |
   | Text segments | `text_segment` | $0.01 a segment, in or out |
   Other handles: set `KNOWBOT_SHOPIFY_METER_NUMBER`, `_MINUTE`, `_TEXT`. The Studio shows the prices it reads from
   the plan. Then in the Dev Dashboard create an API key with the `write_global_api_app_events` scope and set
   `KNOWBOT_SHOPIFY_EVENTS_CLIENT_ID` and `KNOWBOT_SHOPIFY_EVENTS_CLIENT_SECRET` (secrets). Setting them is the switch:
   until they are set, Shopify merchants are never offered a phone number, so create the plan first. Numbers also need the phone provider's `TWILIO_ACCOUNT_SID` and
   `TWILIO_AUTH_TOKEN`; Stripe is not used for Shopify merchants. **Check on the dev store before launch:** start on
   the KnowBot plan's trial, switch to KnowBot + Phone on the plan page, and confirm the Partner API's
   `activeSubscription` shows a `currentBillingCycle` and no `trialEndsAt` (the docs do not say this case outright),
   then add a number and see `phone_number`, `call_minute` and `text_segment` events as **OK** in the Dev Dashboard's
   Logs (Type: App billing event).
9. **Listing.** Fill the listing from `LISTING.md`: name, tagline, description, screenshots, demo video, privacy
   policy, support and FAQ URLs, the review instructions and a test store login without 2FA.
10. **Submit** for review. When the listing is live, set `KNOWBOT_SHOPIFY_INSTALL_URL` to its App Store URL
   (`https://apps.shopify.com/knowbot` or what Shopify gives) and redeploy: the Studio's Shopify card then offers
   "Install the KnowBot app".

Docs: https://shopify.dev/docs/apps/build/cli-for-apps/app-configuration ·
https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing ·
https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing/redirect-plan-selection-page ·
https://shopify.dev/docs/apps/build/security · https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements
