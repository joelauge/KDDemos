# KnowBot for Shopify: App Store listing kit

Fill the Partner Dashboard listing form from this page. Plain words; no prices outside the Pricing section, no
statistics, no superlatives, no links in the text (App Store requirements 4.2-4.4).

## Name and card

- **App name:** KnowBot (the same name in the Dev Dashboard and the listing, 4.1.1)
- **App card subtitle (tagline):** A store chat that answers only from your own products, pages and policies.
- **App icon:** the KnowBot mark on a plain background, 1200 x 1200, no text, no price, no Shopify logo.

## Description

KnowBot reads your store's products, pages and policies and turns them into a chat for your storefront. Shoppers ask
in their own words and get answers that quote your own pages, with links to the products. When your files don't
cover a question, KnowBot says so instead of guessing.

Install the app, choose a plan, and press Build your bot. Turn on the KnowBot embed in your theme editor and the chat
appears on your store. Orders that follow a chat are counted for you, so you can see which answers lead to sales.

Your bot's files stay in your own KnowDrive account, where only you control them.

## Key benefits

1. **Answers from your store only.** Every answer comes from your products, pages and policies, and shows where.
2. **Product links that sell.** Answers link straight to the right product, and orders after a chat are counted.
3. **Set up in minutes.** Build your bot from your store, then switch the chat on in your theme editor.

## Pricing (Pricing details section only)

- Billed through Shopify (Shopify App Pricing). Plan name and price: **TBD by the owner** (higher than the Studio's
  own plan). Free trial: **TBD**.
- Text placeholder: "<Plan name>: <price> per month. Includes the chat, voice and homepage search on your store, sale
  tracking, and the KnowBot Studio. <N>-day free trial."

## Required URLs

| Field | URL (placeholder: the owner publishes these pages) |
|---|---|
| Privacy policy | https://knowbot.knowdrive.ai/privacy/ (to publish; also set `KNOWBOT_SHOPIFY_PRIVACY_URL`) |
| Support (help and contact) | https://knowbot.knowdrive.ai/support/ (to publish; also `KNOWBOT_SHOPIFY_SUPPORT_URL`) |
| FAQ | https://knowbot.knowdrive.ai/support/#faq (to publish) |
| Support email | a monitored address, for example support@knowbot.app (to decide) |
| App URL | https://agent.knowbot.app/api/shopify/app (set by `shopify.app.toml`) |

The privacy policy must say: what KnowBot stores for a store (the shop's domain and name, sealed access tokens, the
bot and its files in the merchant's KnowDrive account, leads visitors choose to give, clicks and attributed orders:
order id, total, currency, item names), that no buyer name, email or address is collected by the pixel, how long it
is kept (leads 90 days by default), and how customers/redact, customers/data_request and shop/redact are handled.

## Screenshots (1600 x 900, the real app UI, no browser frames, each one different)

1. The app home with "Build your bot".
2. The app home after building: plan, bot, chat on your store, sale tracking.
3. The storefront with the KnowBot chat open, answering a product question with a product card.
4. The theme editor's App embeds panel with KnowBot switched on.
5. KnowBot Studio, Set up, the Shopify card all Done.
6. Stats & Leads: clicks and orders after a chat.

The repo's smoke (`npm run shopify:smoke`) produces reference shots of 1, 2 and 5 against the fakes; retake them on
the development store for the listing.

## Demo store and review notes

- A development store with the app installed on a test plan, products imported, the embed on, and one test order
  after a chat click.
- Screencast (English): install, the plan page, Build your bot, the Studio opening, the KnowDrive sign-in and store
  choice, the theme editor deep link, the chat on the storefront, a test order showing in Stats & Leads, uninstall.
- Testing instructions with a KnowDrive test login that has no 2FA (4.5.4, 4.5.5).

## Review checklist (how the app meets each requirement)

| Requirement | How KnowBot meets it |
|---|---|
| 1.1.1 Session tokens; works without third-party cookies or local storage | The app home asks App Bridge for an ID token on every call (`web/app.js`); nothing is stored in the browser. |
| 1.2.1 Billing through Shopify | Shopify App Pricing; no off-platform charge for App Store merchants (a Shopify-billed bot never sees our checkout). |
| 1.2.2 Billing works, re-approval on reinstall | The plan is read from the Partner API on each open and hourly; after a reinstall the record is reset and the plan page opens again. |
| 1.2.3 Change plans without support | "Manage plan" in the app and "Manage billing" in the Studio open Shopify's plan page. |
| 2.1.x No UI errors, operable UI | Plain page, keyboard accessible, axe clean in light and dark, phone width (smoke). |
| 2.2.2 Embedded experience | The app home is embedded; the Studio opens in a new tab for building (to check with review: see the report). |
| 2.2.3 Latest App Bridge, loaded first | `app-bridge.js` from cdn.shopify.com is the first script in `web/app.html`. |
| 2.3.1-2.3.4 Install only from Shopify, auth at once, reinstall | Shopify-managed installation (scopes in the TOML) and token exchange on the first open; no myshopify URL is asked for. |
| 3.1.1 TLS | agent.knowbot.app is served by Cloudflare over HTTPS. |
| 3.1.2 Expiring offline tokens | Token exchange with `expiring=1`; refreshed before expiry (`server/shopify.mjs`). |
| 3.2 Minimal scopes | `write_pixels`, `read_customer_events` (the pixel), and `read_products`, `read_content`, `read_legal_policies`, used only to count the store's products, collections, pages, blog posts and policies before the import, so the merchant picks what the bot learns. The pages themselves are read from the public storefront. |
| Iframe protection | `Content-Security-Policy: frame-ancestors https://<shop> https://admin.shopify.com` on the app page. |
| Mandatory compliance webhooks, 401 on a bad HMAC | Declared in the TOML; HMAC-verified (`server/test/shopify.test.mjs`). |
| 5.1.1 Themes only through theme app extensions | The app adds the chat only through the `knowbot-embed` app embed; it never edits theme code. |
| 5.1.2 No errors in the theme editor | The embed prints nothing until a bot is linked; every value is escaped (`shopify-extensions.test.mjs`). |
| 5.1.3 Onboarding for app embeds, deep link | The app home and the Studio card link to the theme editor with `activateAppId`. |
| 5.1.5 Customer data back in Shopify admin | KnowBot collects no customer data from the Online Store checkout; leads a visitor types in the chat stay in the merchant's KnowBot Stats & Leads (review may ask; see the report). |
| 4.1-4.4 Listing | This page: no prices outside Pricing, no stats, unique screenshots of the real UI. |
| 4.5.3-4.5.6 Review preparation | Screencast, test logins without 2FA, emergency contact (SETUP.md step 1). |
