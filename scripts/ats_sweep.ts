#!/usr/bin/env tsx
/**
 * ats_sweep.ts — keyless ATS-board sweeper (Greenhouse + Lever + Ashby only).
 *
 * Pulls open job postings straight from each company's public ATS JSON API
 * (no key, no login), runs them through the SAME per-profile pipeline as
 * pool_push_all.ts (pollution clean -> applyBidRules + isBidTitleFullyRemote
 * -> createScrapeRun -> dedupeAndMap -> createJobs -> updateScrapeRun), and
 * inserts fresh matches into each eligible profile's queue.
 *
 * Board source: the open 15,647-company directory cloned from
 *   https://github.com/storesignalhq/ats-job-boards
 *   (scripts/ats-job-boards/boards.csv — columns: ats, slug, company_name,
 *   open_jobs, board_url, api_url; verified 2026-11-16; git pull to refresh).
 *
 * USAGE
 *   cd /root/job-agency
 *   export DATABASE_URL=$(grep DATABASE_URL .env.local | cut -d= -f2- | tr -d '"')
 *   npx tsx scripts/ats_sweep.ts --limit=150            # default
 *   npx tsx scripts/ats_sweep.ts --limit=1500 --offset=0
 *   npx tsx scripts/ats_sweep.ts --boards-file=scripts/ats-job-boards/boards.csv
 *   npx tsx scripts/ats_sweep.ts --gh-content=true      # include JD HTML (RAM-heavy)
 *
 * FLAGS
 *   --limit=N         max boards swept this run (default 150; 0 = all 8,968)
 *   --offset=N        skip the N biggest boards (default 0; rotate with limit
 *                     so the whole list gets covered across cron passes)
 *   --boards-file=P   path to boards.csv (default scripts/ats-job-boards/boards.csv)
 *   --concurrency=N   parallel board fetches (default 10; keep 8-12)
 *   --gh-content=true fetch Greenhouse JD HTML via ?content=true. OFF by
 *                     default: the biggest boards return 30-40MB JSON with
 *                     content=true, and this box is a 2-core / 4GB VPS.
 *                     Title gates + the 3,000-char description cap still hold
 *                     without it.
 *
 * SCALING TO THE FULL 15k LIST
 *   Of the 15,647 boards, 8,968 are in scope (greenhouse 5,347 + ashby 3,322
 *   + lever 299; workable/smartrecruiters/recruitee are out of scope for now).
 *   Sweep budget on this box:
 *     - lever is rate-limited (~8 req/min per IP) -> swept strictly serially
 *       with 500ms spacing: all 299 boards in ~3-4 min.
 *     - greenhouse + ashby are unthrottled; at concurrency 10 and ~1-3s per
 *       board, one full pass of 8,669 boards is ~25-60 min.
 *   To cover everything daily: cron 4x a day with --limit=2250 --offset=<0|2250|4500|6750>
 *   (offset rotation across the four runs), or one long pass with --limit=0.
 *   Jobs are deduped per profile by normalized URL + company/title, so
 *   overlapping windows are safe. Remember: `git -C scripts/ats-job-boards pull`'
 *   to refresh the board list (it is a snapshot, verified 2026-11-16).
 */
import { readFileSync, existsSync } from 'fs';
import path from 'path';
import { db } from '../db/repo';
import { dedupeAndMap } from '../lib/scrape';
import { applyBidRules, isBidTitleFullyRemote, isUsRemoteLocation } from '../lib/aiJobMatch';
import type { ScrapeResultJob, Job } from '../lib/types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- CLI -------------------------------------------------------------------
const arg = (name: string, dflt: string): string => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : dflt;
};
const LIMIT = Math.max(0, parseInt(arg('limit', '150'), 10) || 150);
const OFFSET = Math.max(0, parseInt(arg('offset', '0'), 10) || 0);
const CONCURRENCY = Math.max(1, parseInt(arg('concurrency', '10'), 10) || 10);
const GH_CONTENT = arg('gh-content', 'false') === 'true';

const CANDIDATE_BOARDS = path.join(__dirname, 'ats-job-boards', 'boards.csv');
const BOARDS_FILE = existsSync(CANDIDATE_BOARDS) ? CANDIDATE_BOARDS : arg('boards-file', 'scripts/ats-job-boards/boards.csv');

const INSERT_CAP = 60;       // per profile per run (same cap as pool_push_all)
const HOURS_OLD = 24;        // recorded on the scrape_run
const LEVER_GAP_MS = 500;    // Lever ~8 req/min per IP -> serialized with this gap
const FETCH_TIMEOUT_MS = 45_000;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 job-agency-ats-sweep/1.0';

type At = 'greenhouse' | 'lever' | 'ashby';
interface Board { ats: At; slug: string; company: string; open_jobs: number; }

// --- text cleaning (mirrors pool_push_all.ts) ------------------------------
const clean = (s: unknown): string =>
  String(s || '')
    .replace(/<[^>]*>/g, ' ')           // strip HTML (JDs come HTML-encoded)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#\d+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Same pollution gate as pool_push_all: reject entities still left in
// title/company, angle brackets anywhere, and known garbage (company names
// starting with "headquarters"/"remote", "was b" fragments).
function isPolluted(title: string, company: string, location: string): boolean {
  if (!title || !company) return true;
  if (/[<>]/.test(title + company + location)) return true;
  if (/&(amp|lt|gt|quot|#\d+);/i.test(title + company)) return true;
  if (/^\s*(headquarters|remote)/i.test(company)) return true;
  if (/\bwas\s+b\b/i.test(company)) return true;
  return false;
}

// Normalize any ATS date (Greenhouse ISO w/ offset, Lever epoch ms, Ashby ISO)
// to a UTC ISO string, or null when unparseable.
function toISO(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  const d = Number.isFinite(n) && n > 10_000_000_000 ? new Date(n) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// --- tiny CSV parser (boards.csv has quoted company names) ------------------
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function loadBoards(limit: number, offset: number): Board[] {
  if (!existsSync(BOARDS_FILE)) throw new Error(`boards file not found: ${BOARDS_FILE} (clone github.com/storesignalhq/ats-job-boards into scripts/ats-job-boards)`);
  const rows = readFileSync(BOARDS_FILE, 'utf-8').split('\n');
  const boards: Board[] = [];
  for (let i = 1; i < rows.length; i++) {
    const line = rows[i].trim();
    if (!line) continue;
    const c = parseCsvLine(line);
    if (c.length < 4) continue;
    const ats = c[0] as At;
    if (ats !== 'greenhouse' && ats !== 'lever' && ats !== 'ashby') continue;
    boards.push({ ats, slug: c[1], company: c[2], open_jobs: Number(c[3]) || 0 });
  }
  boards.sort((a, b) => b.open_jobs - a.open_jobs); // biggest boards first
  const slice = boards.slice(offset, limit === 0 ? undefined : offset + limit);
  const byAts: Record<string, number> = {};
  for (const b of slice) byAts[b.ats] = (byAts[b.ats] || 0) + 1;
  console.log(`boards: ${slice.length} of ${boards.length} in scope (offset=${offset} limit=${limit == 0 ? 'all' : LIMIT}) ${JSON.stringify(byAts)}`);
  return slice;
}

// --- ATS fetchers (GET; Lever/Ashby reject POST despite some docs) ----------
async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchGreenhouse(b: Board): Promise<ScrapeResultJob[]> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(b.slug)}/jobs${GH_CONTENT ? '?content=true' : ''}`;
  const d = (await fetchJson(url)) as { jobs?: any[] } | null;
  if (!d || !Array.isArray(d.jobs)) return [];
  const out: ScrapeResultJob[] = [];
  for (const j of d.jobs) {
    const title = clean(j?.title);
    const company = clean(j?.company_name || b.company || b.slug);
    const location = clean((j?.location || {}).name || '');
    if (isPolluted(title, company, location)) continue;
    out.push({
      title, company, site: 'greenhouse',
      job_url: String(j?.absolute_url || ''),
      location,
      description: GH_CONTENT ? clean(j?.content).slice(0, 3000) : '',
      date_posted: toISO(j?.first_published || j?.updated_at),
      interval_amount: null, currency: 'USD',
    });
  }
  return out;
}

async function fetchLever(b: Board): Promise<ScrapeResultJob[]> {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(b.slug)}?mode=json`;
  const d = (await fetchJson(url)) as any[] | null;
  if (!Array.isArray(d)) return [];
  const out: ScrapeResultJob[] = [];
  for (const p of d) {
    const cats = p?.categories || {};
    const title = clean(p?.text);
    const company = clean(b.company || cats?.team || b.slug);
    const location = clean(cats?.location || '');
    if (isPolluted(title, company, location)) continue;
    out.push({
      title, company, site: 'lever',
      job_url: String(p?.hostedUrl || ''),
      location,
      description: clean(p?.descriptionPlain).slice(0, 3000),
      date_posted: toISO(p?.createdAt),
      interval_amount: null, currency: 'USD',
    });
  }
  return out;
}

async function fetchAshby(b: Board): Promise<ScrapeResultJob[]> {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(b.slug)}`;
  const d = (await fetchJson(url)) as { jobs?: any[] } | null;
  if (!d || !Array.isArray(d.jobs)) return [];
  const out: ScrapeResultJob[] = [];
  for (const j of d.jobs) {
    const title = clean(j?.title);
    const company = clean(b.company || b.slug);
    const location = clean(j?.location || '');
    if (isPolluted(title, company, location)) continue;
    out.push({
      title, company, site: 'ashby',
      job_url: String(j?.jobUrl || ''),
      location,
      description: clean(j?.descriptionHtml || j?.descriptionPlain).slice(0, 3000),
      date_posted: toISO(j?.publishedAt),
      interval_amount: null, currency: 'USD',
    });
  }
  return out;
}

function fetchBoard(b: Board): Promise<ScrapeResultJob[]> {
  if (b.ats === 'greenhouse') return fetchGreenhouse(b);
  if (b.ats === 'lever') return fetchLever(b);
  return fetchAshby(b);
}

// Simple worker pool: `n` concurrent lanes over items; `serial` lanes add a
// fixed gap before each item (used to honor Lever's ~8 req/min per-IP limit —
// lever boards run in a pool of 1 with LEVER_GAP_MS spacing).
async function runPool<T>(
  items: T[],
  n: number,
  fn: (t: T) => Promise<void>,
  gapMs = 0
): Promise<void> {
  let i = 0;
  const lanes = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      if (gapMs) await sleep(gapMs);
      await fn(items[idx]);
    }
  });
  await Promise.all(lanes);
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
  console.log(`eligible profiles: ${profileIds.length}`);

  const boards = loadBoards(LIMIT, OFFSET);
  if (!boards.length) { console.log('no boards to sweep'); return; }

  // --- sweep phase ----------------------------------------------------------
  let rawTotal = 0;
  let okBoards = 0;
  const failLog: string[] = [];
  const allJobs: ScrapeResultJob[] = [];
  const seenUrl = new Set<string>();

  const handle = async (b: Board) => {
    try {
      const jobs = await fetchBoard(b);
      let kept = 0;
      for (const j of jobs) {
        const u = String(j.job_url || '').trim();
        if (u && seenUrl.has(u)) continue;
        if (u) seenUrl.add(u);
        allJobs.push(j);
        kept++;
      }
      rawTotal += jobs.length;
      okBoards++;
      console.log(`[${b.ats}] ${b.slug}: ${jobs.length} jobs (${kept} kept)`);
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e).slice(0, 120);
      failLog.push(`${b.ats}:${b.slug} ${msg}`);
      console.log(`[${b.ats}] ${b.slug}: FAIL ${msg}`);
    }
  };

  const serial: Board[] = [];
  const parallel: Board[] = [];
  for (const b of boards) (b.ats === 'lever' ? serial : parallel).push(b);

  await runPool(parallel, CONCURRENCY, handle);
  await runPool(serial, 1, handle, LEVER_GAP_MS);

  console.log(`sweep: ${okBoards}/${boards.length} boards ok, ${failLog.length} failed, ${rawTotal} raw jobs -> ${allJobs.length} unique`);
  if (failLog.length) console.log(`failures: ${failLog.slice(0, 20).join(' | ')}`);
  if (!allJobs.length) { console.log('no jobs fetched — aborting before profile phase'); return; }

  // --- per-profile gate + insert phase (mirrors pool_push_all.ts) -----------
  let totalAdded = 0;
  for (const pid of profileIds) {
    const profile = await db.getProfile(pid);
    if (!profile) continue;
    const roles = (profile.allowed_roles as string[] | null) ?? [];
    if (!roles.length) continue;

    const matched = applyBidRules(allJobs, roles);
    const remote = matched.filter(
      (j) => isBidTitleFullyRemote(j.title || '') && isUsRemoteLocation(j.location)
    );
    if (!remote.length) {
      console.log(`${pid}: 0 pass gates (roles=${roles.length}, matched=${matched.length})`);
      continue;
    }

    const run = await db.createScrapeRun({
      triggered_by: null, profile_ids: [pid], sites: ['greenhouse', 'lever', 'ashby'],
      search_terms: roles, location: 'Remote', results_wanted: INSERT_CAP,
      hours_old: HOURS_OLD, status: 'running', started_at: new Date().toISOString(),
    });
    const { fresh, skippedDuplicates } = await dedupeAndMap(remote, pid, run.id);
    const batch = fresh.slice(0, INSERT_CAP);
    let added = 0;
    if (batch.length) added = (await db.createJobs(batch as Job[])).length;
    db.autoTailorSavedJobs([pid]).then(
      (n) => console.log(`${pid}: autoTailor ${n}`),
      (e) => console.warn(`${pid}: autoTailor failed:`, e instanceof Error ? e.message : e)
    );
    await db.updateScrapeRun(run.id, {
      status: 'completed', jobs_found: remote.length, jobs_added: added,
      skipped_duplicates: skippedDuplicates, completed_at: new Date().toISOString(),
    });
    totalAdded += added;
    console.log(`${pid}: gates ${remote.length}/${matched.length} remote, fresh ${fresh.length}, ADDED ${added}`);
  }
  console.log(`TOTAL BOARDS=${okBoards}/${boards.length} RAW=${rawTotal} ADDED=${totalAdded}`);
}

main().catch((e) => { console.error('FATAL', String(e).slice(0, 300)); process.exit(1); });