// KnowBot web pixel: on checkout_completed, report an order that followed a click in a KnowBot answer.
// Docs: https://shopify.dev/docs/apps/build/marketing/build-web-pixels
//       https://shopify.dev/docs/api/web-pixels-api (analytics, browser, settings)
// The logic is in ./logic.js (pure, unit-tested by server/test/shopify-extensions.test.mjs).
import { register } from '@shopify/web-pixels-extension';
import { saleReport } from './logic.js';

register(({ analytics, browser, settings }) => {
  analytics.subscribe('checkout_completed', async (event) => {
    try {
      const r = await saleReport(event, { settings, storage: browser && browser.localStorage });
      if (r) await fetch(r.url, { method: 'POST', keepalive: true, body: JSON.stringify(r.body) });
    } catch (e) { /* sale tracking never breaks the checkout */ }
  });
});
