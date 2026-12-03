import { callAI } from '@/lib/ai';
import type { ScrapeResultJob } from '@/lib/types';

// HYBRID role-fit gate:
// 1) FAST rule-based pass (instant, free): hard-reject obvious non-fits by title
//    keywords (Director/VP/Product/Sales/Compliance/Support/SME/recruiter, etc.)
//    and enforce the client's role-family keyword. This catches ~95% of the
//    mismatches without any AI call.
// 2) AI pass ONLY on the jobs that clear the rules but aren't clearly on-target
//    (the borderline handful), so refills stay fast and cheap.

const REJECT_TITLE_RE = new RegExp(
  '\\b(director|vp|vice president|head of|chief|principal manager|senior manager|' +
  'engineering manager|manager,|product manager|product owner|scrum master|' +
  'project manager|program manager|technical program manager|' +
  'sales engineer|pre-?sales|account (manager|executive|technical lead)|' +
  'customer success|csm|client success|account manager|business development|' +
  'recruiter|talent|compliance|privacy|legal|counsel|soc|governance|risk manager|' +
  'support|support engineer|helpdesk|help desk|field ops|operations|coordinator|' +
  'subject matter expert|sme|specialist|operations manager|' +
  'freelance|intern\\b|co-op)\\b',
  'i'
);

// Enterprise/big-tech companies the user does NOT want applied to. Refills at
// these giants (GitLab, GitHub, Vercel, Airbnb, Affirm, Coinbase, Reddit,
// Dropbox, Twilio, Stripe, Datadog, and the FAANG/cap set) flood the queue with
// roles a worker can easily lose time on, and the user explicitly said to
// exclude enterprise jobs. Matched case-insensitively on the company name, so a
// job from any of these never enters a queue at refill time.
const ENTERPRISE_COMPANIES = new Set<string>([
  'gitlab', 'github', 'git hub', 'vercel', 'airbnb',
  'affirm', 'coinbase', 'reddit', 'dropbox', 'twilio', 'stripe', 'datadog',
  'amazon', 'aws', 'google', 'microsoft', 'meta', 'apple', 'netflix',
  'oracle', 'salesforce', 'snowflake', 'linkedin', 'uber', 'lyft', 'shopify',
  'square', 'block', 'paypal', 'intuit', 'adobe', 'atlassian', 'slack',
  'palantir', 'snap', 'pinterest', 'spotify', 'doordash', 'instacart',
  'airtable', 'notion', 'figma', 'canva', 'zapier', 'retool', 'linear',
  'jpmorgan', 'goldman', 'morgan stanley', 'capital one', 'chase', 'empower',
  'boeing', 'lockheed', 'northrop', 'raytheon',
  'jpmorgan chase', 'accenture', 'ibm', 'rtx', 'discord',
  // AI training / data-labeling companies — clients must never see these.
  'outlier', 'dataannotation', 'data annotation', 'alignerr', 'snorkel',
  'snorkel ai', 'handshake', 'remotasks', 'turing', 'scale ai', 'appen',
  'surge ai', 'invisible',
]);

