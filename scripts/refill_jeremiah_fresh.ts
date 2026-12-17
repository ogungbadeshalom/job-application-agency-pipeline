/* Focused fresh-pool refill for Jeremiah B — US-remote SWE, worker Liz's client.
 * Two-step: python (dump_greenhouse_candidates) pulls the widened greenhouse
 * pool to JSON; this driver runs the SAME production gates as the live
 * pipeline: compileRules(sourcing_rules) → filterJobsByResume (AI role-fit) →
 * dedupeAndMap → db.createJobs, capped at TARGET.
 *
 * Usage: npx tsx scripts/refill_jeremiah_fresh.ts [target]
 */
import { readFileSync } from 'node:fs';
import { db } from '../db/repo';
import { dedupeAndMap } from '../lib/scrape';
import { filterJobsByResume } from '../lib/aiJobMatch';
import { compileRules, parseSourcingRules } from '../lib/sourcingRules';
import type { ScrapeResultJob } from '../lib/types';

const PROFILE_ID = '744dc8ac-f296-4d0b-bcd0-e326ecc53f14'; // Jeremiah B
const TARGET = Number(process.argv[2] ?? '50') || 50;
const CANDS_FILE = '/tmp/jer_fresh_cands.json';

async function main() {
  const { query } = await import('../db/pool');

  const prof = (
    await query<{ sourcing_rules: Record<string, unknown> | null }>(
      'select sourcing_rules from profiles where id=$1', [PROFILE_ID],
    )
  ).rows[0];
  if (!prof) throw new Error('profile not found');
  const rules = parseSourcingRules((prof.sourcing_rules as Record<string, unknown> | null) ?? {});
  const predicate = compileRules(rules);
  console.log(`target=${TARGET} | roles=${rules.roles.length} | remote_only=${rules.remote_only} | locations=${rules.locations?.join(',') ?? 'any'}`);

  const raw = JSON.parse(readFileSync(CANDS_FILE, 'utf8')) as ScrapeResultJob[];
  console.log(`candidates from pool dump: ${raw.length}`);

  // Strict location gate (Oct 12 lesson): a concrete city/metro/state location
  // is ON-SITE even when the description mentions "remote". Only an explicit
  // remote signal in the location itself, or exact country-level, passes.
  const TITLE_EXCLUDE = /(staff|principal|manager|director|\blead\b|data engineer|data platform|database|devops|sre|site reliability|architect|security|scientist|analytics|mlops|\bgtm\b|php)/i;
  const strictLoc = (loc: string): boolean => {
    const l = (loc || '').trim().toLowerCase();
    if (!l) return true; // unknown = country-level, don't reject
    if (/\b(remote|wfh|work from home|anywhere|virtual)\b/.test(l)) return true;
    if (/^(usa|us|united states)$/.test(l)) return true;
    return false;
  };
  const strict = raw.filter((j) => {
    if (TITLE_EXCLUDE.test(j.title || '')) return false;
    return strictLoc(j.location || '');
  });
  console.log(`after strict location+IC gate: ${strict.length}`);

  // compileRules: predicate(j) === null means the job MATCHES the ruleset.
  const matched = strict.filter((j) => predicate(j) === null);
  console.log(`after sourcing-rules gate: ${matched.length}`);

  // Within-batch company+title uniq (same pair twice in one scrape both pass
  // dedupeJobsByURL's DB snapshot otherwise).
  const seen = new Set<string>();
  const uniq = matched.filter((j) => {
    const k = `${j.company.trim().toLowerCase()}|${j.title.trim().toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  console.log(`after within-batch uniq: ${uniq.length}`);

  // AI role-fit gate against the profile resume.
  const resume = (
    await query<{ base_resume_text: string | null }>(
      'select base_resume_text from profiles where id=$1', [PROFILE_ID],
    )
  ).rows[0]?.base_resume_text ?? null;
  let fit = uniq;
  if (resume && resume.trim()) {
    fit = await filterJobsByResume(uniq, resume);
    console.log(`after AI role-fit gate: ${fit.length}`);
  }

  const run = await db.createScrapeRun({
    triggered_by: null,
    profile_ids: [PROFILE_ID],
    sites: ['greenhouse'],
    search_terms: rules.roles.slice(0, 12),
    location: 'Remote',
    results_wanted: fit.length,
    hours_old: 168,
    status: 'running',
    started_at: new Date().toISOString(),
  });

  const { fresh } = await dedupeAndMap(fit, PROFILE_ID, run.id);
  console.log(`after dedupe vs history: ${fresh.length}`);

  const toInsert = fresh.slice(0, TARGET);
  let added = 0;
  if (toInsert.length > 0) {
    const created = await db.createJobs(toInsert as any);
    added = created.length;
    console.log(`inserted ${added} jobs (target ${TARGET}).`);
  }
  await db.updateScrapeRun(run.id, {
    status: 'completed',
    jobs_found: fit.length,
    jobs_added: added,
    skipped_duplicates: fit.length - fresh.length,
    completed_at: new Date().toISOString(),
  });
  console.log(`DONE. fit=${fit.length} fresh=${fresh.length} added=${added}`);
  console.log(`scrape_run_id=${run.id}`);
}

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
