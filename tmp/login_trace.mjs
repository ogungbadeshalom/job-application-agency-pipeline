import { chromium } from 'playwright';
const BASE = process.env.LOGIN_BASE || 'https://pitchr.com.ng';
const EMAIL = process.env.LOGIN_EMAIL;
const PASS = process.env.LOGIN_PASS;
const b = await chromium.launch({ headless: true, chromiumSandbox: false });
const ctx = await b.newContext();
const page = await ctx.newPage();
page.on('response', (r) => { if (r.url().includes('/api/auth') || r.status() >= 300) console.log(`  RESP ${r.status()} ${r.url().slice(0, 90)} -> ${r.headers()['location'] || ''}`); });
await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(1000);
await page.locator('input[type="email"]').fill(EMAIL);
await page.locator('input[type="password"]').fill(PASS);
await page.locator('button[type="submit"]').first().click();
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(700);
  console.log(`  t=${i * 700}ms url=${page.url()} | bodySnippet=${(await page.locator('body').innerText().catch(() => '')).slice(0, 60).replace(/\n/g, ' ')}`);
}
const cookies = await ctx.cookies();
console.log('session cookie:', cookies.find((c) => c.name.includes('session-token'))?.name || 'NONE');
await b.close();
