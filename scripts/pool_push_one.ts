/**
 * Hourly pool-push for ONE profile (run by cron_pool_push.sh).
 * Same pipeline as /api/pool-refill but no session needed: reads both pools
 * (paginated), runs the profile's allowed_roles + remote-title gates, dedupes
 * (URL + company/title), inserts, records a scrape_run. Auto-tailor runs in
 * the background.
 */
import { db } from '../db/repo';
import { dedupeAndMap } from '../lib/scrape';
import { applyBidRules, isBidTitleFullyRemote } from '../lib/aiJobMatch';
import type { ScrapeResultJob, Job } from '../lib/types';

const POOLS = ['http://127.0.0.1:3115/pool/fresh', 'http://127.0.0.1:3120/pool/fresh'];
const FRESH_DAYS = 10;
const PER_POOL_LIMIT = 400;
const INSERT_CAP = 60;
const PROFILE = process.env.PROFILE_ID || '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readPool(endpoint: string): Promise<ScrapeResultJob[]> {
  const out: ScrapeResultJob[] = [];
  let offset = 0;
  const PAGE = 200;
  for (;;) {
    const url = `${endpoint}?days=${FRESH_DAYS}&limit=${PAGE}&offset=${offset}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`${endpoint} -> ${res.status}`);
    const body = (await res.json()) as { jobs?: any[] };
    const jobs = body.jobs ?? [];
    if (!jobs.length) break;
    for (const r of jobs) {
      const clean = (s: unknown) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      const title = clean(r.title);
      const company = clean(r.company);
      if (!title || !company) continue;
      if (/[<>]/.test(title + company + clean(r.location)) ||
        /&(amp|lt|gt|quot|#\d+);/i.test(title + company) ||
        /^\s*(headquarters|remote)/i.test(company) ||
        /\bwas\s+b\b/i.test(company)) continue;
      out.push({ title, company, site: String(r.source || 'pool'), job_url: String(r.url || ''),
        location: clean(r.location), description: String(r.description || '').slice(0, 3000),
        date_posted: new Date(Number(r.first_seen || Date.now())).toISOString(),
        interval_amount: null, currency: 'USD' } as ScrapeResultJob);
    }
    offset += jobs.length;
    if (jobs.length < PAGE || out.length >= PER_POOL_LIMIT) break;
    await sleep(150);
  }
  return out;
}

async function main() {
  if (!PROFILE) { console.log('no PROFILE_ID'); process.exit(0); }
  const profile = await db.getProfile(PROFILE);
  if (!profile) { console.log('profile not found'); process.exit(0); }
  const roles = (profile.allowed_roles as string[] | null) ?? [];
  if (!roles.length) { console.log('no allowed roles — skipping'); process.exit(0); }

  const raw = await Promise.allSettled(POOLS.map(readPool));
  const seen = new Set<string>();
  const poolJobs: ScrapeResultJob[] = [];
  for (const r of raw) {
    if (r.status !== 'fulfilled') continue;
    for (const j of r.value) {
      const u = String(j.job_url || '').trim();
      if (u && seen.has(u)) continue;
      if (u) seen.add(u);
      poolJobs.push(j);
    }
  }
  console.log(`pool rows: ${poolJobs.length}`);
  if (!poolJobs.length) { console.log('no pool rows'); process.exit(0); }

  let matched = applyBidRules(poolJobs, roles);
  matched = matched.filter((j) => isBidTitleFullyRemote(j.title || ''));
  console.log(`pass gates: ${matched.length}`);

  const run = await db.createScrapeRun({
    triggered_by: null,
    profile_ids: [PROFILE],
    sites: ['jobpond', 'jobriver'],
    search_terms: roles,
    location: 'Remote',
    results_wanted: INSERT_CAP,
    hours_old: FRESH_DAYS * 24,
    status: 'running',
    started_at: new Date().toISOString(),
  });

  const { fresh } = await dedupeAndMap(matched, PROFILE, run.id);
  const batch = fresh.slice(0, INSERT_CAP);
  let added = 0;
  if (batch.length) {
    added = (await db.createJobs(batch as Job[])).length;
  }
  // background auto-tailor; the nightly pass re-attempts any misses.
  db.autoTailorSavedJobs([PROFILE]).then(
    (n) => console.log(`autoTailor background: ${n}`),
    (e) => console.warn('autoTailor failed:', e instanceof Error ? e.message : e)
  );
  await db.updateScrapeRun(run.id, { status: 'completed', jobs_found: matched.length, jobs_added: added, completed_at: new Date().toISOString() });
  console.log(`ADDED ${added} for ${PROFILE}`);
}
main().catch((e) => { console.error('FATAL', String(e).slice(0, 300)); process.exit(1); });