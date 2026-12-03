/**
 * Hourly pool-push for ALL worker-assigned profiles (run by cron_pool_push.sh).
 * Same pipeline as /api/pool-refill: reads both pools (paginated), runs each
 * profile's allowed_roles + remote-title gates, dedupes (URL + company/title),
 * inserts, records a scrape_run per profile. Auto-tailor runs in the background.
 */
import { db } from '../db/repo';
import { dedupeAndMap } from '../lib/scrape';
import { applyBidRules, isBidTitleFullyRemote, isUsRemoteLocation } from '../lib/aiJobMatch';
import type { ScrapeResultJob, Job } from '../lib/types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FRESH_DAYS = 10;
const RIVER_LIMIT = 2000; // JobRiver serves any limit (no clamp)
const POND_LIMIT = 200; // JobPond hard-clamps at 200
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
    const url = String(r.url || '').trim();
    // URL-less rows are not submittable and not dedup-able (HiringCafe rule) — never push them (Dec 2026: 3 such rows leaked into queues).
    if (!title || !company || !url) continue;
    if (/[<>]/.test(title + company + clean(r.location)) ||
      /&(amp|lt|gt|quot|#\d+);/i.test(title + company) ||
      /^\s*(headquarters|remote)/i.test(company) ||
      /\bwas\s+b\b/i.test(company)) continue;
    out.push({ title, company, site: String(r.source || 'pool'), job_url: url,
      location: clean(r.location), description: String(r.description || '').slice(0, 3000),
      date_posted: new Date(Number(r.first_seen || Date.now())).toISOString(),
      interval_amount: null, currency: 'USD' } as ScrapeResultJob);
  }
  return out;
}

async function main() {
  const { query } = await import('../db/pool');
  const res = await query(
    `select id from profiles where deleted_at is null
       and assigned_worker_id is not null
       and allowed_roles is not null
       and cardinality(allowed_roles) > 0`
  );
  const profileIds = (res.rows as { id: string }[]).map((r) => r.id);
  if (!profileIds.length) { console.log('no eligible profiles'); return; }

  const raw = await Promise.allSettled(
    [['http://127.0.0.1:3115/pool/fresh', RIVER_LIMIT] as const, ['http://127.0.0.1:3120/pool/fresh', POND_LIMIT] as const]
      .map(([url, limit]) => readPool(url, limit))
  );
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
  if (!poolJobs.length) return;

  let totalAdded = 0;
  for (const pid of profileIds) {
    const profile = await db.getProfile(pid);
    if (!profile) continue;
    const roles = (profile.allowed_roles as string[] | null) ?? [];
    if (!roles.length) continue;
    let matched = applyBidRules(poolJobs, roles);
    matched = matched.filter((j) => isBidTitleFullyRemote(j.title || '') && isUsRemoteLocation(j.location));
    if (!matched.length) { console.log(`${pid}: 0 pass gates`); continue; }
    const run = await db.createScrapeRun({
      triggered_by: null, profile_ids: [pid], sites: ['jobpond', 'jobriver'],
      search_terms: roles, location: 'Remote', results_wanted: INSERT_CAP,
      hours_old: FRESH_DAYS * 24, status: 'running', started_at: new Date().toISOString(),
    });
    const { fresh } = await dedupeAndMap(matched, pid, run.id);
    const batch = fresh.slice(0, INSERT_CAP);
    let added = 0;
    if (batch.length) added = (await db.createJobs(batch as Job[])).length;
    db.autoTailorSavedJobs([pid]).then(
      (n) => console.log(`${pid}: autoTailor ${n}`),
      (e) => console.warn(`${pid}: autoTailor failed:`, e instanceof Error ? e.message : e)
    );
    await db.updateScrapeRun(run.id, { status: 'completed', jobs_found: matched.length, jobs_added: added, completed_at: new Date().toISOString() });
    totalAdded += added;
    console.log(`${pid}: ADDED ${added}`);
  }
  console.log(`TOTAL ADDED: ${totalAdded}`);
}
main().catch((e) => { console.error('FATAL', String(e).slice(0, 300)); process.exit(1); });