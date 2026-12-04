# KnowBot for Shopify: App Store listing kit

Fill the Partner Dashboard listing form from this page. Plain words; no prices outside the Pricing section, no
statistics, no superlatives, no links in the text (App Store requirements 4.2-4.4).

## Rules this copy follows

No statistics or numbers as claims, no "best", "first" or "only", no testimonials, no app pricing outside Pricing
details, no links in text, no Shopify logo in images, the subtitle is not repeated in images (the feature image headline differs from it) (App Store requirements
4.1 to 4.4). Character counts below were checked.

## Name and card

The full product name is **KnowBot: by KnowDrive.ai - AI Product Answers you can Trust and Control.** Shopify caps the
app name at 30 characters, so the name carries the brand and the card subtitle carries the promise.

| Field | Text | Chars |
|---|---|---|
| App name (contains the Dev Dashboard name "KnowBot", 4.1.1) | KnowBot: by KnowDrive.ai | 24 / 30 |
| App card subtitle | AI product answers you can trust and control, from your store | 61 / 62 |
| App icon | `listing/assets/app-icon-1200.png`: the official KnowDrive mark (from knowdrive.ai) on KnowDrive purple #4b3fc4, 1200 x 1200, no text, no price | |

## App introduction (100)

Shoppers ask in their own words. KnowBot answers from your store and links to the right product.

(96 characters)

## App details (500)

KnowBot learns your store straight from Shopify: every product with its variants, prices and stock, plus collections,
pages, blog posts and policies. Shoppers ask in plain words and get a short answer, product cards and a link to each
source. When your store doesn't cover a question, KnowBot says so and drafts an answer for you to approve. It trains on
your visitors' questions too, collecting the ones it missed so you can fill each gap. It stays private until your
store opens.

(481 characters)

## Feature list (80 each)

1. Answers come only from your products, pages and policies, with sources (70)
2. Product cards with photo, price and stock, linked straight to the page (70)
3. Checks your bot against common shopper questions; you approve every fix (71)
4. Chat, voice and homepage search, switched on from your theme editor (67)
5. See which chats lead to orders, counted for you at checkout (59)

## Search terms (5, one idea each)

ai chatbot · product questions · shopping assistant · faq · live chat

## Categories and requirements

- Primary category: Customer support > Chat. Secondary: Selling products > Product discovery (pick the closest tags
  the form offers; tags must describe what the app does, 4.3.5).
