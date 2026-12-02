import { chromium } from 'playwright';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 1 });
await p.goto('file://' + process.argv[2]); await p.waitForTimeout(300);
await p.screenshot({ path: process.argv[3] }); await b.close();
