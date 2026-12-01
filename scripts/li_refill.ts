/* LinkedIn guest API refill — third supply source for the rules pipeline.
 *
 * The ATS-board pools (JobPond/JobRiver) are exhausted for US-remote SWE; the
 * LinkedIn guest job search still has fresh supply. This script scrapes it for
 * a profile's sourcing rules (roles x US-remote, past 2 weeks), runs the same
 * compiled rules + company-uniq + pollution filters as pool_refill, and inserts
 * winners into the queue.
 *
 * Usage:
 *   PROFILE_ID=<uuid> node scripts/li_refill.ts            # one profile
 *   node scripts/li_refill.ts                              # all profiles w/ rules
 */
import { createRequire } from 'node:module';
const requireCjs = createRequire(import.meta.url);
const linkedIn = requireCjs('linkedin-jobs-api') as unknown as {
  query: (q: Record<string, string | undefined>) => Promise<unknown[]>;
};

import { db } from '../db/repo';
import { dedupeAndMap } from '../lib/scrape';
import { compileRules, parseSourcingRules } from '../lib/sourcingRules';
import type { Job, ScrapeResultJob } from '../lib/types';

const ONLY_PROFILE = process.env.PROFILE_ID || null;

const POLLUTION = /[<>]|&(amp|lt|gt|quot|#\d+);/i;

async function fetchLinkedIn(role: string): Promise<ScrapeResultJob[]> {
  const jobs = await linkedIn.query({
    keyword: role,
    location: 'United States',
    dateSincePosted: 'past Two Weeks',
    remoteFilter: 'remote',
    jobType: 'full time',
    limit: '50',
    // Descriptions trigger a per-job page fetch that rate-limits instantly and
    // our rules never read them (title/company/location are the hard gates).
    includeDescriptions: 'false',
  });
  if (!Array.isArray(jobs)) return [];
  return jobs
    .map((j: unknown) => {
      const r = (j ?? {}) as Record<string, unknown>;
      const title = String(r.position || '').trim();
      const company = String(r.company || '').trim();
      const location = String(r.location || '').trim();
      if (!title || !company) return null;
      if (POLLUTION.test(title + company + location)) return null;
      return {
        title,
        company,
        site: 'linkedin-guest',
        job_url: String(r.jobUrl || ''),
        description: String(r.description || '').slice(0, 3000),
        interval_amount: null,
        currency: 'USD',
        location,
        date_posted: String(r.date || ''),
      } as ScrapeResultJob;
    })
    .filter((x): x is ScrapeResultJob => x !== null);
}

async function main() {
  const { query } = await import('../db/pool');
  const profiles = ONLY_PROFILE
    ? (await query('select * from profiles where id = $1 and deleted_at is null', [ONLY_PROFILE])).rows
    : (await query('select * from profiles where deleted_at is null')).rows;

  let totalAdded = 0;
  for (const p of profiles) {
    const rules = parseSourcingRules((p.sourcing_rules as Record<string, unknown> | null) ?? {});
    if (!rules.roles.length) continue;
    const predicate = compileRules(rules);

    let raw: ScrapeResultJob[] = [];
    for (const role of rules.roles.slice(0, 12)) {
      try {
        raw = raw.concat(await fetchLinkedIn(role));
        await new Promise((r) => setTimeout(r, 600)); // polite pacing
      } catch (e) {
        console.log(`  ${p.name}/${role} skip: ${String((e as Error).message).slice(0, 90)}`);
      }
    }

    // Dedupe raw on URL, then let compileRules filter against the ruleset.
    const seen = new Set<string>();
    const uniq = raw.filter((j) => {
      const k = j.job_url || j.title + j.company;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const matched = uniq.filter((j) => predicate(j) === null);

    // Queue-level guards: skip rows that already exist for this profile.
    const run = await db.createScrapeRun({
      triggered_by: null, // system script (column is a user FK, not a label)
      profile_ids: [p.id],
      sites: ['linkedin-guest'],
      search_terms: rules.roles.slice(0, 8),
      location: 'United States (Remote)',
      results_wanted: Math.min(rules.roles.length * 50, 200),
      hours_old: 14 * 24,
      status: 'running',
      started_at: new Date().toISOString(),
    });
    const { fresh } = await dedupeAndMap(matched, p.id, run.id);
    let added = 0;
    if (fresh.length) {
      await db.createJobs(fresh as Job[]);
      added = fresh.length;
    }
    await db.updateScrapeRun(run.id, {
      status: 'completed',
      jobs_found: matched.length,
      jobs_added: added,
      skipped_duplicates: matched.length - fresh.length,
      completed_at: new Date().toISOString(),
    });
    totalAdded += added;
    console.log(`  ${p.name}: raw=${raw.length} uniq=${uniq.length} matched=${matched.length} added=${added}`);
  }
  console.log(`DONE: added ${totalAdded} jobs across ${profiles.length} profiles`);
}

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});