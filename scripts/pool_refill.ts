/* Pool-driven refill — the rules-based replacement for per-client scraping.
 *
 * Reads the JobPond pool (or any JobRiver-style pool.db), runs every client's
 * compiled sourcing rules over the fresh candidates, and inserts the winners
 * into their queue. One shared scrape serves all clients (no per-client
 * re-scrape), and client-editable Rules are the source of truth.
 *
 * Usage:
 *   node scripts/pool_refill.ts                     # all profiles w/ rules
 *   POOL_DB=/path/to/pool.db node scripts/pool_refill.ts
 *   PROFILE_ID=<uuid> node scripts/pool_refill.ts   # one profile
 *
 * Reads pool.db read-only via node:sqlite (Node 22+), writes through the app
 * stack (dedupeAndMap/createJobs), records a scrape_runs row per profile.
 */
import { db } from '../db/repo';
import { dedupeAndMap } from '../lib/scrape';
import { applyBidRules, isBidTitleFullyRemote } from '../lib/aiJobMatch';
import { compileRules, capUniqueCompanies, parseSourcingRules } from '../lib/sourcingRules';
import type { ScrapeResultJob } from '../lib/types';
import { createRequire } from 'node:module';
// node:sqlite is Node 22+ builtin; @types/node@20 doesn't declare it, so load
// it via createRequire (any) — runtime is guaranteed by the Node 22 engines.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => {
    prepare(sql: string): { all(...args: unknown[]): unknown[] };
    close(): void;
  };
};

const POOL_DB = process.env.POOL_DB || '/root/jobpond/data/pool.db';
// JobRiver runs its own independent pool (same schema) with fresher rows than
// JobPond's — it's live 24/7 while JobPond's daemon is not. Reading both
// roughly doubles usable supply. Any JobRiver-style DB path works.
const POOL_DB_EXTRA = process.env.POOL_DB_EXTRA || '/root/applyos-job-river/data/pool.db';
const ONLY_PROFILE = process.env.PROFILE_ID || null;

async function readPool(path: string) {
  const dbsql = new DatabaseSync(path, { readOnly: true });
  try {
    return dbsql
      .prepare(
        `select url, company, title, location, description, source, first_seen, last_seen
           from candidates where status = 'fresh'`
      )
      .all() as unknown as {
      url: string; company: string; title: string; location: string; description: string;
      source: string; first_seen: number; last_seen: number;
    }[];
  } finally {
    dbsql.close();
  }
}

async function main() {
  const { query } = await import('../db/pool');
  const [poolRows, extraRows] = await Promise.all([
    readPool(POOL_DB),
    readPool(POOL_DB_EXTRA),
  ]);
  // Dedupe on URL (a job present in both pools must count once).
  const seen = new Set<string>();
  const rows = [...poolRows, ...extraRows].filter((r) => {
    if (seen.has(r.url)) return false;
    seen.add(r.url);
    return true;
  });
  console.log(`pool: ${rows.length} fresh rows (${poolRows.length} from ${POOL_DB}, ${extraRows.length} from ${POOL_DB_EXTRA})`);

  const asJobs: ScrapeResultJob[] = rows
    .map((r) => ({
      // Pool rows occasionally carry HTML in the company/title fields (we-work-
      // remotely/blog embeds leak markup). Strip tags before the rules see it.
      title: String(r.title || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
      company: String(r.company || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
      site: r.source || 'jobpond',
      job_url: r.url || '', location: r.location || '', description: r.description || '',
      date_posted: new Date(Number(r.first_seen || Date.now()) * 1000).toISOString(),
      interval_amount: null, currency: 'USD',
    } as ScrapeResultJob))
    .filter((j) => j.title && j.company)
    // Hard-reject pollution: (1) leftover markup — including truncated tags like
    // "<img src=\"..." with no closing ">" the strip regex can't remove; (2) text
    // pollution the pools sometimes carry, e.g. company names that are actually
    // a location prefix ("Headquarters: -REMOTE, USA- ...", "Remote, USA Acme
    // was b") or HTML entities that survive stripping. These must never reach a
    // client queue.
    .filter(
      (j) =>
        !/[<>]/.test(j.title + j.company + j.location) &&
        !/&(amp|lt|gt|quot|#\d+);/i.test(j.title + j.company) &&
        !/^\s*(headquarters|remote)/i.test(j.company) &&
        !/\bwas\s+b\b/i.test(j.company) &&
        !/\bfor over\s+\d+\s+years?\b/i.test(j.company)
    );

  const profiles = ONLY_PROFILE
    ? (await query('select * from profiles where id = $1 and deleted_at is null', [ONLY_PROFILE])).rows
    : (await query('select * from profiles where deleted_at is null')).rows;

  let totalAdded = 0;
  for (const p of profiles) {
    const rules = parseSourcingRules((p.sourcing_rules as Record<string, unknown> | null) ?? {});
    if (!rules.roles.length) {
      console.log(`  skip ${p.name}: no roles in rules`);
      continue;
    }
    const predicate = compileRules(rules);
    const matched = asJobs
      .map((j) => ({ j, why: predicate(j) }))
      .filter((x): x is { j: ScrapeResultJob; why: null } => x.why === null)
      .map((x) => x.j);
    const capped = capUniqueCompanies(matched, rules.max_companies_per_run);

    // Existing queue (all statuses) for dedupe — companies too.
    const used = await query<{ c: string }>(
      'select distinct lower(trim(company)) as c from jobs where profile_id=$1', [p.id]
    );
    const usedSet = new Set(used.rows.map((r) => r.c));
    const fresh = capped.filter((j) => !usedSet.has(String((j as any).company || '').toLowerCase().trim()));

    let added = 0;
    if (fresh.length) {
      let gated = applyBidRules(fresh, (p.allowed_roles as string[] | null) ?? []);
      gated = gated.filter((j) => isBidTitleFullyRemote(j.title || ''));
      if (gated.length) {
        const run = await query<{ id: string }>(
          `insert into scrape_runs (triggered_by, profile_ids, sites, search_terms,
             location, results_wanted, hours_old, status, jobs_found, jobs_added,
             error_message, started_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           returning id`,
          [null, [p.id], ['jobpond-pool'], rules.roles, (rules.locations[0] ?? null), matched.length,
           Math.max(1, Math.round(rules.max_age_days * 24)), 'running', matched.length, 0, null,
           new Date().toISOString()]
        );
        const { fresh: finalFresh } = await dedupeAndMap(gated, p.id, run.rows[0].id);
        if (finalFresh.length) added = (await db.createJobs(finalFresh as any)).length;
        await query(
          `update scrape_runs set status=$1, jobs_found=$2, jobs_added=$3, completed_at=$4 where id=$5`,
          ['completed', matched.length, added, new Date().toISOString(), run.rows[0].id]
        );
      }
    }
    totalAdded += added;
    console.log(`  ${p.name}: matched=${matched.length} unique=${capped.length} gated+added=${added}`);
  }
  console.log(`DONE: added ${totalAdded} jobs across ${profiles.length} profiles`);
}

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });