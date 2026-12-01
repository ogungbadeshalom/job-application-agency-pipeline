/**
 * Client sourcing rules — the compiler between a client's editable Rules
 * (profiles.sourcing_rules JSONB) and the pool-refill predicate.
 *
 * The rule set is the source of truth for "what jobs should I see". Every
 * rule is deterministic and cheap (regex/substring on title/company/location/
 * description) so refills can run over the whole JobPond pool in one pass.
 *
 * Shape:
 * {
 *   roles: string[],                 // whitelist phrases, ci substring on title
 *   exclude_roles: string[],         // veto phrases (win over roles)
 *   locations: string[],             // free-text geo hints; combined with
 *                                    // remote_only for the location gate
 *   remote_only: boolean,            // require remote evidence in loc+desc
 *   exclude_companies: string[],     // company vetoes (normalized match)
 *   gov_jobs: boolean,               // allow government roles (default false)
 *   max_age_days: number,            // hard age gate on the posting
 *   max_companies_per_run: number,   // unique-company cap per refill
 * }
 */
export interface SourcingRules {
  roles: string[];
  exclude_roles: string[];
  locations: string[];
  remote_only: boolean;
  exclude_companies: string[];
  gov_jobs: boolean;
  max_age_days: number;
  max_companies_per_run: number;
}

export const DEFAULT_RULES: SourcingRules = {
  roles: [],
  exclude_roles: [],
  locations: [],
  remote_only: true,
  exclude_companies: [],
  gov_jobs: false,
  max_age_days: 10,
  max_companies_per_run: 30,
};

/** Lenient parse of a JSONB rules blob; unknown/missing keys fall back. */
export function parseSourcingRules(raw: unknown): SourcingRules {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_RULES };
  const r = raw as Record<string, unknown>;
  const arr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
  const num = (v: unknown, d: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : d;
  };
  return {
    roles: arr(r.roles),
    exclude_roles: arr(r.exclude_roles),
    locations: arr(r.locations),
    remote_only: r.remote_only !== false,
    exclude_companies: arr(r.exclude_companies),
    gov_jobs: r.gov_jobs === true,
    max_age_days: num(r.max_age_days, DEFAULT_RULES.max_age_days),
    max_companies_per_run: num(r.max_companies_per_run, DEFAULT_RULES.max_companies_per_run),
  };
}

// Government/agency markers — vetoed unless gov_jobs is true.
const GOV_RE =
  /\b(government|govt|state of|city of|county of|\bcounty\b|federal|usda|usajobs|bureau of|department of|\barmy\b|\bnavy\b|air force|marines|public sector|municipal)\b/i;

// Remote-evidence blockers hidden in title/location/description.
const HIDDEN_REMOTE_FAIL =
  /\b(hybrid|on[- ]?site|in[- ]office|return to office|\brto\b|must (be|come|work) (in|on[- ]?site)|days? (per|a) week|3 days|office[- ]?based|office location|travel (to|onsite|on[- ]?site|required|as required)|occasional travel|some travel|relocation)\b/i;

// Foreign-country/region markers that disqualify when the rule targets a set
// of geos (US). Empty locations list = no geo restriction at all.
const FOREIGN_RE =
  /\b(canada|united kingdom|\buk\b|germany|india|poland|colombia|mexico|brazil|singapore|australia|emea|europe|latam|philippines|sweden|netherlands|denmark|spain|france|argentina|usa|united states|americas|north america)\b/i;

interface PoolJobLike {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  description?: string | null;
  date_posted?: string | number | null;
  first_seen?: string | number | null;
}

/** Normalize a company for equality compares (spaces, case, legal suffixes). */
export function normCompany(c: string): string {
  return c
    .replace(/\band\b|\bco\b|\binc\b|\bllc\b|\bltd\b|\bcorp\b|\bcorp\.?\b|\binc\.?\b/gi, ' ')
    .replace(/[^\w\d]+/g, ' ')
    .trim()
    .toLowerCase();
}

const DAY_MS = 86_400_000;

/**
 * Build the per-job predicate from parsing the rules. Returns a function
 * `(job, now) => string | null` where null = pass and a string = reject reason
 * (for debugging/UI feedback).
 */
export function compileRules(raw: unknown) {
  const rules = parseSourcingRules(raw);
  const rolePhrases = rules.roles.map((r) => r.toLowerCase());
  const exclPhrases = rules.exclude_roles.map((r) => r.toLowerCase());
  const companyVetoes = new Set(rules.exclude_companies.map(normCompany));
  const wantsUs = rules.locations.some((l) =>
    /united states|usa|americas|north america|\bus[\s,./-]?remote/i.test(l)
  );

  return function predicate(job: PoolJobLike, now = Date.now()): string | null {
    const title = (job.title || '').trim();
    const company = (job.company || '').trim();
    const location = (job.location || '').toLowerCase();
    const description = (job.description || '').slice(0, 800).toLowerCase();
    const blob = `${title} ${company} ${job.description || ''}`.toLowerCase();

    if (!title || !company) return 'missing title or company';

    // Age gate — first_seen is the pool's arrival stamp; date_posted wins
    // when present (both ISO strings or epoch seconds).
    const when = job.date_posted ?? job.first_seen;
    if (when) {
      let ms = 0;
      if (typeof when === 'number') ms = when < 1e12 ? when * 1000 : when;
      else ms = Date.parse(when);
      if (Number.isFinite(ms) && now - ms > rules.max_age_days * DAY_MS) {
        return `older than ${rules.max_age_days}d`;
      }
    }

    // Company vetoes (normalized, cheapest first).
    if (companyVetoes.has(normCompany(company))) return 'company vetoed';

    // Role rules: a whitelist phrase must match, an exclude phrase must not.
    if (rolePhrases.length && !rolePhrases.some((p) => title.toLowerCase().includes(p))) {
      return 'role not in whitelist';
    }
    if (exclPhrases.some((p) => title.toLowerCase().includes(p))) return 'role excluded';

    // Government veto.
    if (!rules.gov_jobs && GOV_RE.test(`${company} ${title}`)) return 'government role';

    // Hidden remote blockers (hybrid/onsite/travel) always veto.
    if (HIDDEN_REMOTE_FAIL.test(blob)) return 'hybrid/onsite/travel';

    // Location gate.
    if (rules.locations.length) {
      if (wantsUs) {
        // For US-targeted rules: reject explicit foreign markers unless the
        // posting also names the US; require remote evidence when remote_only.
        const foreign = FOREIGN_RE.test(location) && !/(united states|\busa\b|americas|north america)/i.test(location);
        if (foreign) return 'foreign location';
      } else if (!rules.locations.some((l) => location.includes(l.toLowerCase()))) {
        return 'location mismatch';
      }
    }
    if (rules.remote_only) {
      const hasRemote = /\b(remote|wfh|work from home|fully remote|100% remote|anywhere|virtual)\b/.test(
        `${location} ${description}`
      );
      if (!hasRemote) return 'no remote evidence';
    }
    return null;
  };
}

/** Pick up to max unique companies from a candidate list (stable order). */
export function capUniqueCompanies<T extends PoolJobLike>(jobs: T[], max: number): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const j of jobs) {
    const key = normCompany(j.company || '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(j);
    if (out.length >= max) break;
  }
  return out;
}