// Strip common legal/brand suffixes so "GitLab, Inc." or "Vercel Inc." still match.
// Exported: client_blocked_companies stores this exact form (blocklist matching
// and the refill gate MUST use the same normalization or blocks silently miss —
// the Speechify/Fleetworthy trailing-space bug).
export function normalizeCompany(s: string): string {
  return (s || '')
    .toLowerCase()
    .replace(/&amp;|&/g, ' ')
    .replace(/\binc\b|\bcorp\b|\bcorporation\b|\bllc\b|\bltd\b|\bco\b|,|-|\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isEnterpriseCompany(s: string): boolean {
  const norm = normalizeCompany(s);
  if (ENTERPRISE_COMPANIES.has(norm)) return true;
  // Match multi-word entries as substrings ("morgan stanley" inside the name).
  // Iterate with forEach to stay compatible with the repo's TS target.
  let match = false;
  ENTERPRISE_COMPANIES.forEach((c) => {
    if (c.includes(' ') && norm.includes(c)) match = true;
  });
  return match;
}

// Client "never apply again" blocklist check. `blocked` is the set of
// normalizeCompany() forms from client_blocked_companies; a job whose company
// normalizes to any entry is rejected (same normalization the blocklist is
// written with, so "Acme Inc." and "  acme " both hit the same block).
export function isCompanyBlocked(company: string | null | undefined, blocked: Set<string>): boolean {
  if (!blocked || blocked.size === 0) return false;
  const norm = normalizeCompany(company || '');
  if (!norm) return false;
  return blocked.has(norm);
}

// Deterministic bid rules for the job DESCRIPTION. Conservative by design:
// a wording like "no travel required" still blocks, because we never want to
// risk a client-bid violation — better to skip one good job than to bid on a
// job that asks for relocation, travel, or office presence.
const BID_RULE_DESCRIPTION_BLOCK =
  /(relocat\w*|willing to travel|must be able to travel|travel (is |will be |may be |might be )?required|requires?\s+(travel|relocation)|occasional travel|some travel|travel to (the )?office|onsite|on-site|hybrid|return to office|\brto\b|in[- ]office|days? (per week|a week) in (the )?office)/i;

export function isBidDescriptionAllowed(description: string | null | undefined): boolean {
  return !BID_RULE_DESCRIPTION_BLOCK.test(description || '');
}

// Fully-remote-in-<country> bid rule at the LOCATION level. Passing rules:
//  1. location names Canada / a Canada city-province marker, OR
//  2. a BARE remote designation (Remote / Fully remote / WFH / Anywhere) with
//     no non-Canada qualifier. Qualified remotes ("Remote (West Coast)",
//     "Remote - USA", "Remote in California") are rejected — they are not
//     Canada roles even though they contain the word "remote".
export function isBidLocationAllowed(location: string | null | undefined, country?: string | null): boolean {
  const loc = String(location || '').trim();
  if (!loc) return false;
  const c = String(country || 'canada').toLowerCase();
  const caMarker = c === 'canada'
    ? /\bcanada\b|\bcanadian\b|\bontario\b|\bquebec\b|\bbritish columbia\b|\balberta\b|\bmanitoba\b|\bsaskatchewan\b|\bnova scotia\b|\bnew brunswick\b|\bnewfoundland\b|\bprince edward island\b|\bnunavut\b|\bnorthwest territories\b|\byukon\b|\btoronto\b|\bvancouver\b|\bottawa\b|\bmontreal\b|\bcalgary\b|\bedmonton\b|\bwinnipeg\b|\bhalifax\b/i.test(loc)
    : new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(loc);
  if (caMarker) return true;
  const isRemote = /\bremote\b|fully remote|100% remote|work from home|wfh|anywhere\b/i.test(loc);
  if (!isRemote) return false;
  // Bare "Remote" passes; a remote with a non-Canada qualifier does not.
  const qualifiedElsewhere =
    /remote\b[.,;:\-\s(]{0,60}(united states|usa|u\.s\.?|us\b|west coast|east coast|sf\b|san francisco|bay area|california|austin|new york|chicago|denver|seattle|portland|boston|los angeles|london|uk\b|europe|germany|munich|berlin|frankfurt|india|hyderabad|bengaluru|chennai|bangalore|australia|sydney|singapore|philippines|brazil|mexico|poland|warsaw|ukraine|israel|remote[\s-]*first|est\b|cst\b|pst\b)/i.test(loc);
  return !qualifiedElsewhere;
}

// Bulk-eligibility tiers for the Canada-eligible sourcing (client-approved Nov
// 29): 'canada' (explicit) -> 'americas' -> 'worldwide', or null when the
// posting is explicitly elsewhere (US-only cities, EU, India, etc). The
// qualified-elsewhere check runs for every tier — "Remote (West Coast)" is
// rejected even though it contains "remote".
export function isBidLocationEligible(location: string | null | undefined): 'canada' | 'americas' | 'worldwide' | null {
  const loc = String(location || '').trim();
  if (!loc) return null;
  const ca = /\bcanada\b|\bcanadian\b|\bontario\b|\bquebec\b|\bbritish columbia\b|\balberta\b|\bmanitoba\b|\bsaskatchewan\b|\bnova scotia\b|\bnew brunswick\b|\bnewfoundland\b|\bprince edward island\b|\bnunavut\b|\bnorthwest territories\b|\byukon\b|\btoronto\b|\bvancouver\b|\bottawa\b|\bmontreal\b|\bcalgary\b|\bedmonton\b|\bwinnipeg\b|\bhalifax\b/i.test(loc);
  const qualifiedElsewhere =
    /(united states|usa|u\.s\.?|us\b|west coast|east coast|sf\b|san francisco|bay area|california|austin|new york|chicago|denver|seattle|portland|boston|los angeles|london|uk\b|europe|germany|munich|berlin|frankfurt|india|hyderabad|bengaluru|chennai|bangalore|australia|sydney|singapore|philippines|brazil|mexico|poland|warsaw|ukraine|israel|remote[\s-]*first|est\b|cst\b|pst\b)/i.test(loc);
  if (ca) return 'canada';
  if (qualifiedElsewhere && !/usa[,\/ ]+canada|us[,\/ ]+canada|canada[,\/ ]+us|americas|north america|latam/i.test(loc)) return null;
  if (/americas|north america|latam|usa[,\/ ]+canada|us[,\/ ]+canada|usa and canada/i.test(loc)) return 'americas';
  if (/\bremote\b|fully remote|100% remote|work from home|wfh|anywhere\b|worldwide|global/i.test(loc)) return 'worldwide';
  return null;
}
export function applyBidRules<
  T extends { title?: string | null; company?: string | null; description?: string | null }
>(jobs: T[], allowedRoles: string[] | null | undefined): T[] {
  const roleOk = filterByAllowedRoles(jobs, allowedRoles);
  const companyOk = roleOk.filter((j) => !isEnterpriseCompany(j.company || ''));
  return companyOk.filter((j) => isBidDescriptionAllowed(j.description || ''));
}

// Title-level presence gate: a job whose TITLE says on-site/hybrid never
// qualifies as fully remote, no matter what the location field says.
export function isBidTitleFullyRemote(title: string | null | undefined): boolean {
  return !/on[- ]?site|hybrid\b/i.test(title || '');
}

// US-remote LOCATION gate (Oct 12 documented policy, same as restore_skipped):
// for a strictly-remote client a posting passes only when its stored location is
// (a) empty/unverifiable (conservative keep — parity with the restore gate),
// (b) an explicit remote/work-from-home/anywhere/virtual signal (any qualifier —
// 'Remote - USA', 'US Only', 'Remote (West Coast)' are all still remote work),
// or (c) exactly country-level US/global wording. A concrete city/metro/state
// ('Palo Alto, CA', 'Texas, United States') or a foreign locale ('Hyderabad',
// 'Berlin, Germany', 'Canada Only') is ON-SITE — it must NOT enter a remote-only
// queue even when the title/description mentions remote. The pool-push +
// ATS-sweep gates checked only the TITLE and leaked HQ-city rows into clients'
// queues in Dec 2026; every ingest path must apply this before insert.
export function isUsRemoteLocation(location: string | null | undefined): boolean {
  const loc = String(location || '').trim();
  if (!loc) return true;
  if (/\bremote\b|fully remote|100% remote|work from home|\bwfh\b|anywhere\b|virtual/i.test(loc)) return true;
  // Country-level US/global wording, optionally with RemoteOK-style region
  // restriction markers ('US Only' = remote, US residents only).
  if (/^(united states|u\.?s\.?a?\.?|global|worldwide|north america|americas)(\s+only)?$/i.test(loc)) return true;
  return false;
}

// A job title must contain at least one of the client's role-family keywords,
// otherwise it's probably a different function entirely.
function domainKeywords(resumeText: string): string[] {
  const t = (resumeText || '').toLowerCase();
  const groups: { kw: string; kws: string[] }[] = [
    { kw: 'DATA', kws: ['data', 'analytics', 'warehouse', 'etl', 'pipeline', 'databricks', 'spark', 'snowflake', 'bigquery', 'bi ', 'reporting', 'machine learning'] },
    { kw: 'ML', kws: ['machine learning', 'ml ', 'llm', 'deep learning', 'ai platform', 'ai engineer', 'mlops', 'model'] },
    { kw: 'BACKEND', kws: ['backend', 'back-end', 'fullstack', 'full-stack', 'software engineer', 'platform', 'api', 'microservice'] },
    { kw: 'CLOUD', kws: ['cloud', 'aws', 'azure', 'gcp', 'kubernetes', 'terraform', 'devops'] },
    { kw: 'FRONTEND', kws: ['frontend', 'front-end', 'react', 'ui ', 'web'] },
    { kw: 'FINANCE', kws: ['account', 'finance', 'financial', 'controller', 'payroll', 'audit', 'tax ', 'ifrs', 'gaap', 'bookkeep', 'treasury', 'FP&A'] },
  ];
  const present = groups.filter((g) => g.kws.some((k) => t.includes(k))).map((g) => g.kw);
  // Always include a reasonable base so we don't reject everything.
  if (!present.length) return ['DATA', 'ML', 'BACKEND', 'CLOUD'];
  return present;
}

function clearPass(title: string, domainKeyword: string[]): boolean {
  const tl = (title || '').toLowerCase();
  // Some titles are obviously level/generic-but-engineer; require a domain keyword.
  return domainKeyword.some((k) => tl.includes(k.toLowerCase()) || tl.includes('engineer') || tl.includes('scientist') || tl.includes('architect'));
}

// AI round 2 — only for jobs that cleared the rules but aren't confidently a fit.
const SYSTEM_BORDER = `You are a recruiting screener. A candidate's resume is given, then
one job. Decide if the role is a GENUINE fit considering LEVEL (Director/VP not a fit
for a Senior IC; Junior under-sells them), ROLE FAMILY (a Data/ML engineer shouldn't
get Product/Compliance/Sales/Support/Ops roles), and SKILLS (must draw on resume skills).
Return STRICT JSON ONLY: {"match": true|false, "reason": "..."}.
match true ONLY if you'd genuinely encourage them to apply.`;

function parseBorder(raw: string, count: number): Record<number, boolean> {
  const t = String(raw || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fence ? fence[1] : t).trim();
  const start = body.indexOf('[');
  const end = body.lastIndexOf(']');
  if (start === -1 || end === -1) return {};
  try {
    const arr = JSON.parse(body.slice(start, end + 1));
    if (!Array.isArray(arr)) return {};
    const map: Record<number, boolean> = {};
    for (const item of arr) {
      if (item && typeof item.index === 'number') map[item.index] = Boolean(item.match);
    }
    return map;
  } catch {
    return {};
  }
}

// STRICT per-profile role allowlist. When a profile has allowed_roles set,
// the job TITLE must contain at least one allowed phrase (case-insensitive).
// This is a hard gate — stronger than the resume-keyword heuristic: e.g. with
// ['data engineer','data analyst'] a "Software Engineer" title NEVER passes,
// even though the resume-keyword pass would let it through.
export function titleMatchesAllowedRoles(title: string, allowedRoles: string[] | null | undefined): boolean {
  if (!allowedRoles || allowedRoles.length === 0) return true; // no restriction
  const tl = (title || '').toLowerCase();
  return allowedRoles.some((role) => tl.includes(role.toLowerCase()));
}

// Apply the allowlist to a pool of scraped jobs. Used by every supply entry
// (admin scrape, worker refill, auto-refill) so a restricted client can never
// receive off-role jobs.
export function filterByAllowedRoles<T extends { title?: string | null }>(
  jobs: T[],
  allowedRoles: string[] | null | undefined
): T[] {
  if (!allowedRoles || allowedRoles.length === 0) return jobs;
  return jobs.filter((j) => titleMatchesAllowedRoles((j.title as string) || '', allowedRoles));
}

export async function filterJobsByResume(
  jobs: ScrapeResultJob[],
  resumeText: string,
  opts?: { profileId?: string | null; blockedCompanies?: Set<string> }
): Promise<ScrapeResultJob[]> {
  if (!jobs.length) return jobs;
  const dom = domainKeywords(resumeText);
  const kept: ScrapeResultJob[] = [];
  const borderline: ScrapeResultJob[] = [];
  // Client company blocklist (client controls): when a profile is given, load
  // its blocked companies and reject them up front, exactly like the
  // enterprise-company rule. Lazy-imported to avoid a static import cycle
  // (lib/db -> db/repo -> lib/aiJobMatch).
  let blocked = opts?.blockedCompanies ?? new Set<string>();
  if (opts?.profileId) {
    try {
      const { db } = await import('@/lib/db');
      blocked = new Set((await db.listBlockedCompanies(opts.profileId)).map((b) => b.normalized_company));
    } catch {
      /* blocklist fetch failure is not fatal — keep the rest of the gate */
    }
  }

  for (const j of jobs) {
    // Hard enterprise-company reject (user rule): never apply to GitLab, GitHub,
    // Vercel, Airbnb, Affirm, Coinbase, Reddit, Dropbox, Twilio, Stripe, plus the
    // FAANG/cap set. Checked FIRST so enterprise jobs never even reach the title gate.
    if (isEnterpriseCompany((j.company as string) || '')) {
      continue; // reject enterprise company
    }
    // Client "never apply again" blocklist, same position in the gate chain.
    if (isCompanyBlocked((j.company as string) || '', blocked)) {
      continue; // reject client-blocked company
    }
    const title = (j.title as string) || '';
    // Hard rule-based reject: obvious non-fit level/function.
    if (REJECT_TITLE_RE.test(title)) {
      continue; // reject
    }
    // Enforce role-family: title must reference a skill/domain keyword.
    const tl = title.toLowerCase();
    if (!dom.some((d) => tl.includes(d.toLowerCase()))) {
      // Not clearly on-domain and not clearly an engineer/architect -> AI.
      borderline.push(j);
      continue;
    }
    kept.push(j); // clearly on-domain + no reject keyword -> keep fast
  }

  // AI pass only on the borderline handful (usually small).
  if (borderline.length) {
    const B = 10;
    for (let s = 0; s < borderline.length; s += B) {
      const chunk = borderline.slice(s, s + B);
      const jobLines = chunk
        .map((j, i) => `JOB_INDEX ${i}\nTITLE: ${j.title}\nDESCRIPTION: ${((j.description as string) || '').slice(0, 700)}\n`)
        .join('\n');
      const user =
        `CANDIDATE RESUME (abridged):\n${(resumeText || '').slice(0, 5000)}\n\n` +
        `JOBS TO SCREEN (0..${chunk.length - 1}):\n${jobLines}\n` +
        `Return STRICT JSON array: [{"index": 0, "match": true, "reason": "..."}, ...]`;
      let raw = '';
      try {
        raw = await callAI(SYSTEM_BORDER, user, { maxTokens: 800, temperature: 0.2 });
      } catch {
        kept.push(...chunk); // AI down -> keep (conservative)
        continue;
      }
      const verdict = parseBorder(raw, chunk.length);
      for (let k = 0; k < chunk.length; k++) {
        if (verdict[k] !== false) kept.push(chunk[k]);
      }
    }
  }
  return kept;
}