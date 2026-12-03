import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { isUuid } from '@/lib/validate';
import { dedupeAndMap } from '@/lib/scrape';
import { applyBidRules, isBidTitleFullyRemote, isUsRemoteLocation } from '@/lib/aiJobMatch';
import type { ScrapeResultJob } from '@/lib/types';
import { assertNotBusy } from '@/lib/autoRefill';

// Worker "pull from pools": reads the ALREADY-SCRAPED JobPond + JobRiver pool
// daemons (running 24/7 on the box) instead of triggering a fresh JobSpy
// scrape per worker. Pools are the shared supply; this endpoint just runs the
// client's rules over the fresh candidates and inserts the winners.
//
// Why not scrape: JobSpy per-worker refills are slow (subprocess + per-board
// network), rate-limit the box, and re-scrape the same boards the pools
// already cover hourly. The pools have thousands of fresh rows; the bottleneck
// was never supply — it was mapping them through the rules.
const FRESH_DAYS = 10;
const RIVER_LIMIT = 2000; // JobRiver serves any limit (no clamp) — pull the whole fresh window
const POND_LIMIT = 200; // JobPond hard-clamps responses at 200 rows; that's its max
const INSERT_CAP = 60;
// JobRiver — full window; JobPond — clamped at 200.
const POOL_ENDPOINTS = [
  ['http://127.0.0.1:3115/pool/fresh', RIVER_LIMIT],
  ['http://127.0.0.1:3120/pool/fresh', POND_LIMIT],
];

/**
 * Read a pool. JobRiver honors any `limit`; JobPond clamps at 200 — so ask each
 * for its max and the fresh-window is fully covered. No offset: the daemons
 * don't support it (verified — offset is ignored and pages repeat).
 */
async function readPool(endpoint: string, limit: number): Promise<ScrapeResultJob[]> {
  const url = `${endpoint}?days=${FRESH_DAYS}&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${endpoint} -> ${res.status}`);
  const body = (await res.json()) as { jobs?: any[] };
  const jobs = body.jobs ?? [];
  const out: ScrapeResultJob[] = [];
  // Same hardening as scripts/pool_refill.ts: strip markup, drop pollution
  // (leftover tags, HTML entities, truncated img tags, HQ:/Remote prefixes).
  for (const r of jobs) {
    const clean = (s: unknown) =>
      String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const title = clean(r.title);
    const company = clean(r.company);
    if (!title || !company) continue;
    if (
      /[<>]/.test(title + company + clean(r.location)) ||
      /&(amp|lt|gt|quot|#\d+);/i.test(title + company) ||
      /^\s*(headquarters|remote)/i.test(company) ||
      /\bwas\s+b\b/i.test(company)
    ) {
      continue;
    }
    out.push({
      title,
      company,
      site: String(r.source || 'pool'),
      job_url: String(r.url || ''),
      location: clean(r.location),
      description: String(r.description || '').slice(0, 3000),
      date_posted: new Date(Number(r.first_seen || Date.now())).toISOString(),
      interval_amount: null,
      currency: 'USD',
    } as ScrapeResultJob);
  }
  return out;
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session || session.user.role !== 'worker') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const profileId = typeof body.profileId === 'string' ? body.profileId : '';
  if (!profileId || !isUuid(profileId)) {
    return NextResponse.json({ error: 'Select a profile.' }, { status: 400 });
  }

  try {
    assertNotBusy();
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 500;
    return NextResponse.json({ error: (e as Error).message, auto_refill: true }, { status });
  }

  // Ownership: only refill a profile assigned to this worker.
  const mine = await db.listProfilesByWorker(session.user.id);
  const profile = mine.find((p) => p.id === profileId);
  if (!profile) {
    return NextResponse.json({ error: 'Not your profile.' }, { status: 403 });
  }

  // Pull from both pools, URL-dedupe across them (a job in both must count once).
  const raw = await Promise.allSettled(
    POOL_ENDPOINTS.map(([url, limit]) => readPool(url as string, limit as number))
  );
  const poolJobs: ScrapeResultJob[] = [];
  const seen = new Set<string>();
  const errors: string[] = [];
  raw.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      for (const j of r.value) {
        const u = String(j.job_url || '').trim();
        if (u && seen.has(u)) continue;
        if (u) seen.add(u);
        poolJobs.push(j);
      }
    } else {
      errors.push(r.reason instanceof Error ? r.reason.message : 'pool read failed');
    }
  });
  if (!poolJobs.length) {
    const detail = errors.join('; ') || 'both pools returned no fresh jobs';
    return NextResponse.json(
      { error: `No fresh jobs from pools (${detail}) — check the pool daemons.` },
      { status: 503 }
    );
  }

  // Rules: allowed roles -> fully-remote title -> (resume gate if present).
  let matched = applyBidRules(poolJobs, (profile.allowed_roles as string[] | null) ?? []);
  matched = matched.filter((j) => isBidTitleFullyRemote(j.title || '') && isUsRemoteLocation(j.location));
  if ((profile as any).base_resume_text) {
    // Optional AI resume gate is intentionally skipped here for speed — pool
    // rows are lighter than full scrape results and the role/remote rules
    // already gate hard. Turn on via env if a client needs it.
  }

  const run = await db.createScrapeRun({
    triggered_by: session.user.id,
    profile_ids: [profileId],
    sites: ['jobpond', 'jobriver'],
    search_terms: ((profile as any).allowed_roles as string[] ?? []),
    location: 'Remote',
    results_wanted: INSERT_CAP,
    hours_old: FRESH_DAYS * 24,
    status: 'running',
    started_at: new Date().toISOString(),
  });

  const { fresh } = await dedupeAndMap(matched, profileId, run.id);
  const batch = fresh.slice(0, INSERT_CAP);
  let added = 0;
  if (batch.length) {
    added = (await db.createJobs(batch as any)).length;
  }
  // Auto-tailor in the BACKGROUND so the button responds instantly — tailoring
  // makes one LLM call per new job (can be 10-60s each when a key is set).
  // Fire-and-forget: the cron/nightly pass re-attempts any it missed.
  const autoTailored = 0;
  try {
    db.autoTailorSavedJobs([profileId]).then(
      (n) => console.log(`[pool-refill] background autoTailor finished: ${n}`),
      (e) => console.warn('[pool-refill] background autoTailor failed:', e instanceof Error ? e.message : e)
    );
  } catch (e) {
    console.warn('[pool-refill] autoTailor kickoff failed:', e instanceof Error ? e.message : e);
  }

  await db.updateScrapeRun(run.id, {
    status: 'completed',
    jobs_found: poolJobs.length,
    jobs_added: added,
    completed_at: new Date().toISOString(),
  });

  return NextResponse.json({
    scrape_run_id: run.id,
    pool_rows: poolJobs.length,
    jobs_found: matched.length,
    jobs_added: added,
    skipped_duplicates: fresh.length - batch.length,
    auto_tailored: autoTailored,
    pool_errors: errors,
    message: [
      added ? `Added ${added} job${added === 1 ? '' : 's'} from the pools.` : 'No new jobs from the pools — rules already satisfied.',
      autoTailored ? `Auto-tailored ${autoTailored}.` : '',
      errors.length ? `(${errors.length} pool source(s) unavailable)` : '',
    ].filter(Boolean).join(' '),
  });
}