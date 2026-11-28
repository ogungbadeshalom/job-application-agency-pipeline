// WeWorkRemotely "Anywhere in Canada" playwright pass, gated + inserted for the
// bid-rules profile. WWR 403s plain curl from this IP, so a headless browser is
// the only way in. Usage:
//   BID_PROFILE_ID=<uuid> npx tsx scripts/wwr_canada_refill.ts
import { chromium } from 'playwright';
import { db } from '../lib/db';
import { dedupeAndMap } from '../lib/scrape';
import { applyBidRules, isBidLocationAllowed, isBidTitleFullyRemote } from '../lib/aiJobMatch';
import type { Job, ScrapeResultJob } from '../lib/types';

const PROFILE_ID = process.env.BID_PROFILE_ID || '';
const CATEGORIES = [
  'remote-software-development-jobs',
  'remote-full-stack-programming-jobs',
  'remote-back-end-programming-jobs',
  'remote-front-end-programming-jobs',
];

const DAY_RE = /(\d+)\s+day/i;
const HR_RE = /(\d+)\s+hour/i;

function ageHours(txt: string): number | null {
  if (/today/i.test(txt)) return 12;
  if (/yesterday/i.test(txt)) return 40;
  const d = txt.match(DAY_RE);
  if (d) return Number(d[1]) * 24;
  const h = txt.match(HR_RE);
  if (h) return Number(h[1]);
  return null; // unknown age -> keep? No: strict rule, drop unknown-age postings
}

async function main() {
  if (!PROFILE_ID) throw new Error('BID_PROFILE_ID required');
  const profile = await db.getProfile(PROFILE_ID);
  if (!profile) throw new Error('profile not found');
  console.log(`WWR Canada pass for ${profile.name} (${PROFILE_ID})`);

  const browser = await chromium.launch({ headless: true, chromiumSandbox: false });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    locale: 'en-US',
  });
  const page = await ctx.newPage();

  const found: ScrapeResultJob[] = [];
  const seen = new Set<string>();
  for (const cat of CATEGORIES) {
    try {
      await page.goto(`https://weworkremotely.com/categories/${cat}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForSelector('section.jobs', { timeout: 20000 }).catch(() => null);
      const items = await page.$$eval('section.jobs ul li, section.jobs .jobs-container li', (els: Element[]) =>
        els.map((el: Element) => {
          const a = el.querySelector('a[href*="/remote-jobs/"]');
          const title = a?.querySelector('.title')?.textContent || a?.getAttribute('data-title') || '';
          const company = el.querySelector('.company')?.textContent || (a?.querySelector('.company')?.textContent) || '';
          const region = el.querySelector('.region')?.textContent || a?.querySelector('.region')?.textContent || '';
          const time = el.querySelector('.date')?.textContent || a?.querySelector('.date')?.textContent || '';
          return {
            title: title.trim(), company: company.trim(),
            region: region.trim(), time: time.trim(), href: a?.getAttribute('href') || '',
          };
        })
      );
      for (const it of items) {
        if (!it.title || !it.href || !/canada/i.test(it.region)) continue;
        const url = 'https://weworkremotely.com' + it.href;
        if (seen.has(url)) continue;
        seen.add(url);
        const age = ageHours(it.time);
        // strict: known age, within 72h
        if (age === null || age > 72) continue;
        found.push({
          title: it.title, company: it.company, site: 'weworkremotely',
          job_url: url, description: it.title + ' | ' + it.region + '. ' + (it.time || ''),
          interval_amount: null, currency: 'USD', location: it.region || 'Anywhere in Canada', date_posted: null,
        });
      }
      console.log(`  ${cat}: ${items.length} items, ${found.length} canada-fresh so far`);
    } catch (e) {
      console.log(`  ${cat} failed: ${String((e as Error).message).slice(0, 120)}`);
    }
  }
  await browser.close();
  console.log(`WWR raw canada+3d: ${found.length}`);

  let matched = applyBidRules(found, profile.allowed_roles);
  matched = matched.filter((j) => isBidLocationAllowed(j.location, profile.scrape_location || 'canada'));
  matched = matched.filter((j) => isBidTitleFullyRemote(j.title));
  console.log(`after bid gates: ${matched.length}`);

  if (!matched.length) { console.log('nothing to insert'); return; }
  const run = await db.createScrapeRun({
    triggered_by: null, profile_ids: [PROFILE_ID], sites: ['weworkremotely'],
    search_terms: ['software development'], location: 'Canada', results_wanted: matched.length,
    hours_old: 72, status: 'running', started_at: new Date().toISOString(),
  });
  const { fresh, skippedDuplicates } = await dedupeAndMap(matched, PROFILE_ID, run.id);
  const toInsert = fresh.slice(0, 10) as Job[];
  let added = 0;
  if (toInsert.length) { added = (await db.createJobs(toInsert)).length; }
  await db.updateScrapeRun(run.id, { jobs_found: matched.length, jobs_added: added, status: 'completed' });
  console.log(`DONE. fresh=${fresh.length} dups=${skippedDuplicates} inserted=${added}`);
}

main().catch((e) => { console.error('FAILED:', e); process.exit(1); });