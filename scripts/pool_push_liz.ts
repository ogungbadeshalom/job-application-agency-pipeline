/**
 * One-off: push pool jobs into ONE profile's queue (Liz's client), using the
 * corrected reader from pool_push_all (single big requests, no offset paging).
 * Same gates: allowed_roles + fully-remote title. Inserts + auto-tailor.
 */
import { db } from '../db/repo';
import { dedupeAndMap } from '../lib/scrape';
import { applyBidRules, isBidTitleFullyRemote } from '../lib/aiJobMatch';
import type { ScrapeResultJob, Job } from '../lib/types';

const PROFILE = process.env.PROFILE_ID || '';
const FRESH_DAYS = 10;
const RIVER_LIMIT = 2000;
const POND_LIMIT = 200;
const INSERT_CAP = 60;

async function readPool(endpoint: string, limit: number): Promise<ScrapeResultJob[]> {
  const url = `${endpoint}?days=${FRESH_DAYS}&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${endpoint} -> ${res.status}`);
  const body = (await res.json()) as { jobs?: any[] };
  const jobs = body.jobs ?? [];
  const out: ScrapeResultJob[] = [];
  for (const r of jobs) {
    const clean = (s: unknown) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const title = clean(r.title);
    const company = clean(r.company);
    const url0 = String(r.url || '').trim();
    if (!title || !company || !url0) continue;
    if (/[<>]/.test(title + company + clean(r.location)) ||
      /&(amp|lt|gt|quot|#\d+);/i.test(title + company) ||
      /^\s*(headquarters|remote)/i.test(company) ||
      /\bwas\s+b\b/i.test(company)) continue;
    out.push({ title, company, site: String(r.source || 'pool'), job_url: url0,
      location: clean(r.location), description: String(r.description || '').slice(0, 3000),
      date_posted: new Date(Number(r.first_seen || Date.now())).toISOString(),
      interval_amount: null, currency: 'USD' } as ScrapeResultJob);
  }
  return out;
}

async function main() {
  const profile = await db.getProfile(PROFILE);
  if (!profile) { console.log('profile not found'); process.exit(0); }
  const roles = (profile.allowed_roles as string[] | null) ?? [];
  if (!roles.length) { console.log('no allowed roles'); process.exit(0); }

  const raw = await Promise.allSettled([
    ['http://127.0.0.1:3115/pool/fresh', RIVER_LIMIT] as const,
    ['http://127.0.0.1:3120/pool/fresh', POND_LIMIT] as const,
  ].map(([url, limit]) => readPool(url, limit)));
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

  let matched = applyBidRules(poolJobs, roles);
  matched = matched.filter((j) => isBidTitleFullyRemote(j.title || ''));
  console.log(`after gates: ${matched.length}`);

  const run = await db.createScrapeRun({
    triggered_by: null, profile_ids: [PROFILE], sites: ['jobpond', 'jobriver'],
    search_terms: roles, location: 'Remote', results_wanted: INSERT_CAP,
    hours_old: FRESH_DAYS * 24, status: 'running', started_at: new Date().toISOString(),
  });
  const { fresh } = await dedupeAndMap(matched, PROFILE, run.id);
  const batch = fresh.slice(0, INSERT_CAP);
  let added = 0;
  if (batch.length) added = (await db.createJobs(batch as Job[])).length;
  db.autoTailorSavedJobs([PROFILE]).then(
    (n) => console.log(`autoTailor background: ${n}`),
    (e) => console.warn(`autoTailor failed: ${e instanceof Error ? e.message : e}`)
  );
  await db.updateScrapeRun(run.id, { status: 'completed', jobs_found: matched.length, jobs_added: added, completed_at: new Date().toISOString() });
  console.log(`ADDED ${added} for ${PROFILE}`);
}
main().catch((e) => { console.error('FATAL', String(e).slice(0, 300)); process.exit(1); });