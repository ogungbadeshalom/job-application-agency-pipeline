// One-shot compliant refill for ONE profile: JobSpy remote boards + Job River,
// through the full deterministic bid-rule chain. For Andrew Assaly-style
// clients: remote+Canda location, dev-role whitelist, blocked companies,
// description rules, 3-day recency, dedupe.
import { db } from '../lib/db';
import { riverJobs } from '../lib/jobRiver';
import { runJobSpy, dedupeAndMap } from '../lib/scrape';
import {
  filterJobsByResume,
  applyBidRules,
  isBidLocationAllowed,
  isBidTitleFullyRemote,
} from '../lib/aiJobMatch';
import type { Job, ScrapeResultJob } from '../lib/types';

const PROFILE_ID = process.env.BID_PROFILE_ID || '';
const INSERT_CAP = Number(process.env.BID_INSERT_CAP || '10');
const HOURS_OLD = 72;

async function main() {
  if (!PROFILE_ID) throw new Error('BID_PROFILE_ID required');
  const profile = await db.getProfile(PROFILE_ID);
  if (!profile) throw new Error('profile not found');
  const name = profile.name || PROFILE_ID;
  console.log(`bid-rule refill for ${name} (${PROFILE_ID})`);

  const terms = (profile.scrape_search_terms as string[])?.length
    ? (profile.scrape_search_terms as string[])
    : ['software engineer'];
  const location = profile.scrape_location || 'canada';
  const sites = ['greenhouse', 'lever', 'workable', 'jobicy', 'workingnomads', 'remotive', 'builtin', 'ashby', 'linkedin', 'hiringcafe'];

  console.log(`[1/5] JobSpy boards: ${sites.join(',')} | terms=${terms.length} | loc=${location} | remote only | ${HOURS_OLD}h\n`);
  const raw = await runJobSpy({
    sites,
    search_terms: terms.slice(0, 12),
    location,
    results_wanted: 150,
    hours_old: HOURS_OLD,
    is_remote: true,
    remove_easy_apply: true,
  });
  console.log(`  JobSpy raw: ${raw.length}`);

  console.log('[2/5] Job River (freehire + jobseek)...');
  let riverRaw: ScrapeResultJob[] = [];
  try {
    riverRaw = await riverJobs(terms, { perTermLimit: 40, maxTotal: 150 });
    console.log(`  river raw: ${riverRaw.length}`);
  } catch (e) {
    console.log('  river skipped:', String((e as Error).message).slice(0, 120));
  }

  let merged = [...raw, ...riverRaw];
  console.log(`[3/5] gates on ${merged.length} merged jobs...`);
  const recencyCut = Date.now() - 3 * 24 * 3600 * 1000;
  const before = merged.length;
  merged = merged.filter((j) => {
    if (!j.date_posted) return true;
    const t = new Date(j.date_posted).getTime();
    return !Number.isNaN(t) && t >= recencyCut;
  });
  if (merged.length < before) console.log(`  3-day recency: ${merged.length} (dropped ${before - merged.length})`);
  const afterRules = applyBidRules(merged, profile.allowed_roles);
  console.log(`  bid rules (roles/company/desc): ${afterRules.length} (dropped ${merged.length - afterRules.length})`);
  let matched = afterRules.filter((j) => isBidLocationAllowed(j.location, location));
  console.log(`  location remote/${location}: ${matched.length}`);
  matched = matched.filter((j) => isBidTitleFullyRemote(j.title));
  console.log(`  title on-site/hybrid: ${matched.length}`);
  if (profile.base_resume_text && matched.length) {
    const fit = await filterJobsByResume(matched, profile.base_resume_text);
    console.log(`  resume fit: ${fit.length} (dropped ${matched.length - fit.length})`);
    matched = fit;
  }

  const run = await db.createScrapeRun({
    triggered_by: null,
    profile_ids: [PROFILE_ID],
    sites,
    search_terms: terms.slice(0, 12),
    location,
    results_wanted: matched.length,
    hours_old: HOURS_OLD,
    status: 'running',
    started_at: new Date().toISOString(),
  });

  console.log('[4/5] dedupe + insert...');
  let added = 0;
  if (matched.length) {
    const { fresh, skippedDuplicates } = await dedupeAndMap(matched, PROFILE_ID, run.id);
    console.log(`  fresh: ${fresh.length}, duplicate-skipped: ${skippedDuplicates}`);
    const toInsert = fresh.slice(0, INSERT_CAP) as Job[];
    if (toInsert.length) {
      added = (await db.createJobs(toInsert)).length;
      console.log(`  inserted: ${added}`);
    }
  }

  // do NOT auto-tailor here (the app worker does that on open)
  await db.updateScrapeRun(run.id, { jobs_found: matched.length, jobs_added: added, status: 'completed' });
  console.log(`[5/5] DONE. pool=${matched.length} added=${added}`);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});