// Postgres-backed data access. Implements the same `db` interface the app's
// pages and API routes call, but executes SQL against Postgres.
//
// Column notes (schema.sql):
//   - users.password_hash  (not exposed to UI)
//   - profiles.base_resume_path  (was base_resume_url)
//   - jobs.tailored_resume_pdf_path (was tailored_resume_pdf_url)
//
// Row mappers convert DB rows to the domain types in lib/types.ts so call
// sites stay unchanged.

import { all, one, query } from './pool';
import { encryptSecret, decryptSecret } from '../lib/crypto';
import { randomBytes } from 'node:crypto';
import { callAI, RESUME_TAILOR_SYSTEM } from '../lib/ai';
import { enforceExperienceVariation } from '../lib/resume-variation';
import { renderResumePdf, type ResumeData, type ResumePreset } from '../lib/resume-pdf';
import { newStoragePath, writeStorage } from '../lib/storage';
import type { StructuredResume } from '../lib/resume-presets';
import { normalizeCompany } from '../lib/aiJobMatch';
import type {
  AppConfig,
  AtsScore,
  ClientBlockedCompany,
  ClientDecision,
  ClientDecisionAction,
  Job,
  JobStatus,
  ListJobsFilter,
  Profile,
  ProfilePreset,
  QuestionSnippet,
  ScrapeRun,
  ScrapeTask,
  User,
  Complaint,
  ComplaintStatus,
} from '../lib/types';

// Long random bearer token for the proof-capture extension (URL-safe base62).
export function generateProofToken(): string {
  return randomBytes(24).toString('base64url'); // 32 chars, high entropy
}

// --- text sanitation -------------------------------------------------------
// Postgres rejects NUL (0x00) bytes in text columns ("invalid byte sequence for
// encoding UTF8", sqlstate 22021). Resume/PDF text extraction and scraped
// HTML->text can leak NULs in (pdf-parse/mammoth/JobSpy). Verified empirically:
// NUL is the ONLY byte PG rejects (all other C0 controls and lone surrogates
// are accepted), and lone surrogates are safely encoded to U+FFFD by the pg
// driver — so we strip NUL ONLY. Stripping more (e.g. surrogate-pair ranges)
// would corrupt legitimate emoji/non-BMP text.
const NUL_BYTE = /\u0000/g;

function cleanText(value: unknown): unknown {
  if (typeof value !== 'string' || !value.includes('\u0000')) return value;
  return value.replace(NUL_BYTE, '');
}

// --- row -> domain mappers ------------------------------------------------
function mapUser(r: Record<string, unknown>): User {
  return {
    id: r.id as string,
    email: r.email as string,
    role: r.role as User['role'],
    full_name: r.full_name as string,
    profile_id: (r.profile_id as string) ?? null,
    accent: (r.accent as string) ?? '',
    avatar_url: (r.avatar_url as string) ?? null,
    disabled_at: r.disabled_at ? (r.disabled_at as Date).toISOString() : null,
    created_at: (r.created_at as Date).toISOString(),
    is_demo: !!r.is_demo,
  };
}

function mapProfile(r: Record<string, unknown>): Profile {
  return {
    id: r.id as string,
    name: r.name as string,
    email: r.email as string,
    assigned_worker_id: (r.assigned_worker_id as string) ?? null,
    base_resume_url: (r.base_resume_path as string) ?? null, // map path -> domain url field
    base_resume_text: (r.base_resume_text as string) ?? null,
    resume_design: (r.resume_design as string) ?? 'classic',
    resume_data: (r.resume_data as StructuredResume | null) ?? null,
    scrape_search_terms: r.scrape_search_terms as unknown as string[],
    scrape_location: (r.scrape_location as string) ?? null,
    scrape_sites: r.scrape_sites as unknown as string[],
    scrape_results_wanted: r.scrape_results_wanted as number,
    scrape_hours_old: r.scrape_hours_old as number,
    presets: (r.presets as unknown as ProfilePreset[]) ?? [],
    jobs_per_week: r.jobs_per_week as number ?? 20,
    allow_resume_download: (r.allow_resume_download as boolean) ?? true,
    allowed_roles: (r.allowed_roles as string[] | null) ?? [],
    blocked_boards: (r.blocked_boards as string[] | null) ?? [],
    sourcing_rules: (r.sourcing_rules as Record<string, unknown> | null) ?? {},
    auto_refill: r.auto_refill !== false,
    deleted_at: r.deleted_at ? (r.deleted_at as Date).toISOString() : null,
    created_at: (r.created_at as Date).toISOString(),
    updated_at: (r.updated_at as Date).toISOString(),
  };
}