- Sales channel: "Merchant must have online store" (the chat is an Online Store theme app embed, 4.3.1).
- Languages: English (the app's UI is English only, 4.3.2).
- Integrations: none to list (KnowBot's own Studio and KnowDrive are not third-party integrations, and 4.4 asks
  listings not to promote the developer's other services).

## Feature media and screenshots (1600 x 900)

Made from the real app by `listing/make-images.mjs` (alt text in `listing/alt-text.json`):

| # | Image | Headline on the image |
|---|---|---|
| Feature | The store chat answering a product question, cards first | Your store, answering every shopper. |
| 1 | Cards, a short list and numbered sources | Answers from your store, with proof. |
| 2 | An honest "not in our files" next to a real answer | When it doesn't know, it says so. |
| 3 | What KnowBot found in the store, or learning live | Learns your whole catalog from Shopify. |
| 4 | The questions check: a draft with a blank to fill | Find the gaps. You approve every fix. |
| 5 | Go live on your store | Live on your store from the theme editor. |
| 6 | Homepage search and voice on the storefront | Chat, voice and search on your storefront. |
| 7 | Orders after a chat in Stats & Leads | See which chats lead to orders. |

Retake 3 to 5 on the development store before submitting, so the listing shows a real catalog.

## Feature video (2 to 3 minutes, promotional, screencast at most a quarter of it)

1. **0:00 The problem.** A shopper on a phone, late at night, with a question: "Will this fit my kid?" No one answers;
   the tab closes. Line: "Every unanswered question is a sale walking out."
2. **0:20 The turn.** The same shopper asks the KnowBot bubble. Product cards appear first, then a short answer with
   numbered sources. Line: "KnowBot answers from your store. Nothing made up."
3. **0:50 Honest by design.** Ask something the store doesn't cover. "Looks like we don't have that in our files."
   Line: "When it doesn't know, it says so."
4. **1:10 Set up.** Install, Build your bot, watch it learn the catalog, open the theme editor, switch on Chat and
   search. (Screencast, kept short.)
5. **1:40 You stay in charge.** The questions check finds gaps; the merchant fills a blank and approves. Line: "Your
   words, your approval, every time."
6. **2:10 The payoff.** A chat click becomes an order in Stats & Leads. Line: "See which answers sell."
7. **2:30 Close.** Logo, "KnowBot. Your store, answering every shopper." No prices, no numbers as claims.

## Pricing (Pricing details section only)

Billed through Shopify (Shopify App Pricing), one plan:

- **KnowBot: $649 per month, or $6,490 per year. 30-day free trial.**
- Includes the chat, voice and homepage search on your store, sale tracking, the questions check, and KnowBot Studio.
- **KnowBot + Phone: $649 per month, no free trial, plus usage:** your own phone number $11.38 a month, calls
  $0.0102 a minute, texts $0.01 per segment. Calls and texts stop at a monthly limit you set (default $50).
  Choose it any time to skip the free trial and add a number. Monthly only.

The app home shows the same offer before a plan is chosen, and the price Shopify bills after (read from the shop's
subscription). `KNOWBOT_SHOPIFY_PLAN` on the API overrides the offer if the plan changes.

## Required URLs

| Field | URL |
|---|---|
| Privacy policy | https://knowbot.knowdrive.ai/privacy/ (published: `knowbot/privacy/index.html`) |
| Support (help and contact) | https://knowbot.knowdrive.ai/support/ (published: `knowbot/support/index.html`) |
| FAQ | https://knowbot.knowdrive.ai/support/#faq |
| Support email | hello@knowdrive.ai |
| App URL | https://agent.knowbot.app/api/shopify/app (set by `shopify.app.toml`) |

The app home's "Need help? Support · Privacy" links point at the two pages by default (`server/shopify.mjs`
`SUPPORT_URL` / `PRIVACY_URL`); `KNOWBOT_SHOPIFY_SUPPORT_URL` and `KNOWBOT_SHOPIFY_PRIVACY_URL` override them.

The privacy policy says what KnowBot stores for a store (the shop's domain and name, the sealed, expiring access token,
the plan's status, the app's metafields, the questions check and its history, the bot and its files in the merchant's
KnowDrive account after launch, leads visitors choose to give, clicks and attributed orders: order id, total, currency,
item names), that the pixel collects no buyer name, email, phone or address, how long things are kept (leads, clicks
and sales 90 days by default), and how customers/data_request, customers/redact and shop/redact are handled. Keep it in
step with the code when any of these change.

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
| 1.2.1 Phone numbers billed by Shopify | A Shopify merchant's number, calls and texts are usage on the KnowBot + Phone plan (App Events API); the Studio refuses its own checkout for them (`billed_by_shopify`). |
| 1.2.3 Change plans without support | "Manage plan" in the app and "Manage billing" in the Studio open Shopify's plan page. |
| 2.1.x No UI errors, operable UI | Plain page, keyboard accessible, axe clean in light and dark, phone width (smoke). |
| 2.2.2 Embedded experience | The app home is embedded; the Studio opens in a new tab for building (to check with review: see the report). |
| 2.2.3 Latest App Bridge, loaded first | `app-bridge.js` from cdn.shopify.com is the first script in `web/app.html`. |
| 2.3.1-2.3.4 Install only from Shopify, auth at once, reinstall | Shopify-managed installation (scopes in the TOML) and token exchange on the first open; no myshopify URL is asked for, in the app or in KnowBot Studio (once the app is listed, Studio's Shopify card links only to the App Store listing). |
| 3.1.1 TLS | agent.knowbot.app is served by Cloudflare over HTTPS. |
| 3.1.2 Expiring offline tokens | Token exchange with `expiring=1`; refreshed before expiry (`server/shopify.mjs`). |
| 3.2 Minimal scopes | `write_pixels`, `read_customer_events` (the pixel), and `read_products`, `read_content`, `read_legal_policies`: read-only access to the published products, collections, pages, blog posts and policies the bot learns from (the storefront password does not block it). |
| Iframe protection | `Content-Security-Policy: frame-ancestors https://<shop> https://admin.shopify.com` on the app page. |
| Mandatory compliance webhooks, 401 on a bad HMAC | Declared in the TOML; HMAC-verified (`server/test/shopify.test.mjs`). |
| 5.1.1 Themes only through theme app extensions | The app adds the chat only through the `knowbot-embed` app embed; it never edits theme code. Once the app is listed, KnowBot Studio offers Shopify stores only the app (no "by hand" theme code or custom pixel to paste); sale tracking is the app's own web pixel. |
| 5.1.2 No errors in the theme editor | The embed prints nothing until a bot is linked; every value is escaped (`shopify-extensions.test.mjs`). |
| 5.1.3 Onboarding for app embeds, deep link | The app home and the Studio card link to the theme editor with `activateAppId`. |
| 5.1.5 Customer data back in Shopify admin | The app home shows Stats & Leads in the admin: every lead a visitor gives the chat (email or phone, the question, the channel), the question history, clicks and orders after a click, with CSV downloads. It is the same report as KnowBot Studio's. No customer data is read from Shopify (protected customer data: not requested). |
| 4.1-4.4 Listing | This page: no prices outside Pricing, no stats, unique screenshots of the real UI. |
| 4.5.3-4.5.6 Review preparation | Screencast, test logins without 2FA, emergency contact (SETUP.md step 1). |
