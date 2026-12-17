/* Standalone refill for Jeremiah B — US-remote SWE, worker Liz's client.
 * Same proven order as refill_andrew_nolinkedin.ts:
 *   runJobSpy → filterJobsByResume → scrape_runs row → dedupeAndMap → createJobs.
 * Boards = the profile's own scrape_sites; terms = his allowed_roles.
 *
 * Usage: npx tsx scripts/refill_jeremiah.ts
 */
import { db } from '../db/repo';
import { runJobSpy, dedupeAndMap } from '../lib/scrape';
import { filterJobsByResume } from '../lib/aiJobMatch';

const PROFILE_ID = '744dc8ac-f296-4d0b-bcd0-e326ecc53f14'; // Jeremiah B
const SITES = ['greenhouse', 'builtin', 'jobicy', 'ashby', 'smart_recruiters', 'dice', 'remoteok', 'workingnomads'];
const TERMS = [
  'software engineer',
  'frontend engineer',
  'backend engineer',
  'full stack engineer',
  'fullstack developer',
  'react developer',
  'node.js developer',
];
const LOCATION = 'Remote';
const HOURS_OLD = 168;
const RESULTS_WANTED = 120;

async function main() {
  console.log(`Remote refill for Jeremiah B (${PROFILE_ID}) — worker Liz's client`);
  console.log(`  sites=${SITES.length} | terms=${TERMS.length} | location=${LOCATION} | hours_old=${HOURS_OLD}`);

  const raw = await runJobSpy({
    sites: SITES,
    search_terms: TERMS,
    location: LOCATION,
    results_wanted: RESULTS_WANTED,
    hours_old: HOURS_OLD,
    is_remote: true,
    remove_easy_apply: true,
  }).catch((e) => {
    console.error('scrape failed:', e);
    process.exit(1);
  });
  console.log(`\nraw jobs scraped: ${raw.length}`);

  const { query } = await import('../db/pool');
  const perf = await query<{ base_resume_text: string | null }>(
    'select base_resume_text from profiles where id = $1',
    [PROFILE_ID],
  );
  const resumeText = perf.rows[0]?.base_resume_text ?? null;

  let pool = raw;

  // Strict location + IC-title gate (Oct 12 lesson): city/metro locations are
  // on-site even when the description mentions remote; excluded roles die here.
  const TITLE_EXCLUDE = /(staff|principal|manager|director|\blead\b|data engineer|data platform|database|devops|sre|site reliability|architect|security|scientist|analytics|mlops|\bgtm\b|php)/i;
  const strictLoc = (loc: string): boolean => {
    const l = (loc || '').trim().toLowerCase();
    if (!l) return true;
    if (/\b(remote|wfh|work from home|anywhere|virtual)\b/.test(l)) return true;
    if (/^(usa|us|united states)$/.test(l)) return true;
    return false;
  };
  const before = pool.length;
  if (process.env.STRICT === '1') {
    pool = pool.filter((j) => !TITLE_EXCLUDE.test(j.title || '') && strictLoc(j.location || ''));
    console.log(`after strict location+IC gate: ${pool.length} (from ${before})`);
  }

  if (resumeText && resumeText.trim().length > 0) {
    pool = await filterJobsByResume(pool, resumeText);
    console.log(`after resume role-fit gate: ${pool.length}`);
  } else {
    console.log('no base resume on file — skipping role-fit gate');
  }

  const runRow = await query<{ id: string }>(
    `insert into scrape_runs
      (triggered_by, profile_ids, sites, search_terms, location,
       results_wanted, hours_old, status, jobs_found, jobs_added,
       error_message, started_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     returning id`,
    [
      null, [PROFILE_ID], SITES, TERMS, LOCATION, RESULTS_WANTED, HOURS_OLD,
      'running', raw.length, 0, null, new Date().toISOString(),
    ],
  );
  const scrapeRunId = runRow.rows[0].id;

  const { fresh } = await dedupeAndMap(pool, PROFILE_ID, scrapeRunId);
  console.log(`new (non-duplicate) jobs: ${fresh.length}`);

  let added = 0;
  if (fresh.length > 0) {
    const created = await db.createJobs(fresh as any);
    added = created.length;
    console.log(`inserted ${added} jobs for Jeremiah B.`);
  } else {
    console.log('No fresh jobs to insert (all were duplicates).');
  }

  await query(
    `update scrape_runs set status=$1, jobs_found=$2, jobs_added=$3, completed_at=$4 where id=$5`,
    ['completed', raw.length, added, new Date().toISOString(), scrapeRunId],
  );
  console.log(`\nDONE. raw=${raw.length} | after-fit=${pool.length} | added=${added}`);
  console.log(`scrape_run_id=${scrapeRunId}`);
}

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
