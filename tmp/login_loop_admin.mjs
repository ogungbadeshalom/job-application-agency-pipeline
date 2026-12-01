// Tight loop: login over PLAIN HTTP on localhost:3000 — does the session cookie
// survive? (Hypothesis: __Secure-* cookies are dropped on http, so login never
// sticks on any http-only URL.)
import { chromium } from 'playwright';

const BASE = process.env.LOGIN_BASE || 'http://localhost:3000';
const EMAIL = process.env.LOGIN_EMAIL || 'Liz@jobbidder.com';
const PASS = process.env.LOGIN_PASS || '12345678';

async function run(label) {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: false });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text().slice(0, 160)); });
  page.on('requestfailed', (r) => logs.push('REQFAIL ' + r.url().slice(0, 100)));
  page.on('response', (r) => {
    if (r.url().includes('/api/auth/callback')) {
      const setCookie = r.headers()['set-cookie'] || '';
      logs.push(`CALLBACK ${r.status()} set-cookie: ${setCookie.slice(0, 220)}`);
    }
  });

  try {
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1200);

    // Find the login form fields (email/password) by probing common selectors.
    let emailSel = null;
    for (const s of ['input[type="email"]', 'input[name="email"]', 'input#email']) {
      if (await page.locator(s).count()) { emailSel = s; break; }
    }
    const passSel = await page.locator('input[type="password"]').count() ? 'input[type="password"]' : null;
    const submit = await page.locator('button[type="submit"], button:has-text("Sign in"), button:has-text("Login")').first().count() ? true : false;
    console.log(`[${label}] fields: email=${emailSel} pass=${passSel} submitBtn=${submit} | url=${page.url()}`);
    if (!emailSel || !passSel) {
      console.log(`[${label}] FORM NOT FOUND — page says: ${(await page.locator('body').innerText()).slice(0, 200)}`);
      return;
    }
    await page.locator(emailSel).fill(EMAIL);
    await page.locator(passSel).fill(PASS);
    await page.locator('button[type="submit"]').first().click().catch(() => page.locator('button:has-text("Sign in")').first().click().catch(() => page.locator('button:has-text("Login")').first().click()));
    await page.waitForTimeout(2500);
    const finalUrl = page.url();

    const cookies = await ctx.cookies();
    const sessionCookie = cookies.find((c) => c.name.includes('session-token'));
    console.log(`[${label}] final url: ${finalUrl}`);
    console.log(`[${label}] session cookie: ${sessionCookie ? JSON.stringify({ name: sessionCookie.name, secure: sessionCookie.secure, sameSite: sessionCookie.sameSite, domain: sessionCookie.domain, httpOnly: sessionCookie.httpOnly }) : 'NONE STORED'}`);
    // Follow-up authed request
    const resp = await ctx.request.get(`${BASE}/api/auth/session`, { timeout: 10000 }).then(async (r) => ({ status: r.status(), body: (await r.text()).slice(0, 140) })).catch((e) => ({ status: 'ERR', body: String(e).slice(0, 100) }));
    console.log(`[${label}] /api/auth/session -> status=${resp.status} body=${resp.body}`);
    console.log(`[${label}] page text snippet: ${(await page.locator('body').innerText()).slice(0, 160).replace(/\n/g, ' | ')}`);
    if (logs.length) console.log(`[${label}] network logs:\n` + logs.slice(0, 6).join('\n'));
  } catch (e) {
    console.log(`[${label}] ERROR: ${String(e).slice(0, 200)}`);
  } finally {
    await browser.close();
  }
}

await run('HTTP-BROWSER');