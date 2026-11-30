// Bulk Canada-eligible refill (client-approved Nov 29): 7-day window,
// Canada/Americas/Worldwide-eligible locations LABELED, US-only/EU/India
// rejected. Sources: JobSpy boards (incl. hiringcafe), Job River, RemoteOK
// JSON API, Jobicy v2 API. Full deterministic gate chain before insert.
import { db } from '../lib/db';
import { createRequire } from 'node:module';
import { riverJobs } from '../lib/jobRiver';
import { runJobSpy, dedupeAndMap } from '../lib/scrape';
import {
  filterJobsByResume,
  applyBidRules,
  isBidTitleFullyRemote,
  isBidLocationEligible,
  isCompanyBlocked,
} from '../lib/aiJobMatch';
import type { Job, ScrapeResultJob } from '../lib/types';

// linkedin-jobs-api is CommonJS; tsx resolves it through createRequire.
const requireCjs = createRequire(import.meta.url);
const linkedIn = requireCjs('linkedin-jobs-api');

const PROFILE_ID = process.env.BID_PROFILE_ID || '';
const INSERT_CAP = Number(process.env.BID_INSERT_CAP || '200'); // rules are the gate; add everything that passes
const MAX_AGE_H = Number(process.env.BID_MAX_AGE_H || '168'); // 7 days
// STRICT = the original default rules: <=72h window and Canada-tagged ONLY
// (americas/worldwide tiers rejected).
const STRICT = process.env.BID_STRICT === '1';
const EFFECTIVE_MAX_AGE_H = STRICT ? 72 : MAX_AGE_H;
// Resume-fit AI pass is opt-in (user ruling: the deterministic bid rules are
// the fit gate; the LLM pass is not needed).
const DO_RESUME_FIT = process.env.BID_RESUME_FIT === '1';

const TIER_LABEL: Record<string, string> = { canada: 'Canada', americas: 'Americas', worldwide: 'Worldwide' };

async function fetchJson(url: string, timeoutMs = 20000): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

function ageHoursFromIso(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : (Date.now() - t) / 3_600_000;
}

async function main() {
  if (!PROFILE_ID) throw new Error('BID_PROFILE_ID required');
  const profile = await db.getProfile(PROFILE_ID);
  if (!profile) throw new Error('profile not found');
  const LINKEDIN_ONLY = process.env.BID_LINKEDIN_ONLY === '1';
console.log(`BULK bid refill for ${profile.name} (${PROFILE_ID}) | window ${EFFECTIVE_MAX_AGE_H}h | cap ${INSERT_CAP}${STRICT ? ' | STRICT (Canada only)' : ''}${LINKEDIN_ONLY ? ' | LINKEDIN ONLY' : ''}`);

  const terms = (profile.scrape_search_terms as string[])?.length
    ? (profile.scrape_search_terms as string[]) : ['software engineer'];
  const location = 'Canada';
  const sites = ['greenhouse', 'lever', 'workable', 'jobicy', 'workingnomads', 'remotive', 'builtin']; // hiringcafe chromium hangs on this box

  // 1. JobSpy boards (skippable — flaky subprocess on this box tonight)
  console.log('[1/7] JobSpy boards...');
  const raw: ScrapeResultJob[] = process.env.BID_NO_JOBSPY === '1'
    ? (console.log('  skipped (BID_NO_JOBSPY=1)'), [])
    : await runJobSpy({
        sites, search_terms: terms.slice(0, 12), location,
        results_wanted: 120, hours_old: 72, is_remote: true, remove_easy_apply: true,
      });
  console.log(`  boards: ${raw.length}`);

  // 2. River
  console.log('[2/6] Job River...');
  let riverRaw: ScrapeResultJob[] = [];
  try { riverRaw = await riverJobs(terms, { perTermLimit: 40, maxTotal: 150 }); } catch { /* skip */ }
  console.log(`  river: ${riverRaw.length}`);

  // 3. LinkedIn GUEST API (no login needed — works for banned accounts).
  // Server-side filters: past week, remote, full time, location Canada.
  console.log('[3/7] LinkedIn guest API...');
  let liRaw: ScrapeResultJob[] = [];
  try {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (const term of terms.slice(0, 8)) {
      const jobs = await linkedIn.query({
        keyword: term, location: 'Canada', dateSincePosted: 'past Week',
        remoteFilter: 'remote', jobType: 'full time',
        limit: '24', includeDescriptions: true,
      });
      if (Array.isArray(jobs)) {
        for (const j of jobs) {
          if (!j?.position) continue;
          liRaw.push({
            title: String(j.position), company: String(j.company || ''), site: 'linkedin-guest',
            job_url: String(j.jobUrl || ''), description: String(j.description || '').slice(0, 3000),
            interval_amount: null, currency: 'USD', location: String(j.location || ''),
            date_posted: String(j.date || ''),
          });
        }
      }
      console.log(`  ${term}: +${Array.isArray(jobs) ? jobs.length : 0} (total ${liRaw.length})`);
      await sleep(600); // polite pacing against guest API
    }
  } catch (e) { console.log('  linkedin-guest skipped:', String((e as Error).message).slice(0, 120)); }
  console.log(`  linkedin-guest raw: ${liRaw.length}`);

  // 4. WorkingNomads JSON feed (dev category, remote-first platform)
  console.log('[4/8] WorkingNomads API...');
  let wnom: ScrapeResultJob[] = [];
  try {
    const d = (await fetchJson('https://www.workingnomads.com/api/exposed_jobs/')) as Array<Record<string, unknown>>;
    wnom = (Array.isArray(d) ? d : []).map((j) => ({
      title: String(j.title || ''), company: String(j.company_name || ''), site: 'workingnomads',
      job_url: String(j.url || ''), description: String(j.description || ''),
      interval_amount: null, currency: 'USD',
      location: String(j.location || '') || 'Remote Worldwide',
      date_posted: String(j.pub_date || ''),
    })).filter((j) => j.title && j.job_url);
    console.log(`  workingnomads: ${wnom.length}`);
  } catch (e) { console.log('  workingnomads skipped:', String((e as Error).message).slice(0, 100)); }

  // 5. JobBank candidates file (produced by scripts/jobbank_scrape.py when run)
  console.log('[5/8] JobBank candidates...');
  let jbRaw: ScrapeResultJob[] = [];
  try {
    const fsMod = await import('node:fs');
    const pathMod = await import('node:path');
    const jbFile = pathMod.join(process.cwd(), 'tmp', 'jobbank_candidates.json');
    if (fsMod.existsSync(jbFile)) {
      const rows = JSON.parse(fsMod.readFileSync(jbFile, 'utf8')) as Array<Record<string, unknown>>;
      jbRaw = (Array.isArray(rows) ? rows : []).map((j) => ({
        title: String(j.title || ''), company: String(j.company || ''), site: 'jobbank',
        job_url: String(j.url || ''), description: `${j.telework || 'Remote'} | ${j.posted || ''}`,
        interval_amount: null, currency: 'USD', location: String(j.location || '') || 'Canada',
        date_posted: null, // dates are "November 27, 2026" text — recency enforced in the scraper
      }));
      console.log(`  jobbank: ${jbRaw.length}`);
    } else {
      console.log('  jobbank: no candidates file (scraper not run)');
    }
  } catch (e) { console.log('  jobbank skipped:', String((e as Error).message).slice(0, 100)); }

  // 6. RemoteOK JSON API (all remote dev roles, fresh daily)
  console.log('[6/8] RemoteOK API...');
  let rok: ScrapeResultJob[] = [];
  try {
    const d = (await fetchJson('https://remoteok.com/api')) as Array<Record<string, unknown>>;
    const rows = Array.isArray(d) ? d.slice(1) : [];
    rok = rows.map((j) => ({
      title: String(j.position || ''), company: String(j.company || ''), site: 'remoteok',
      job_url: String(j.apply_url || ''), description: String(j.description || '').slice(0, 3000),
      interval_amount: null, currency: 'USD', location: String(j.location || 'Remote Worldwide'),
      date_posted: String(j.date || ''),
    })).filter((j) => j.title && j.job_url);
    console.log(`  remoteok: ${rok.length}`);
  } catch (e) { console.log('  remoteok skipped:', String((e as Error).message).slice(0, 100)); }

  // 4. Jobicy v2 API (geo-tagged)
  console.log('[7/8] Jobicy API...');
  let jicy: ScrapeResultJob[] = [];
  try {
    const d = (await fetchJson('https://jobicy.com/api/v2/remote-jobs?count=100&industry=dev')) as { jobs?: Array<Record<string, unknown>> };
    jicy = (d.jobs || []).map((j) => ({
      title: String(j.jobTitle || ''), company: String(j.companyName || ''), site: 'jobicy',
      job_url: String(j.url || ''), description: String(j.jobDescription || '').slice(0, 3000),
      interval_amount: null, currency: 'USD', location: ((Array.isArray(j.jobGeo) ? j.jobGeo : String(j.jobGeo || '').split(',')).map(s => s.trim())).join(', '),
      date_posted: String(j.pubDate || ''),
    })).filter((j) => j.title && j.job_url);
    console.log(`  jobicy: ${jicy.length}`);
  } catch (e) { console.log('  jobicy skipped:', String((e as Error).message).slice(0, 100)); }

  // 5. Gates
  console.log('[8/8] gates...');
  let pool: ScrapeResultJob[];
  if (LINKEDIN_ONLY) {
    pool = liRaw; // user ruling: LinkedIn guest is the only source
  } else {
    let p2 = [...raw, ...riverRaw, ...liRaw, ...wnom, ...jbRaw, ...rok, ...jicy];
    pool = p2;
  }
  const before = pool.length;
  pool = pool.filter((j) => {
    const age = ageHoursFromIso(j.date_posted ?? '');
    if (STRICT) return age !== null && age <= 72; // strict: recency must be verifiable
    return age === null || age <= EFFECTIVE_MAX_AGE_H; // missing date passes (cannot verify)
  });
  console.log(`  age <= ${EFFECTIVE_MAX_AGE_H}h: ${pool.length} (dropped ${before - pool.length})`);
  pool = applyBidRules(pool, profile.allowed_roles);
  pool = pool.filter((j) => isBidTitleFullyRemote(j.title));
  const HARD_LOCAL_REMOTE_FAIL =
    /\b(hybrid|on[- ]?site|in[- ]office|return to office|\brto\b|must (be|come|work) (in|on[- ]?site)|days? (per|a) week|3 days|office[- ]?based|office location|travel (to|onsite|on[- ]?site|required|as required)|occasional travel|some travel|relocation)\b/i;
  pool = pool.map((j) => ({ ...j, location: j.location || 'Remote' })).filter((j) => {
    const tier = isBidLocationEligible(j.location);
    if (STRICT) {
      // strict: Canada-tier postings ONLY, and the posting must actually read
      // remote — city-only tags (Toronto, Ontario, Canada) and hidden
      // hybrid/onsite/travel requirements fail here (posting implies local).
      const txt = `${j.title || ''} ${j.location || ''} ${j.description || ''}`.toLowerCase();
      if (HARD_LOCAL_REMOTE_FAIL.test(txt)) return false;
      if (tier !== 'canada') return false;
      // Remote evidence: location or description must explicit remote/WFH.
      const loc = (j.location || '').toLowerCase();
      const desc = (j.description || '').toLowerCase();
      return /\b(remote|wfh|work from home|fully remote|100% remote|anywhere|virtual)\b/.test(loc + ' ' + desc.slice(0, 800));
    }
    if (!tier) return false;
    (j as ScrapeResultJob & { __tier?: string }).__tier = tier;
    return true;
  });
  console.log(`  after role/company/desc/location gates: ${pool.length}`);

  // Client "never apply again" blocklist (client job controls). Same
  // normalization as the ENTERPRISE_COMPANIES matcher, so blocked companies
  // never re-enter the queue even when their scraper display name differs
  // ("Acme Inc." vs "acme"). Consulted BEFORE the resume-fit pass, and passed
  // into filterJobsByResume too when that pass runs.
  const blockedCompanies = new Set(
    (await db.listBlockedCompanies(PROFILE_ID)).map((b) => b.normalized_company)
  );
  if (blockedCompanies.size) {
    pool = pool.filter((j) => !isCompanyBlocked((j.company as string) || '', blockedCompanies));
    console.log(`  after client blocklist: ${pool.length} (${blockedCompanies.size} blocked companies)`);
  }

  if (DO_RESUME_FIT && profile.base_resume_text && pool.length) {
    const fit = await filterJobsByResume(pool, profile.base_resume_text, { blockedCompanies });
    console.log(`  resume fit: ${fit.length} (dropped ${pool.length - fit.length})`);
    pool = fit;
  }

  // Label tiers for the worker.
  for (const j of pool) {
    const tier = (j as ScrapeResultJob & { __tier?: string }).__tier;
    if (tier) j.description = `[Tier: ${TIER_LABEL[tier]}] ${j.description || ''}`.trim();
  }

  // 6. Insert
  console.log('dedupe + insert...');
  const run = await db.createScrapeRun({
    triggered_by: null, profile_ids: [PROFILE_ID], sites, search_terms: terms.slice(0, 12),
    location, results_wanted: pool.length, hours_old: Math.round(MAX_AGE_H), status: 'running',
    started_at: new Date().toISOString(),
  });
  let added = 0;
  if (pool.length) {
    const { fresh, skippedDuplicates } = await dedupeAndMap(pool, PROFILE_ID, run.id);
    const toInsert = fresh.slice(0, INSERT_CAP) as Job[];
    if (toInsert.length) added = (await db.createJobs(toInsert)).length;
    console.log(`  fresh: ${fresh.length} | dups: ${skippedDuplicates} | inserted: ${added}`);
  }
  await db.updateScrapeRun(run.id, { jobs_found: pool.length, jobs_added: added, status: 'completed' });
  console.log(`DONE. pool=${pool.length} added=${added}`);
}

main().catch((e) => { console.error('FAILED:', e); process.exit(1); });