// Strip tracking/query noise from a job URL so dedup treats the same posting
// (e.g. with/without ?utm_source or ?gh_src) as identical, without over-blocking
// genuinely different jobs. Missing/empty URLs normalize to a sentinel so they
// never throw (non-string job_url would crash JSON.parse/dedup upstream and
// abort a whole refill) and never collide with a real URL's key.
const EMPTY_URL = '__no_url__';
function normalizeJobURL(url: string): string {
  if (typeof url !== 'string' || url.trim() === '') return EMPTY_URL;
  try {
    const u = new URL(url);
    const keys = Array.from(u.searchParams.keys());
    const keep = keys.filter(
      (k) => !/^(utm_|source|gh_|sc_|mc_|spm_)/i.test(k) && k !== 'ref'
    );
    u.search = keep.length ? keep.map((k) => `${k}=${u.searchParams.get(k)}`).join('&') : '';
    // strip trailing slash + hash
    u.hash = '';
    let s = u.toString();
    s = s.replace(/\/+$/, '');
    return s;
  } catch {
    return url.replace(/[#?].*$/, '').replace(/\/+$/, '');
  }
}

function mapScrapeTask(r: Record<string, unknown>): ScrapeTask {
  return {
    id: r.id as string,
    profile_id: r.profile_id as string,
    sites: (r.sites as string[]) || [],
    search_terms: (r.search_terms as string[]) || [],
    location: (r.location as string) || 'Remote',
    results_wanted: (r.results_wanted as number) ?? 60,
    hours_old: (r.hours_old as number) ?? 168,
    is_remote: Boolean(r.is_remote),
    remove_easy_apply: Boolean(r.remove_easy_apply),
    status: (r.status as ScrapeTask['status']) || 'pending',
    claimed_at: (r.claimed_at as Date | null)?.toISOString() ?? null,
    completed_at: (r.completed_at as Date | null)?.toISOString() ?? null,
    jobs_found: (r.jobs_found as number) ?? 0,
    jobs_added: (r.jobs_added as number) ?? 0,
    error_message: (r.error_message as string | null) ?? null,
    created_at: (r.created_at as Date).toISOString(),
  };
}

function mapJob(r: Record<string, unknown>): Job {
  return {
    id: r.id as string,
    profile_id: r.profile_id as string,
    title: r.title as string,
    company: r.company as string,
    board: r.board as string,
    url: r.url as string,
    description: r.description as string,
    compensation_min: (r.compensation_min as number) ?? null,
    compensation_max: (r.compensation_max as number) ?? null,
    compensation_currency: (r.compensation_currency as string) ?? null,
    location: (r.location as string) ?? null,
    status: r.status as JobStatus,
    tailored_resume: (r.tailored_resume as string) ?? null,
    tailored_resume_pdf_url: (r.tailored_resume_pdf_path as string) ?? null,
    submitted_at: r.submitted_at ? (r.submitted_at as Date).toISOString() : null,
    proof_of_submission: (r.proof_of_submission as string) ?? null,
    notes: (r.notes as string) ?? null,
    scrape_run_id: (r.scrape_run_id as string) ?? null,
    verified_remote: Boolean(r.verified_remote),
    easy_apply: Boolean(r.easy_apply),
    tailor_status: (r.tailor_status as string | null) ?? null,
    tailor_error: (r.tailor_error as string | null) ?? null,
    redo_requested_at: r.redo_requested_at ? (r.redo_requested_at as Date).toISOString() : null,
    redo_reason: (r.redo_reason as string | null) ?? null,
    redo_note: (r.redo_note as string | null) ?? null,
    redo_resolved_at: r.redo_resolved_at ? (r.redo_resolved_at as Date).toISOString() : null,
    redo_resolved_by: (r.redo_resolved_by as string | null) ?? null,
    reason_string: (r.reason_string as string | null) ?? null,
    run_id: (r.run_id as string | null) ?? null,
    client_vetoed_at: r.client_vetoed_at ? (r.client_vetoed_at as Date).toISOString() : null,
    vetoed: Boolean(r.client_vetoed_at),
    created_at: (r.created_at as Date).toISOString(),
    updated_at: (r.updated_at as Date).toISOString(),
    last_viewed_at: r.last_viewed_at ? (r.last_viewed_at as Date).toISOString() : null,
    is_new: isNewJob(r.created_at),
    ats_score: r.ats_score != null ? (r.ats_score as number) : null,
    ats_feedback: r.ats_feedback ? (r.ats_feedback as AtsScore) : null,
  };
}

// A job is flagged "NEW" if created within the last 24h (genuinely fresh scrape
// — NOT everything in the queue). Narrowed from 2 days so the badge stays a real
// "just landed" signal; previously nearly every row was new, which diluted it.
const NEW_WINDOW_MS = 24 * 60 * 60 * 1000;
function isNewJob(createdAt: unknown): boolean {
  if (!createdAt) return false;
  const t = typeof createdAt === 'string' ? new Date(createdAt) : (createdAt as Date);
  if (Number.isNaN(t.getTime())) return false;
  return Date.now() - t.getTime() < NEW_WINDOW_MS;
}

// Slim mapper for list views. We deliberately do NOT ship description /
// tailored_resume / proof_of_submission text to the browser (they're megabytes on
// a large queue and the tables never render the raw text). The heavy columns are
// instead collapsed to a ONE-CHAR truthy sentinel (' ') when present, so the UI's
// `!!field` truthiness checks (login, progress dots, "tailored?" indicators) keep
// working unchanged — while the serialized payload drops by ~94%.
function mapJobSlim(r: Record<string, unknown>): Job {
  const hasTailored = Boolean(r.has_tailored_resume);
  const hasProof = Boolean(r.has_proof_of_submission);
  return {
    id: r.id as string,
    profile_id: r.profile_id as string,
    title: r.title as string,
    company: r.company as string,
    board: r.board as string,
    url: r.url as string,
    description: '', // not sent — presence tracked via has_description if needed
    compensation_min: (r.compensation_min as number) ?? null,
    compensation_max: (r.compensation_max as number) ?? null,
    compensation_currency: (r.compensation_currency as string) ?? null,
    location: (r.location as string) ?? null,
    status: r.status as JobStatus,
    tailored_resume: hasTailored ? ' ' : null,
    tailored_resume_pdf_url: null,
    submitted_at: r.submitted_at ? (r.submitted_at as Date).toISOString() : null,
    proof_of_submission: hasProof ? ' ' : null,
    notes: (r.notes as string) ?? null,
    scrape_run_id: (r.scrape_run_id as string) ?? null,
    verified_remote: Boolean(r.verified_remote),
    easy_apply: Boolean(r.easy_apply),
    tailor_status: (r.tailor_status as string | null) ?? null,
    reason_string: (r.reason_string as string | null) ?? null,
    run_id: (r.run_id as string | null) ?? null,
    client_vetoed_at: r.client_vetoed_at ? (r.client_vetoed_at as Date).toISOString() : null,
    vetoed: Boolean(r.client_vetoed_at),
    created_at: (r.created_at as Date).toISOString(),
    updated_at: (r.updated_at as Date).toISOString(),
    last_viewed_at: r.last_viewed_at ? (r.last_viewed_at as Date).toISOString() : null,
    is_new: isNewJob(r.created_at),
  };
}

function mapBlockedCompany(r: Record<string, unknown>): ClientBlockedCompany {
  return {
    id: r.id as string,
    profile_id: r.profile_id as string,
    company: (r.company as string) ?? '',
    normalized_company: (r.normalized_company as string) ?? '',
    blocked_by: (r.blocked_by as string | null) ?? null,
    blocked_at: (r.blocked_at as Date).toISOString(),
  };
}

function mapClientDecision(r: Record<string, unknown>): ClientDecision {
  return {
    id: r.id as string,
    profile_id: r.profile_id as string,
    job_id: (r.job_id as string | null) ?? null,
    company: (r.company as string | null) ?? null,
    action: r.action as ClientDecisionAction,
    note: (r.note as string | null) ?? null,
    decided_by: (r.decided_by as string | null) ?? null,
    created_at: (r.created_at as Date).toISOString(),
  };
}

function mapScrapeRun(r: Record<string, unknown>): ScrapeRun {
  return {
    id: r.id as string,
    triggered_by: (r.triggered_by as string) ?? null,
    profile_ids: r.profile_ids as unknown as string[],
    sites: r.sites as unknown as string[],
    search_terms: r.search_terms as unknown as string[],
    location: (r.location as string) ?? null,
    results_wanted: r.results_wanted as number,
    hours_old: r.hours_old as number,
    status: r.status as ScrapeRun['status'],
    jobs_found: r.jobs_found as number,
    jobs_added: r.jobs_added as number,
    skipped_duplicates: (r.skipped_duplicates as number) ?? 0,
    truncated_by_batch_cap: (r.truncated_by_batch_cap as number) ?? 0,
    error_message: (r.error_message as string) ?? null,
    started_at: r.started_at ? (r.started_at as Date).toISOString() : null,
    completed_at: r.completed_at ? (r.completed_at as Date).toISOString() : null,
    created_at: (r.created_at as Date).toISOString(),
  };
}

function mapSnippet(r: Record<string, unknown>): QuestionSnippet {
  return {
    id: r.id as string,
    profile_id: r.profile_id as string,
    question: r.question as string,
    answer: r.answer as string,
    use_count: r.use_count as number,
    created_at: (r.created_at as Date).toISOString(),
  };
}

// --- Postgres-backed db object consumed by pages and API routes ------------
// --- auto-tailor helpers (mirror backfill_all_missing_resumes.ts) ----------
function capText(s: string, n: number): string {
  return s && s.length > n ? s.slice(0, n) + '\n…' : s;
}

function parseResumeJson(raw: string): ResumeData {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  if (start === -1) throw new Error('no object found');
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') inStr = !inStr;
    if (!inStr) {
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
  }
  if (end === -1) throw new Error('unbalanced braces');
  const obj = JSON.parse(text.slice(start, end));
  const toArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : [];
  return {
    name: String(obj.name || '').trim(),
    title: String(obj.title || '').trim(),
    contact: String(obj.contact || '').trim(),
    summary: toArr(obj.summary),
    experience: Array.isArray(obj.experience)
      ? obj.experience
          .map((e: any) => ({
            role: String(e?.role || '').trim(),
            company: String(e?.company || '').trim(),
            dates: String(e?.dates || '').trim(),
            bullets: toArr(e?.bullets),
          }))
          .filter((r: any) => r.company || r.role)
      : [],
    education: Array.isArray(obj.education)
      ? obj.education
          .map((e: any) => ({
            school: String(e?.school || '').trim(),
            degree: String(e?.degree || '').trim(),
            dates: String(e?.dates || '').trim(),
            detail: String(e?.detail || '').trim(),
          }))
          .filter((r: any) => r.school || r.degree)
      : [],
    certifications: Array.isArray(obj.certifications)
      ? obj.certifications
          .map((c: any) => ({
            name: String(c?.name || '').trim(),
            issuer: String(c?.issuer || '').trim(),
            year: String(c?.year || '').trim(),
          }))
          .filter((r: any) => r.name)
      : [],
    skills: toArr(obj.skills),
  };
}

function buildResumeText(d: ResumeData): string {
  const lines: string[] = [d.name, d.title, d.contact, '', 'SUMMARY', ...d.summary, 'EXPERIENCE'];
  for (const e of d.experience) {
    lines.push(`${e.role} - ${e.company} (${e.dates})`);
    lines.push(...e.bullets.map((b) => `- ${b}`));
  }
  if (d.education && d.education.length) {
    lines.push('EDUCATION');
    for (const e of d.education) lines.push(`${e.degree} - ${e.school} (${e.dates})${e.detail ? ` - ${e.detail}` : ''}`);
  }
  if (d.certifications && d.certifications.length) {
    lines.push('CERTIFICATIONS');
    for (const c of d.certifications) lines.push(`${c.name}${c.issuer ? ` - ${c.issuer}` : ''}${c.year ? ` (${c.year})` : ''}`);
  }
  lines.push('SKILLS', ...d.skills);
  return lines.join('\n');
}

export const db = {
  // users
  async listUsers(): Promise<User[]> {
    const rows = await all('select * from users order by created_at asc');
    return rows.map(mapUser);
  },
  async getUser(id: string): Promise<User | null> {
    const row = await one('select * from users where id = $1', [id]);
    return row ? mapUser(row) : null;
  },
  async getUserByEmail(email: string): Promise<User | null> {
    const row = await one('select * from users where lower(email) = lower($1)', [email]);
    return row ? mapUser(row) : null;
  },
  async createUser(input: {
    email: string;
    role: User['role'];
    full_name: string;
    password_hash?: string;
    profile_id?: string | null;
  }): Promise<User> {
    const row = await one(
      `insert into users (email, password_hash, role, full_name, profile_id)
       values ($1, $2, $3, $4, $5) returning *`,
      [
        input.email,
        input.password_hash ?? '',
        input.role,
        input.full_name ?? '',
        input.profile_id ?? null,
      ]
    );
    return mapUser(row!);
  },
  async updateUser(
    id: string,
    patch: { password_hash?: string; full_name?: string; email?: string; accent?: string }
  ): Promise<User | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) {
        params.push(v);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (sets.length === 0) return this.getUser(id);
    params.push(id);
    const row = await one(
      `update users set ${sets.join(', ')} where id = $${params.length} returning *`,
      params
    );
    return row ? mapUser(row) : null;
  },
  // Set just the user's accent color preference ('' = default). Used by the
  // per-user Settings → Appearance control.
  async setAccent(id: string, accent: string): Promise<User | null> {
    return this.updateUser(id, { accent });
  },
  async disableUser(id: string): Promise<User | null> {
    const row = await one(
      `update users set disabled_at = now() where id = $1 returning *`,
      [id]
    );
    return row ? mapUser(row) : null;
  },
  async enableUser(id: string): Promise<User | null> {
    const row = await one(
      `update users set disabled_at = null where id = $1 returning *`,
      [id]
    );
    return row ? mapUser(row) : null;
  },

  // Auth helper: fetch a user's raw row INCLUDING disabled_at (never expose
  // via the public getUser). Used only by the Credentials authorize(). Returns
  // null for disabled users so they can't log in.
  async getAuthUserByEmail(email: string): Promise<{
    id: string;
    email: string;
    password_hash: string;
    role: User['role'];
    full_name: string;
    accent: string;
    is_demo: boolean;
  } | null> {
    const row = await one(
      `select * from users where lower(email) = lower($1) and disabled_at is null`,
      [email]
    );
    if (!row) return null;
    return {
      id: row.id as string,
      email: row.email as string,
      password_hash: row.password_hash as string,
      role: row.role as User['role'],
      full_name: row.full_name as string,
      accent: (row.accent as string) ?? '',
      is_demo: !!(row as { is_demo?: boolean }).is_demo,
    };
  },

  // profiles
  async listProfiles(): Promise<Profile[]> {
    // Exclude soft-deleted profiles from normal lists.
    const rows = await all(
      'select * from profiles where deleted_at is null order by created_at asc'
    );
    return rows.map(mapProfile);
  },
  async getProfile(id: string): Promise<Profile | null> {
    const row = await one('select * from profiles where id = $1', [id]);
    return row ? mapProfile(row) : null;
  },
  // Client sourcing rules (Rules tab). Writes sourcing_rules and mirrors the
  // legacy fields the old refill paths still read, so nothing breaks.
  async updateSourcingRules(
    id: string,
    rules: Record<string, unknown>,
    legacy: { allowed_roles: string[]; scrape_location: string | null; scrape_search_terms: string[] }
  ): Promise<void> {
    await query(
      `update profiles set
         sourcing_rules = $2::jsonb,
         allowed_roles = $3::text[],
         scrape_location = $4,
         scrape_search_terms = $5::text[],
         updated_at = now()
       where id = $1`,
      [id, JSON.stringify(rules), legacy.allowed_roles, legacy.scrape_location, legacy.scrape_search_terms]
    );
  },
  async setProfilePresets(id: string, presets: ProfilePreset[]): Promise<void> {
    await query(
      'update profiles set presets = $2::jsonb, updated_at = now() where id = $1',
      [id, JSON.stringify(presets)]
    );
  },
  async getProfileByWorker(workerId: string): Promise<Profile | null> {
    // Primary client (kept for landing/avatar routing). Full set is in
    // listProfilesByWorker.
    const row = await one(
      `select p.* from worker_clients wc
         join profiles p on p.id = wc.profile_id
        where wc.worker_user_id = $1 and wc.is_primary and p.deleted_at is null
        limit 1`,
      [workerId]
    );
    return row ? mapProfile(row) : null;
  },
  // ALL client profiles a worker currently handles (Option B join table).
  async listProfilesByWorker(workerId: string): Promise<Profile[]> {
    const rows = await all(
      `select p.* from worker_clients wc
         join profiles p on p.id = wc.profile_id
        where wc.worker_user_id = $1 and p.deleted_at is null
        order by wc.is_primary desc, p.name asc`,
      [workerId]
    );
    return rows.map(mapProfile);
  },
  // Hermes: saved-job count per profile for a worker (powers the app's connect
  // -> pick-profile picker so each client row shows how many are ready to run).
  async savedCountsByWorker(workerId: string): Promise<Record<string, number>> {
    const rows = await all(
      `select p.id as profile_id, coalesce(count(j.id), 0)::int as saved_count
         from worker_clients wc
         join profiles p on p.id = wc.profile_id
         left join jobs j on j.profile_id = p.id and j.status = 'saved'
        where wc.worker_user_id = $1 and p.deleted_at is null
        group by p.id`,
      [workerId]
    );
    const m: Record<string, number> = {};
    for (const r of rows) m[r.profile_id as string] = (r.saved_count as number) ?? 0;
    return m;
  },
  // True if this profile is in the worker's assigned client set.
  async workerHasClient(workerId: string, profileId: string): Promise<boolean> {
    const row = await one(
      'select 1 from worker_clients where worker_user_id = $1 and profile_id = $2',
      [workerId, profileId]
    );
    return !!row;
  },
  // Assign (or import) a client to a worker. If first assignment, make primary.
  async assignClient(workerId: string, profileId: string): Promise<void> {
    await query(
      `insert into worker_clients (worker_user_id, profile_id, is_primary)
       values ($1, $2, (select not exists(
         select 1 from worker_clients where worker_user_id = $1)))
       on conflict (worker_user_id, profile_id)
       do nothing`,
      [workerId, profileId]
    );
    // Mirror the primary onto profiles.assigned_worker_id for the first/primary.
    await query(
      `update profiles set assigned_worker_id = $1
        where id = $2 and (assigned_worker_id is null or assigned_worker_id = $1)`,
      [workerId, profileId]
    );
  },
  // Remove a client from a worker (swap = unassign A, assign B). Clears the
  // primary pointer if it pointed at the removed client.
  async unassignClient(workerId: string, profileId: string): Promise<void> {
    const row = await one(
      'select is_primary from worker_clients where worker_user_id = $1 and profile_id = $2',
      [workerId, profileId]
    );
    await query(
      'delete from worker_clients where worker_user_id = $1 and profile_id = $2',
      [workerId, profileId]
    );
    if (row && row.is_primary) {
      await query(
        'update profiles set assigned_worker_id = null where id = $1 and assigned_worker_id = $2',
        [profileId, workerId]
      );
    }
  },
  // All (worker_id -> profile_ids[]) assignments for the admin assign UI.
  async listWorkerAssignments(): Promise<Record<string, string[]>> {
    const rows = await all(
      `select worker_user_id, profile_id
         from worker_clients
         where (worker_user_id, profile_id) in (
           select wc.worker_user_id, wc.profile_id
           from worker_clients wc join profiles p on p.id = wc.profile_id
           where p.deleted_at is null)`
    );
    const out: Record<string, string[]> = {};
    for (const r of rows as { worker_user_id: string; profile_id: string }[]) {
      (out[r.worker_user_id] ||= []).push(r.profile_id);
    }
    return out;
  },
  // Proof-capture extension: get a worker's API token (for showing in Settings).
  async getProofToken(userId: string): Promise<string | null> {
    const row = await one<{ proof_token: string | null }>(
      'select proof_token from users where id = $1', [userId]
    );
    return row?.proof_token ?? null;
  },
  // Proof-capture extension: generate (or rotate) a worker's API token.
  async rotateProofToken(userId: string): Promise<string> {
    const token = generateProofToken();
    await query(
      `update users set proof_token = $1 where id = $2`,
      [token, userId]
    );
    return token;
  },
  // Proof-capture extension: resolve a bearer token to the worker's user id.
  async resolveProofToken(token: string): Promise<string | null> {
    const row = await one<{ id: string }>(
      'select id from users where proof_token = $1 and role = \'worker\' and disabled_at is null',
      [token]
    );
    return row?.id ?? null;
  },
  // Soft-delete a client profile: hide from lists but keep jobs/history.
  async deleteProfile(id: string): Promise<Profile | null> {
    // Detach the worker link too (they may be reassigned).
    const row = await one(
      `update profiles set deleted_at = now(), assigned_worker_id = null where id = $1 returning *`,
      [id]
    );
    return row ? mapProfile(row) : null;
  },
  // Hard-delete a user account (workers; also used by admin "delete people").
  async deleteUser(id: string): Promise<boolean> {
    await query('delete from users where id = $1', [id]);
    return true;
  },
  // Weekly stats for a worker's assigned client (current ISO week Mon-Sun).
  // applied = jobs marked applied this week; skipped = jobs skipped this week.
  // Anchored on `status_changed_at` (set only when status changes) so a mere
  // view or a late notes/proof edit can't roll a job into the current week.
  async getWorkerWeeklyStats(profileId: string | string[], weekStart: Date): Promise<{
    applied: number;
    skipped: number;
  }> {
    const ids = Array.isArray(profileId) ? profileId : [profileId];
    const row = await one(
      `select
         count(*) filter (where status = 'applied') ::int as applied,
         count(*) filter (where status = 'skipped') ::int as skipped
       from jobs
       where profile_id = ANY($1::uuid[]) and status_changed_at >= $2`,
      [ids, weekStart.toISOString()]
    );
    return {
      applied: (row?.applied as number) ?? 0,
      skipped: (row?.skipped as number) ?? 0,
    };
  },
  // Per-client weekly stats for a worker's assigned profiles (current ISO
  // week Mon-Sun). Returns a map keyed by profile_id so the queue's client
  // switcher can show each client's own applied/skipped for the week.
  async getWorkerWeeklyStatsByClient(
    profileIds: string[],
    weekStart: Date
  ): Promise<Record<string, { applied: number; skipped: number }>> {
    const rows = await all(
      `select profile_id,
              count(*) filter (where status = 'applied') ::int as applied,
              count(*) filter (where status = 'skipped') ::int as skipped
         from jobs
        where profile_id = ANY($1::uuid[]) and status_changed_at >= $2
        group by profile_id`,
      [profileIds, weekStart.toISOString()]
    );
    const out: Record<string, { applied: number; skipped: number }> = {};
    for (const r of rows as { profile_id: string; applied: number; skipped: number }[]) {
      out[r.profile_id] = { applied: r.applied ?? 0, skipped: r.skipped ?? 0 };
    }
    return out;
  },
  async createProfile(input: Partial<Profile>): Promise<Profile> {
    const row = await one(
      `insert into profiles
         (name, email, assigned_worker_id, base_resume_path, base_resume_text,
          scrape_search_terms, scrape_location, scrape_sites, scrape_results_wanted, scrape_hours_old)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [
        cleanText(input.name) ?? 'Untitled',
        cleanText(input.email) ?? '',
        input.assigned_worker_id ?? null,
        input.base_resume_url ?? null,
        cleanText(input.base_resume_text) ?? null,
        (input.scrape_search_terms ?? []).map(cleanText) as string[],
        cleanText(input.scrape_location) ?? null,
        input.scrape_sites ?? [],
        input.scrape_results_wanted ?? 100,
        input.scrape_hours_old ?? 72,
      ]
    );
    return mapProfile(row!);
  },
  async updateProfile(id: string, patch: Partial<Profile>): Promise<Profile | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const allowed = {
      name: 'name',
      email: 'email',
      assigned_worker_id: 'assigned_worker_id',
      base_resume_url: 'base_resume_path', // domain -> db column
      base_resume_text: 'base_resume_text',
      scrape_search_terms: 'scrape_search_terms',
      scrape_location: 'scrape_location',
      scrape_sites: 'scrape_sites',
      scrape_results_wanted: 'scrape_results_wanted',
      scrape_hours_old: 'scrape_hours_old',
      resume_design: 'resume_design',
      resume_data: 'resume_data', // jsonb — pushed as an object (pg serializes)
      jobs_per_week: 'jobs_per_week',
    } as const;
    for (const [k, col] of Object.entries(allowed)) {
      if (k in patch) {
        let v = (patch as Record<string, unknown>)[k];
        // Clean free-form text destined for text columns so a NUL can never
        // reach Postgres (sqlstate 22021). Arrays (search terms) map.
        if (typeof v === 'string') v = cleanText(v);
        else if (Array.isArray(v)) v = v.map(cleanText);
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      }
    }
    if (sets.length === 0) return this.getProfile(id);
    params.push(id);
    const row = await one(
      `update profiles set ${sets.join(', ')} where id = $${params.length} returning *`,
      params
    );
    return row ? mapProfile(row) : null;
  },

  // Persist the Resume Lab's structured resume data (jsonb) for a profile.
  async setResumeData(id: string, data: StructuredResume): Promise<Profile | null> {
    const row = await one(
      `update profiles set resume_data = $2, updated_at = now() where id = $1 and deleted_at is null returning *`,
      [id, data]
    );
    return row ? mapProfile(row) : null;
  },

  // jobs
  async listJobs(filter: ListJobsFilter = {}): Promise<Job[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    const pids = filter.profile_ids ?? (filter.profile_id ? [filter.profile_id].flat() : undefined);
    if (pids && pids.length) {
      where.push(`profile_id = ANY($${params.push(pids)})`);
    }
    if (filter.status) {
      const s = Array.isArray(filter.status) ? filter.status : [filter.status];
      const statusClause = `status = ANY($${params.push(s)}::job_status[])`;
      // liveTailoring also surfaces rows currently being tailored, so a client
      // can watch a resume being written against the JD in real time.
      where.push(filter.liveTailoring ? `(${statusClause} or tailor_status is not null)` : statusClause);
    }
    // Client "don't apply" rows are EXCLUDED unless the caller explicitly asks
    // to see them (worker queue: `vetoed: true` so the worker can skip them).
    if (filter.vetoed !== true) {
      where.push('client_vetoed_at is null');
    }
    if (filter.search) {
      const n = params.length + 1;
      where.push(
        `(title ilike $${n} or company ilike $${n} or description ilike $${n})`
      );
      params.push(`%${filter.search}%`);
    }
    const whereSql = where.length ? `where ${where.join(' and ')}` : '';
    let sql = `select * from jobs ${whereSql} order by created_at desc`;
    if (filter.limit) {
      params.push(filter.limit);
      sql += ` limit $${params.length}`;
    }
    const rows = await all(sql, params);
    return rows.map(mapJob);
  },
  // Distinct weeks (Monday-start) in which a profile has jobs with a tailored
  // resume and a submission date — used to populate the client's "download
  // resumes by week" picker.
  async listResumeWeeks(profileId: string): Promise<{ week: string; count: number }[]> {
    const rows = await all(
      `select date_trunc('week', submitted_at)::date as week, count(*)::int as count
       from jobs
       where profile_id = $1
         and tailored_resume is not null
         and submitted_at is not null
       group by week
       order by week desc`,
      [profileId]
    );
    // node-postgres parses Postgres `date` columns as JS Date at LOCAL
    // midnight. toISOString() on that would shift the day on any non-UTC
    // server, breaking the week picker (off-by-one week) and the ZIP API
    // route's `week` param. Build the YYYY-MM-DD string from UTC fields of
    // the raw date value instead — a Postgres date has no time component.
    return rows.map((r) => {
      const d = r.week as Date;
      const week = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      return { week, count: Number(r.count) };
    });
  },
  // Tailored resumes (with job metadata) for a profile within a submission week.
  // `weekStart` is the Monday of the target week (inclusive window of 7 days).
  async listTailoredResumesByWeek(profileId: string, weekStart: string): Promise<
    { title: string; company: string; tailored_resume: string | null; submitted_at: string | null }[]
  > {
    const rows = await all(
      `select title, company, tailored_resume, submitted_at
       from jobs
       where profile_id = $1
         and tailored_resume is not null
         and submitted_at >= $2
         and submitted_at < $2::date + interval '7 days'
       order by company asc, title asc`,
      [profileId, weekStart]
    );
    return rows.map((r) => ({
      title: (r.title as string) ?? 'Untitled',
      company: (r.company as string) ?? '',
      tailored_resume: (r.tailored_resume as string | null) ?? null,
      submitted_at: (r.submitted_at as Date | null)?.toISOString() ?? null,
    }));
  },
  // Open redo requests for a set of client profiles — what the assigned worker
  // must rework. Ordered oldest-first so the longest-waiting client gets served
  // first.
  async listOpenRedoJobs(profileIds: string[]): Promise<Job[]> {
    if (!profileIds.length) return [];
    const rows = await all(
      `select * from jobs
        where profile_id = ANY($1)
          and redo_requested_at is not null
          and redo_resolved_at is null
        order by redo_requested_at asc`,
      [profileIds]
    );
    return rows.map(mapJob);
  },

  // Slim list variant used by every table/list view (dashboard, worker queue,
  // worker history, client jobs/history). See the note on listOpenRedoJobs
  // above for why the heavy columns are trimmed.
  async listJobsSlim(filter: ListJobsFilter = {}): Promise<Job[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const pids = filter.profile_ids ?? (filter.profile_id ? [filter.profile_id].flat() : undefined);
    if (pids && pids.length) {
      where.push(`profile_id = ANY($${params.push(pids)})`);
    }
    if (filter.status) {
      const s = Array.isArray(filter.status) ? filter.status : [filter.status];
      where.push(`status = ANY($${params.push(s)}::job_status[])`);
    }
    // Vetoed rows: excluded unless explicitly requested (worker queue needs
    // them, with the badge, to skip them).
    if (filter.vetoed !== true) {
      where.push('client_vetoed_at is null');
    }
    if (filter.search) {
      const n = params.length + 1;
      where.push(
        `(title ilike $${n} or company ilike $${n} or location ilike $${n})`
      );
      params.push(`%${filter.search}%`);
    }
    const whereSql = where.length ? `where ${where.join(' and ')}` : '';
    // Only the columns the table renders + presence flags. No description /
    // tailored_resume / proof_of_submission text.
    let sql =
      `select id, profile_id, title, company, board, url,
                   compensation_min, compensation_max, compensation_currency, location,
                   status, notes, scrape_run_id, reason_string, run_id, verified_remote, easy_apply,
                   created_at, updated_at, last_viewed_at, submitted_at, client_vetoed_at,
                   (tailored_resume is not null and tailored_resume <> '') as has_tailored_resume,
                   (proof_of_submission is not null and proof_of_submission <> '') as has_proof_of_submission,
                   (description is not null and description <> '') as has_description
            from jobs ${whereSql} order by created_at desc`;
    // Keep the legal `limit` from listJobs (e.g. expire/cleanup probes) but lists
    // never use it — we return the whole filtered set so client-side filtering +
    // pagination keep working exactly as before.
    if (filter.limit) {
      params.push(filter.limit);
      sql += ` limit $${params.length}`;
    }
    const rows = await all(sql, params);
    return rows.map(mapJobSlim);
  },
  // Hard-delete jobs older than `days` days from the candidate QUEUE only.
  // Scoped to `status = 'saved'` (not `status <> 'applied'`): the history-delete
  // guard (migration 015) protects `applied`/`skipped` rows, and a bare delete
  // that selects a `skipped` row RAISEs and aborts the WHOLE statement — which
  // silently broke the daily expire cleanup. Deleting only `saved` rows keeps
  // applied/skipped history intact (the product decision) AND never trips the
  // guard. `tailored` rows are skipped too (work in progress, not a finished
  // outcome) so the queue cycle is: saved -> (tailored) -> applied/skipped.
  async deleteExpiredJobs(days: number): Promise<number> {
    const res = await query(
      `delete from jobs
        where created_at < now() - make_interval(days => $1::int)
          and status = 'saved'`,
      [days]
    );
    return Number(res?.rowCount ?? 0);
  },
  async getJob(id: string): Promise<Job | null> {
    const row = await one('select * from jobs where id = $1', [id]);
    return row ? mapJob(row) : null;
  },
  // Resolve the owning job (and its profile) for a stored file path WITHOUT
  // loading the full jobs table. The old approach in /api/files called
  // listJobs({limit:5000}) — a `select * from jobs ... order by created_at desc`
  // that pulled up to N full rows (incl. large `description`/`tailored_resume`
  // text) into memory on EVERY file request just to find one path's owner.
  // This does a single indexed lookup against the two path columns and returns
  // only the fields the files route needs (permission + friendly filename).
  // jobbidder_files_path_idx backs both columns.
  async getJobByFilePath(
    rel: string
  ): Promise<{ id: string; profile_id: string; company: string | null; title: string | null } | null> {
    const row = await one(
      `select id, profile_id, company, title from jobs
        where tailored_resume_pdf_path = $1 or proof_of_submission = $1
        limit 1`,
      [rel]
    );
    if (!row) return null;
    return {
      id: String(row.id),
      profile_id: String(row.profile_id),
      company: (row.company as string | null) ?? null,
      title: (row.title as string | null) ?? null,
    };
  },

  // Slim tailored-resume row for download re-rendering: tailored text only.
  async getJobTailoredForRender(
    rel: string
  ): Promise<{ id: string; profile_id: string; tailored_resume: string | null } | null> {
    const row = await one(
      `select id, profile_id, tailored_resume from jobs
        where tailored_resume_pdf_path = $1
        limit 1`,
      [rel]
    );
    if (!row) return null;
    return { id: String(row.id), profile_id: String(row.profile_id), tailored_resume: (row.tailored_resume as string | null) ?? null };
  },
  async updateJob(id: string, patch: Partial<Job>): Promise<Job | null> {
    const allowed: Record<string, string> = {
      status: 'status',
      tailored_resume: 'tailored_resume',
      tailored_resume_pdf_url: 'tailored_resume_pdf_path',
      ats_score: 'ats_score',
      ats_feedback: 'ats_feedback',
      submitted_at: 'submitted_at',
      proof_of_submission: 'proof_of_submission',
      notes: 'notes',
      last_viewed_at: 'last_viewed_at',
      tailor_status: 'tailor_status',
      tailor_error: 'tailor_error',
      redo_requested_at: 'redo_requested_at',
      redo_reason: 'redo_reason',
      redo_note: 'redo_note',
      redo_resolved_at: 'redo_resolved_at',
      redo_resolved_by: 'redo_resolved_by',
    };
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [k, col] of Object.entries(allowed)) {
      if (k in patch) {
        let v = (patch as Record<string, unknown>)[k];
        if (typeof v === 'string') v = cleanText(v);
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      }
    }
    if (sets.length === 0) return this.getJob(id);
    // auto-fill submitted_at when marking applied
    if (patch.status === 'applied' && !patch.submitted_at) {
      params.push(new Date().toISOString());
      sets.push(`submitted_at = $${params.length}`);
    }
    // Record when the status actually changed — this is the weekly-stats anchor
    // (not `updated_at`, which the trigger re-bumps on a mere view/any edit).
    if (patch.status) {
      params.push(new Date().toISOString());
      sets.push(`status_changed_at = $${params.length}`);
    }
    params.push(id);
    const row = await one(
      `update jobs set ${sets.join(', ')} where id = $${params.length} returning *`,
      params
    );
    return row ? mapJob(row) : null;
  },
  async markJobViewed(id: string): Promise<void> {
    await query('update jobs set last_viewed_at = now() where id = $1', [id]);
  },
  async createJobs(input: Job[]): Promise<Job[]> {
    const created: Job[] = [];
    for (const j of input) {
      const row = await one(
        `insert into jobs
           (profile_id, title, company, board, url, description,
            compensation_min, compensation_max, compensation_currency, location, status,
            tailored_resume, tailored_resume_pdf_path, submitted_at, proof_of_submission,
            notes, scrape_run_id, verified_remote, easy_apply)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         returning *`,
        [
          j.profile_id,
          cleanText(j.title),
          cleanText(j.company),
          cleanText(j.board),
          cleanText(j.url),
          cleanText(j.description) ?? null,
          j.compensation_min,
          j.compensation_max,
          j.compensation_currency,
          cleanText(j.location) ?? null,
          j.status,
                  cleanText(j.tailored_resume) ?? null,
                  j.tailored_resume_pdf_url,
                  // Client-visible invariant: an APPLIED job must always carry the date
                  // it was applied. If a caller inserts directly as 'applied' without a
                  // date, stamp it now so it shows in the client's "Date Applied" column.
                  (j.status === 'applied' && !j.submitted_at)
                    ? new Date().toISOString()
                    : j.submitted_at,
                  j.proof_of_submission,
          cleanText(j.notes) ?? null,
          j.scrape_run_id,
          j.verified_remote ?? false,
          j.easy_apply ?? false,
        ]
      );
      created.push(mapJob(row!));
    }
    return created;
  },
  // Liz's fix #2: auto-tailor every NEW job the moment it enters the queue.
  // Finds jobs in status='saved' that have no tailored resume yet for the given
  // profiles, and tailors each one (callAI -> renderResumePdf -> storage),
  // flipping status saved -> tailored so the worker sees it ready. Bounded to a
  // small batch per call (cap) and each job is try/caught so one failure never
  // aborts the batch. Returns the number successfully tailored. Meant to be
  // fired right after db.createJobs in the scrape / worker-refill paths.
  async autoTailorSavedJobs(profileIds: string[]): Promise<number> {
    const ids = (profileIds ?? []).filter(Boolean);
    if (!ids.length) return 0;
    const cap = 20;
    const rows = await all(
      `select * from jobs
        where profile_id = ANY($1::uuid[])
          and status = 'saved'
          and (tailored_resume is null or tailored_resume = '')
        order by created_at desc
        limit $2`,
      [ids, cap]
    );
    const jobs = rows.map(mapJob);
    if (!jobs.length) return 0;
    let ok = 0;
    for (const job of jobs) {
      try {
        const profile = await this.getProfile(job.profile_id);
        if (!profile?.base_resume_text) {
          console.warn(`[autoTailor] profile ${job.profile_id} has no base resume — skipping job ${job.company || '?'}`);
          continue;
        }
        const jdInline = capText(job.description || '(no description available)', 4000);
        const user = [
          'JOB DESCRIPTION:', jdInline, '',
          'TITLE:', job.title, '',
          'BASE RESUME:', profile.base_resume_text,
        ].filter((l) => String(l).trim() !== '').join('\n');
        // 6000, not 3000: the full ResumeData JSON for a long base resume
        // exceeds 3000 completion tokens and gets truncated mid-object → the
        // brace matcher throws "unbalanced braces" and the job is skipped.
        const raw = await callAI(RESUME_TAILOR_SYSTEM, user, { maxTokens: 6000, temperature: 0.4 });
        if (!raw || !raw.trim()) throw new Error('empty AI output');
        let data = parseResumeJson(raw);
        // EXPERIENCE VARIATION ENFORCEMENT: every resume carries freshly-worded
        // bullets — regenerates once when >20% verbatim-duplicate vs earlier
        // tailored resumes for this client. Fail-open (returns original on error).
        const v = await enforceExperienceVariation(data, {
          profileId: profile.id,
          jobId: job.id,
          userPrompt: user,
          maxTokens: 6000,
        });
        if (v.regenerated) {
          data = v.data;
          console.log(`[autoTailor] variation regen on ${job.company || '?'}: dup ${v.dupRateBefore.toFixed(2)} -> ${v.dupRateAfter.toFixed(2)}`);
        }
        const buf = await renderResumePdf(data, (profile.resume_design || 'classic') as ResumePreset);
        const rel = newStoragePath('tailored', 'pdf');
        await writeStorage(rel, buf);
        await this.updateJob(job.id, {
          tailored_resume: buildResumeText(data),
          tailored_resume_pdf_url: rel,
          status: 'tailored', // saved -> tailored: worker sees it ready
        });
        ok++;
      } catch (e) {
        console.warn(`[autoTailor] FAIL ${job.company || '?'} | ${job.title}: ${e instanceof Error ? e.message : e}`);
      }
      await new Promise((r) => setTimeout(r, 250)); // gentle on the API
    }
    console.log(`[autoTailor] tailored ${ok}/${jobs.length} saved job(s)`);
    return ok;
  },
  async dedupeJobsByURL(profileId: string, incoming: { url: string; company?: string | null; title?: string | null }[]): Promise<boolean[]> {
    const existing = new Set(
      (await all('select url from jobs where profile_id = $1 and url is not null', [profileId])).map(
        (r) => normalizeJobURL(r.url as string)
      )
    );
    // Also treat as duplicate if a company+title variant already exists for this
    // profile in ANY status — no duplicate job ENTRIES at all (per requester:
    // not just applied; same posting arriving under a different URL, or re-scraped
    // later, must not create a second queue entry).
    const existingPairs = new Set(
      (
        await all(
          `select company, title from jobs
           where profile_id = $1`,
          [profileId]
        )
      ).map((r) => `${String(r.company || '').trim().toLowerCase()}||${String(r.title || '').trim().toLowerCase()}`)
    );
    return incoming.map((j) => {
      if (existing.has(normalizeJobURL(j.url))) return false;
      const pair = `${String(j.company || '').trim().toLowerCase()}||${String(j.title || '').trim().toLowerCase()}`;
      if (!j.company || !j.title) return true; // no name pair -> not dedupable by name
      return !existingPairs.has(pair);
    });
  },

  // Apply-time duplicate guard: true if this job is already applied for the
  // profile (same normalized URL OR same company+title, case-insensitive).
  // Prevents a worker double-submitting to one posting when near-duplicate rows
  // exist in the queue.
  async hasAppliedDuplicate(
    profileId: string,
    job: { url?: string | null; company?: string | null; title?: string | null }
  ): Promise<boolean> {
    if (!profileId || !job) return false;
    // Same posting via normalized URL (catches exact + tracking-variant URLs).
    if (job.url && String(job.url).trim() !== '') {
      const norm = normalizeJobURL(String(job.url));
      if (norm !== EMPTY_URL) {
        const appliedUrls = await all<{ url: string }>(
          `select url from jobs where profile_id = $1 and status = 'applied' and url is not null`,
          [profileId]
        );
        if (appliedUrls.some((r) => normalizeJobURL(r.url as string) === norm)) return true;
      }
    }
    // (Oct 2026: one-role-per-company rule REMOVED per Shalom — multiple roles
    // at the same company are now allowed. URL-level duplicate protection kept.)
    return false;
  },

  // --- client job controls --------------------------------------------------
  // Client "Worker Pipeline" queue — the saved + tailored rows the worker will
  // apply to next. Vetoed rows are excluded by the default `vetoed` filter, so
  // a blocked job disappears from the client's view (the worker still sees it,
  // with a badge, to skip it).
  async listQueuedForClient(profileId: string): Promise<Job[]> {
    return this.listJobs({
      profile_id: profileId,
      status: ['saved', 'tailored'],
      liveTailoring: true,
    });
  },
  // Soft "don't apply": sets client_vetoed_at. Only pre-outcome rows
  // (saved/tailored) can be vetoed — applied/skipped history is never mutated
  // by client controls. Idempotent: an already-vetoed job returns as-is.
  // Returns the updated job, or null when the job is missing / not owned by
  // the profile / not in a vetoable state.
  async vetoJob(
    profileId: string,
    jobId: string,
    opts?: { note?: string | null; decidedBy?: string | null }
  ): Promise<Job | null> {
    const job = await this.getJob(jobId);
    if (!job || job.profile_id !== profileId) return null;
    if (job.status !== 'saved' && job.status !== 'tailored') return null;
    if (job.client_vetoed_at) return job;
    const row = await one(
      `update jobs set client_vetoed_at = now()
       where id = $1 and status in ('saved','tailored') and client_vetoed_at is null
       returning *`,
      [jobId]
    );
    if (!row) return null;
    await this.recordClientDecision({
      profile_id: profileId,
      job_id: jobId,
      action: 'vetoed',
      note: opts?.note ?? null,
      decided_by: opts?.decidedBy ?? null,
    });
    return mapJob(row);
  },
  // Undo a veto ("restore"): clears client_vetoed_at. The job returns to the
  // client's pipeline queue. Idempotent.
  async unvetoJob(
    profileId: string,
    jobId: string,
    opts?: { note?: string | null; decidedBy?: string | null }
  ): Promise<Job | null> {
    const job = await this.getJob(jobId);
    if (!job || job.profile_id !== profileId) return null;
    if (!job.client_vetoed_at) return job;
    const row = await one(
      `update jobs set client_vetoed_at = null where id = $1 and client_vetoed_at is not null returning *`,
      [jobId]
    );
    if (!row) return null;
    await this.recordClientDecision({
      profile_id: profileId,
      job_id: jobId,
      action: 'restored',
      note: opts?.note ?? null,
      decided_by: opts?.decidedBy ?? null,
    });
    return mapJob(row);
  },
  // Client "Remove". Default (decided): saved rows are HARD-deleted (unprocessed
  // queue entries — nothing of value is lost), tailored rows are soft-vetoed
  // instead (the worker did work; deleting the tailored resume is wasteful and
  // destroys audit). Applied/skipped rows are NEVER touched: a status='saved'
  // scope on the delete makes the 015 guard trigger the backstop, not the
  // front line.
  async removeJob(
    profileId: string,
    jobId: string,
    opts?: { decidedBy?: string | null }
  ): Promise<{ removed: boolean; job: Job | null; reason?: string }> {
    const job = await this.getJob(jobId);
    if (!job || job.profile_id !== profileId) {
      return { removed: false, job: null, reason: 'not_found' };
    }
    if (job.status === 'saved') {
      const res = await query(
        `delete from jobs where id = $1 and status = 'saved'`,
        [jobId]
      );
      if ((res?.rowCount ?? 0) === 0) {
        return { removed: false, job, reason: 'not_removable' };
      }
      // job_id must be NULL here: the job row just got hard-deleted, so an
      // insert referencing it would violate the FK (and ON DELETE CASCADE
      // would silently wipe the decision — the decision log is the ONLY
      // remaining record that the removal happened).
      await this.recordClientDecision({
        profile_id: profileId,
        job_id: null,
        company: job.company,
        note: `Removed queued job "${job.title}" (hard delete)`,
        action: 'removed',
        decided_by: opts?.decidedBy ?? null,
      });
      return { removed: true, job: null };
    }
    if (job.status === 'tailored') {
      const row = await one(
        `update jobs set client_vetoed_at = now()
         where id = $1 and status = 'tailored' and client_vetoed_at is null
         returning *`,
        [jobId]
      );
      if (!row) return { removed: false, job, reason: 'not_removable' };
      await this.recordClientDecision({
        profile_id: profileId,
        job_id: jobId,
        action: 'removed',
        decided_by: opts?.decidedBy ?? null,
      });
      return { removed: true, job: mapJob(row) };
    }
    return { removed: false, job, reason: 'not_removable' };
  },
  // Permanently block a company for a profile ("never apply again"). The
  // company is normalized EXACTLY like the ENTERPRISE_COMPANIES matcher, so
  // "Acme Inc." and "  acme " hit the same row. Upsert: re-blocking an already
  // blocked company refreshes the display spelling.
  async blockCompany(
    profileId: string,
    company: string,
    opts?: { decidedBy?: string | null }
  ): Promise<ClientBlockedCompany> {
    const raw = String(company || '').trim();
    const normalized = normalizeCompany(raw);
    const row = await one(
      `insert into client_blocked_companies (profile_id, company, normalized_company, blocked_by)
       values ($1, $2, $3, $4)
       on conflict (profile_id, normalized_company)
       do update set company = excluded.company
       returning *`,
      [profileId, raw, normalized, opts?.decidedBy ?? null]
    );
    return mapBlockedCompany(row!);
  },
  async unblockCompany(
    profileId: string,
    normalizedCompany: string,
    opts?: { note?: string | null; decidedBy?: string | null }
  ): Promise<boolean> {
    const row = await one(
      `delete from client_blocked_companies
       where profile_id = $1 and normalized_company = $2
       returning *`,
      [profileId, normalizedCompany]
    );
    if (!row) return false;
    await this.recordClientDecision({
      profile_id: profileId,
      action: 'unblocked',
      company: (row.company as string) ?? normalizedCompany,
      note: opts?.note ?? null,
      decided_by: opts?.decidedBy ?? null,
    });
    return true;
  },
  async listBlockedCompanies(profileId: string): Promise<ClientBlockedCompany[]> {
    const rows = await all(
      `select * from client_blocked_companies
       where profile_id = $1
       order by blocked_at desc`,
      [profileId]
    );
    return rows.map(mapBlockedCompany);
  },
  // Sweep: veto every current queued (saved/tailored, not already vetoed) row
  // whose company matches the blocked company. Run when a company is blocked
  // so rows that entered the queue BEFORE the block stop it from slipping to
  // the worker. Returns the number of jobs vetoed; one 'vetoed' decision is
  // recorded per swept job.
  async vetoQueuedByCompany(
    profileId: string,
    company: string,
    opts?: { decidedBy?: string | null }
  ): Promise<number> {
    const normalized = normalizeCompany(company);
    const rows = await all(
      `select * from jobs
       where profile_id = $1
         and status in ('saved','tailored')
         and client_vetoed_at is null`,
      [profileId]
    );
    let n = 0;
    for (const r of rows) {
      if (normalizeCompany(String((r as { company?: unknown }).company || '')) !== normalized) continue;
      await query(`update jobs set client_vetoed_at = now() where id = $1`, [r.id]);
      n++;
    }
    if (n > 0 && opts?.decidedBy) {
      await this.recordClientDecision({
        profile_id: profileId,
        action: 'vetoed',
        company,
        note: `Company added to blocklist — ${n} queued job(s) vetoed.`,
        decided_by: opts.decidedBy,
      });
    }
    return n;
  },
  async recordClientDecision(input: {
    profile_id: string;
    job_id?: string | null;
    company?: string | null;
    action: ClientDecisionAction;
    note?: string | null;
    decided_by?: string | null;
  }): Promise<ClientDecision> {
    const row = await one(
      `insert into client_decisions (profile_id, job_id, company, action, note, decided_by)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [
        input.profile_id,
        input.job_id ?? null,
        input.company ?? null,
        input.action,
        input.note ?? null,
        input.decided_by ?? null,
      ]
    );
    return mapClientDecision(row!);
  },
  // Decision audit log for a profile (client history page), newest first.
  async listClientDecisions(profileId: string, limit = 100): Promise<ClientDecision[]> {
    const rows = await all(
      `select * from client_decisions
       where profile_id = $1
       order by created_at desc
       limit $2`,
      [profileId, limit]
    );
    return rows.map(mapClientDecision);
  },

  // scrape runs
  async listScrapeRuns(limit?: number): Promise<ScrapeRun[]> {
    const rows = await all(
      `select * from scrape_runs order by created_at desc${limit && limit > 0 ? ` limit ${limit}` : ''}`
    );
    return rows.map(mapScrapeRun);
  },
  // (Oct 2026: dedupeQueueByCompany removed per Shalom — one-job-per-company
  // rule is gone. Function deleted; earlier callers cleaned up.)
  async createScrapeRun(input: Partial<ScrapeRun>): Promise<ScrapeRun> {
    const row = await one(
      `insert into scrape_runs
         (triggered_by, profile_ids, sites, search_terms, location,
          results_wanted, hours_old, status, jobs_found, jobs_added, skipped_duplicates, truncated_by_batch_cap, error_message, started_at, completed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning *`,
      [
        input.triggered_by ?? null,
        input.profile_ids ?? [],
        input.sites ?? [],
        input.search_terms ?? [],
        input.location ?? null,
        input.results_wanted ?? 100,
        input.hours_old ?? 72,
        input.status ?? 'pending',
        input.jobs_found ?? 0,
        input.jobs_added ?? 0,
        input.skipped_duplicates ?? 0,
        input.truncated_by_batch_cap ?? 0,
        input.error_message ?? null,
        input.started_at ?? null,
        input.completed_at ?? null,
      ]
    );
    return mapScrapeRun(row!);
  },
  async updateScrapeRun(id: string, patch: Partial<ScrapeRun>): Promise<ScrapeRun | null> {
    const allowed = [
      'status', 'jobs_found', 'jobs_added', 'skipped_duplicates', 'truncated_by_batch_cap', 'error_message', 'started_at', 'completed_at',
    ] as const;
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const k of allowed) {
      if (k in patch) {
        params.push((patch as Record<string, unknown>)[k]);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (sets.length === 0) {
      const row = await one('select * from scrape_runs where id = $1', [id]);
      return row ? mapScrapeRun(row) : null;
    }
    params.push(id);
    const row = await one(
      `update scrape_runs set ${sets.join(', ')} where id = $${params.length} returning *`,
      params
    );
    return row ? mapScrapeRun(row) : null;
  },
  // Delete a scrape-run history record. Jobs created by that run keep their
  // rows — `jobs.scrape_run_id` is `on delete set null`, so they're merely
  // unhooked, never removed. Returns true if a row was deleted.
  async deleteScrapeRun(id: string): Promise<boolean> {
    const res = await query('delete from scrape_runs where id = $1', [id]);
    return Number(res?.rowCount ?? 0) > 0;
  },

  // snippets
  async listSnippets(profileId: string): Promise<QuestionSnippet[]> {
    const rows = await all(
      'select * from question_snippets where profile_id = $1 order by created_at desc',
      [profileId]
    );
    return rows.map(mapSnippet);
  },
  async createSnippet(input: {
    profile_id: string;
    question: string;
    answer: string;
  }): Promise<QuestionSnippet> {
    const row = await one(
      `insert into question_snippets (profile_id, question, answer)
       values ($1,$2,$3) returning *`,
      [input.profile_id, cleanText(input.question), cleanText(input.answer)]
    );
    return mapSnippet(row!);
  },
  async incrementSnippet(id: string): Promise<void> {
    await query('update question_snippets set use_count = use_count + 1 where id = $1', [id]);
  },

  // app_config — single-row AI provider settings (idempotent id=1).
  async getAppConfig(): Promise<AppConfig | null> {
    const row = await one('select * from app_config where id = 1');
    if (!row) return null;
    let apiKey: string | null = null;
    if (row.ai_api_key_encrypted && row.ai_api_key_nonce) {
      try {
        apiKey = decryptSecret({
          ciphertext: row.ai_api_key_encrypted as string,
          nonce: row.ai_api_key_nonce as string,
        });
      } catch (e) {
        // AUTH_SECRET changed since encryption — fall back to no key.
        apiKey = null;
      }
    }
    return {
      id: row.id as number,
      ai_provider: (row.ai_provider as AppConfig['ai_provider']) ?? 'custom',
      ai_model: (row.ai_model as string) ?? 'claude-sonnet-5',
      ai_base_url: (row.ai_base_url as string) ?? null,
      ai_api_key: apiKey,
      maintenance_message: (row.maintenance_message as string) ?? '',
      maintenance_enabled: Boolean(row.maintenance_enabled),
      maintenance_target: (row.maintenance_target as string) ?? 'all',
      auto_refill_enabled: Boolean(row.auto_refill_enabled),
      auto_refill_time: (row.auto_refill_time as string) ?? '09:00',
      auto_refill_last_run: (row.auto_refill_last_run as Date | null)
        ? (row.auto_refill_last_run as Date).toISOString()
        : null,
      updated_at: (row.updated_at as Date).toISOString(),
    };
  },
  async setMaintenance(message: string, enabled: boolean, target: string = 'all'): Promise<AppConfig> {
    const allowed = ['all', 'worker', 'client', 'admin'];
    if (!allowed.includes(target)) target = 'all';
    await one(
      `insert into app_config (id, maintenance_message, maintenance_enabled, maintenance_target, updated_at)
       values (1, $1, $2, $3, now())
       on conflict (id) do update set
         maintenance_message = excluded.maintenance_message,
         maintenance_enabled = excluded.maintenance_enabled,
         maintenance_target = excluded.maintenance_target,
         updated_at = now()
       returning *`,
      [message, enabled, target]
    );
    return (await this.getAppConfig())!;
  },
  async setAutoRefill(input: { enabled: boolean; time: string }): Promise<AppConfig> {
    await one(
      `insert into app_config (id, auto_refill_enabled, auto_refill_time, updated_at)
       values (1, $1, $2, now())
       on conflict (id) do update set
         auto_refill_enabled = excluded.auto_refill_enabled,
         auto_refill_time = excluded.auto_refill_time,
         updated_at = now()
       returning *`,
      [input.enabled, input.time]
    );
    return (await this.getAppConfig())!;
  },
  // Record that a daily run actually began (dedupes the daily fire after a
  // restart so the scheduler doesn't re-run the same day).
  async touchAutoRefillRun(): Promise<void> {
    await one(
      `update app_config set auto_refill_last_run = now(), updated_at = now() where id = 1`,
      []
    );
  },
  async getScrapeAgentToken(): Promise<string | null> {
    const row = await one('select scrape_agent_token from app_config where id = 1');
    return (row?.scrape_agent_token as string) || null;
  },
  // Rotate the laptop-agent token; admin only.
  async setScrapeAgentToken(token: string): Promise<void> {
    await one(
      `update app_config set scrape_agent_token = $1, updated_at = now() where id = 1`,
      [token]
    );
  },
  // Queue a remote-only scrape task for a laptop/residential agent to pull.
  async enqueueScrapeTask(input: {
    profileId: string;
    sites: string[];
    searchTerms: string[];
    location?: string;
    resultsWanted?: number;
    hoursOld?: number;
  }): Promise<{ id: string }> {
    const row = await one(
      `insert into scrape_tasks
         (profile_id, sites, search_terms, location, results_wanted, hours_old, is_remote, remove_easy_apply)
       values ($1,$2,$3,$4,$5,$6,true,true)
       returning id`,
      [
        input.profileId,
        input.sites,
        input.searchTerms,
        input.location || 'Remote',
        input.resultsWanted ?? 60,
        input.hoursOld ?? 168,
      ]
    );
    return { id: row.id as string };
  },
  // Atomically claim the oldest pending task (only claims pending, never
  // re-claims a done/claimed one). Returns null if none pending.
  async claimScrapeTask(): Promise<ScrapeTask | null> {
    const row = await one(
      `update scrape_tasks t
         set status = 'claimed', claimed_at = now()
       from (
         select id from scrape_tasks
         where status = 'pending'
         order by created_at asc
         limit 1
         for update skip locked
       ) s
       where t.id = s.id
       returning t.*`
    );
    return row ? mapScrapeTask(row) : null;
  },
  async completeScrapeTask(id: string, input: { jobsFound: number; jobsAdded: number; error?: string }): Promise<void> {
    await one(
      `update scrape_tasks
         set status = $2, jobs_found=$3, jobs_added=$4,
             error_message=$5, completed_at=now()
       where id = $1`,
      [id, input.error ? 'failed' : 'done', input.jobsFound, input.jobsAdded, input.error ?? null]
    );
  },
  async listScrapeTasks(limit = 20): Promise<ScrapeTask[]> {
    const rows = await all(
      `select * from scrape_tasks order by created_at desc limit $1`,
      [limit]
    );
    return rows.map(mapScrapeTask);
  },
  async getScrapeTaskById(id: string): Promise<ScrapeTask | null> {
    const row = await one('select * from scrape_tasks where id = $1', [id]);
    return row ? mapScrapeTask(row) : null;
  },
  async setAppConfig(input: {
    provider: AppConfig['ai_provider'];
    model: string;
    baseUrl: string | null;
    apiKey: string | null;
  }): Promise<AppConfig> {
    const enc = input.apiKey ? encryptSecret(input.apiKey) : null;
    const row = await one(
      `insert into app_config (id, ai_provider, ai_model, ai_base_url, ai_api_key_encrypted, ai_api_key_nonce, updated_at)
       values (1, $1, $2, $3, $4, $5, now())
       on conflict (id) do update set
         ai_provider = excluded.ai_provider,
         ai_model = excluded.ai_model,
         ai_base_url = excluded.ai_base_url,
         ai_api_key_encrypted = excluded.ai_api_key_encrypted,
         ai_api_key_nonce = excluded.ai_api_key_nonce,
         updated_at = now()
       returning *`,
      [input.provider, input.model, input.baseUrl, enc?.ciphertext ?? null, enc?.nonce ?? null]
    );
    // Return via getAppConfig to give callers the decrypted key for in-memory use.
    return (await this.getAppConfig())!;
  },

  // --- earnings pool meter ------------------------------------------------
  async getEarningsConfig(): Promise<{
    usdPerApp: number;
    ngnPerUsd: number;
    weeklyCapNaira: number;
    weekStart: 'monday';
    updatedAt: string;
  }> {
    const row = await one<{
      usd_per_app?: string | number;
      ngn_per_usd?: string | number;
      weekly_cap_naira?: string | number;
      week_start: string;
      updated_at: Date;
    }>('select * from earnings_config where id = 1');
    return {
      usdPerApp: Number(row?.usd_per_app ?? 0),
      ngnPerUsd: Number(row?.ngn_per_usd ?? 1350),
      weeklyCapNaira: Number(row?.weekly_cap_naira ?? 3500),
      weekStart: (row?.week_start ?? 'monday') as 'monday',
      updatedAt: (row?.updated_at ?? new Date()).toISOString(),
    };
  },
  // Admin-only: update the private USD-per-app rate, the NGN/USD rate, and the
  // visible weekly cap (in naira).
  async setEarningsConfig(input: {
    usdPerApp: number;
    ngnPerUsd: number;
    weeklyCapNaira: number;
  }): Promise<{ usdPerApp: number; ngnPerUsd: number; weeklyCapNaira: number }> {
    await one(
      `insert into earnings_config (id, usd_per_app, ngn_per_usd, weekly_cap_naira,
         per_app_naira, updated_at)
       values (1, $1, $2, $3, $1 * $2, now())
       on conflict (id) do update set
         usd_per_app = excluded.usd_per_app,
         ngn_per_usd = excluded.ngn_per_usd,
         weekly_cap_naira = excluded.weekly_cap_naira,
         per_app_naira = $1 * $2,
         updated_at = now()
       returning *`,
      [input.usdPerApp, input.ngnPerUsd, input.weeklyCapNaira]
    );
    return { usdPerApp: input.usdPerApp, ngnPerUsd: input.ngnPerUsd, weeklyCapNaira: input.weeklyCapNaira };
  },
  // Worker's weekly naira pool, derived from confirmed applied jobs (status =
  // applied AND a proof_of_submission is present) whose status_changed_at falls
  // inside the current Monday-Sunday week. Capped at the weekly cap. The per-job
  // rate and any USD figures are NEVER returned here (worker can't see them).
  async getWorkerEarnings(profileId: string): Promise<{
    countThisWeek: number;
    earnedNaira: number; // capped
    weeklyCapNaira: number;
    perAppNaira: number; // internal only — callers should NOT expose to workers
    weekStartIso: string;
    weekEndIso: string;
  }> {
    const cfg = await this.getEarningsConfig();
    const weekStart = `date_trunc('week', now())`; // Monday 00:00
    const weekEnd = `date_trunc('week', now()) + interval '7 days'`;
    // A profile with require_proof=false (Andrew, Olumuyiwa) counts an 'applied'
    // row as done WITHOUT a proof image (Shalom: workers just click Mark Applied).
    // Otherwise keep the proof requirement so paid-per-app work stays verifiable.
    const row = await one<{ c: string }>(
      `select count(*)::text c from jobs
        where profile_id = $1
          and status = 'applied'
          and (coalesce((select require_proof from profiles where id = $1), true) = false
               or (proof_of_submission is not null and proof_of_submission <> ''))
          and status_changed_at >= ${weekStart}
          and status_changed_at < ${weekEnd}`,
      [profileId]
    );
    const count = Number(row?.c ?? 0);
    // Each confirmed app = usd_per_app, converted to naira at ngn_per_usd.
    const raw = count * cfg.usdPerApp * cfg.ngnPerUsd;
    const earned = Math.min(raw, cfg.weeklyCapNaira);
    return {
      countThisWeek: count,
      earnedNaira: earned,
      weeklyCapNaira: cfg.weeklyCapNaira,
      perAppNaira: cfg.usdPerApp * cfg.ngnPerUsd, // internal only
      weekStartIso: '',
      weekEndIso: '',
    };
  },
  // ---- complaints ----
  async createComplaint(input: {
    worker_user_id: string | null;
    profile_id: string | null;
    category: string;
    subject: string;
    detail: string;
    url?: string | null;
  }): Promise<Complaint> {
    const row = await one<Record<string, unknown>>(
      `insert into complaints (worker_user_id, profile_id, category, subject, detail, url)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [input.worker_user_id, input.profile_id, input.category || 'other', input.subject, input.detail, input.url ?? null]
    );
    return mapComplaint(row!);
  },
  async listComplaints(opts: { status?: string; limit?: number } = {}): Promise<Complaint[]> {
    const rows = await all(
      `select c.*, u.full_name as worker_name, p.name as client_name
       from complaints c
       left join users u on u.id = c.worker_user_id
       left join profiles p on p.id = c.profile_id
       where ($1 = '' or c.status = $1)
       order by c.created_at desc
       limit $2`,
      [opts.status || '', opts.limit ?? 100]
    );
    return rows.map(mapComplaint);
  },
  async listComplaintsByWorker(workerUserId: string, limit = 50): Promise<Complaint[]> {
    const rows = await all(
      `select c.*, u.full_name as worker_name, p.name as client_name
       from complaints c
       left join users u on u.id = c.worker_user_id
       left join profiles p on p.id = c.profile_id
       where c.worker_user_id = $1
       order by c.created_at desc
       limit $2`,
      [workerUserId, limit]
    );
    return rows.map(mapComplaint);
  },
  async updateComplaint(id: string, patch: { status?: string; admin_note?: string | null }): Promise<Complaint | null> {
    const row = await one(
      `update complaints set status = coalesce($2, status), admin_note = coalesce($3, admin_note),
         updated_at = now() where id = $1 returning *`,
      [id, patch.status ?? null, patch.admin_note === undefined ? null : patch.admin_note]
    );
    return row ? mapComplaint(row) : null;
  },
};

function mapComplaint(r: Record<string, unknown>): Complaint {
  return {
    id: String(r.id),
    worker_user_id: r.worker_user_id ? String(r.worker_user_id) : null,
    worker_name: r.worker_name ? String(r.worker_name) : null,
    profile_id: r.profile_id ? String(r.profile_id) : null,
    client_name: r.client_name ? String(r.client_name) : null,
    category: String(r.category ?? 'other'),
    subject: String(r.subject ?? ''),
    detail: String(r.detail ?? ''),
    url: r.url ? String(r.url) : null,
    status: (r.status as ComplaintStatus) ?? 'open',
    admin_note: r.admin_note ? String(r.admin_note) : null,
    created_at: r.created_at ? new Date(String(r.created_at)).toISOString() : '',
    updated_at: r.updated_at ? new Date(String(r.updated_at)).toISOString() : '',
  };
}

export type Db = typeof db;