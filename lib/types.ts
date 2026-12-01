// Shared domain types — mirror the Postgres schema in db/schema.sql.
import type { StructuredResume } from './resume-presets';

export type Role = 'admin' | 'worker' | 'client';

export type JobStatus = 'saved' | 'tailored' | 'applied' | 'skipped' | 'failed' | 'confirmed' | 'interview';

export type ScrapeRunStatus = 'pending' | 'running' | 'completed' | 'failed';

export type Board = 'indeed' | 'linkedin' | 'glassdoor';

export interface User {
  id: string;
  email: string;
  role: Role;
  full_name: string;
  profile_id: string | null;
  accent: string; // per-user accent color: '' (default/red) or green/blue/purple/orange/cyan
  avatar_url?: string | null;
  disabled_at: string | null;
  created_at: string;
  is_demo?: boolean; // demo showcase account: read-only (enforced in middleware.ts)
}

export interface ProfilePreset {
  id: string;
  name: string;
  search_terms: string[];
  sites: string[];
  location: string | null;
  remote_only: boolean;
  results_wanted: number;
  hours_old?: number;
}

export interface Profile {
  id: string;
  name: string;
  email: string;
  assigned_worker_id: string | null;
  base_resume_url: string | null;
  base_resume_text: string | null;
  resume_design: string;
  resume_data: StructuredResume | null;
  scrape_search_terms: string[];
  scrape_location: string | null;
  scrape_sites: string[];
  scrape_results_wanted: number;
  scrape_hours_old: number;
  presets: ProfilePreset[];
  jobs_per_week: number;
  allow_resume_download: boolean;
  allowed_roles: string[];
  sourcing_rules: Record<string, unknown>;
  blocked_boards: string[];
  auto_refill?: boolean;
  requireProof?: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Job {
  id: string;
  profile_id: string;
  title: string;
  company: string;
  board: string;
  url: string;
  description: string;
  compensation_min: number | null;
  compensation_max: number | null;
  compensation_currency: string | null;
  location: string | null;
  status: JobStatus;
  tailored_resume: string | null;
  tailored_resume_pdf_url: string | null;
  submitted_at: string | null;
  proof_of_submission: string | null;
  notes: string | null;
  scrape_run_id: string | null;
  verified_remote: boolean; // pipeline confirmed remote via description + link
  easy_apply: boolean;      // LinkedIn "Easy Apply" (excluded from refills)
  tailor_status?: string | null; // live tailoring stage (null = idle): generating | ats-scoring | improving | finalizing | done
  tailor_error?: string | null;  // failure reason from the last tailor run (null = no error)
  // Client-initiated "redo this application" flag. Independent of status so a
  // flagged job still records that it was applied to.
  redo_requested_at?: string | null;
  redo_reason?: string | null;
  redo_note?: string | null;
  redo_resolved_at?: string | null;
  redo_resolved_by?: string | null;
  reason_string?: string | null; // Hermes: human-readable outcome reason (duplicate/dead-post/OTP-unconfirmed/...)
  run_id?: string | null;        // Hermes: per-drain attribution id linking a job to the batch run that drove it
  // Client "don't apply" flag. NULL = not vetoed. A veto is ABSOLUTE until the
  // client undoes it (no worker override); vetoed jobs drop out of client and
  // refill queues but stay visible to the worker (with a badge) to be skipped.
  client_vetoed_at?: string | null;
  created_at: string;
  updated_at: string;
  last_viewed_at: string | null;
  is_new?: boolean;
  vetoed?: boolean; // derived: client_vetoed_at is set
  ats_score?: number | null;
  ats_feedback?: AtsScore | null;
}

// Structured ATS evaluation (from https://github.com/adrianhajdin/ai-resume-analyzer
// schema): rate a resume against a job description across several dimensions and
// give concrete good/improve tips. Stored on the job when a worker scans ATS.
export interface AtsScore {
  overallScore: number; // 0-100
  ATS: ScoreGroup;
  toneAndStyle: ScoreGroup;
  content: ScoreGroup;
  structure: ScoreGroup;
  skills: ScoreGroup;
  // Tailor-AI methodology fields (weighted ATS analysis)
  matchingSkills?: string[];
  missingSkills?: string[];
  matchingKeywords?: string[];
  missingKeywords?: string[];
  booleanSearchResult?: 'pass' | 'borderline' | 'fail';
  yearsOfExperience?: number;
  yearsRequired?: number;
  keyRecommendations?: string[];
}
export interface ScoreGroup {
  score: number; // 0-100
  tips?: { type: 'good' | 'improve'; tip: string; explanation?: string }[];
}

export interface ScrapeRun {
  id: string;
  triggered_by: string | null;
  profile_ids: string[];
  sites: string[];
  search_terms: string[];
  location: string | null;
  results_wanted: number;
  hours_old: number;
  status: ScrapeRunStatus;
  jobs_found: number;
  jobs_added: number;
  skipped_duplicates: number;
  truncated_by_batch_cap: number;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface QuestionSnippet {
  id: string;
  profile_id: string;
  question: string;
  answer: string;
  use_count: number;
  created_at: string;
}

// Shapes used by API payloads / scrape integration.

export interface ScrapeConfig {
  profile_ids: string[];
  sites: string[];
  search_terms: string[];
  location: string;
  results_wanted: number;
  hours_old: number;
  remote_only?: boolean;
  job_type?: string;
  include_kw?: string[];
  exclude_kw?: string[];
  remove_easy_apply?: boolean;
}

export interface ScrapeResultJob {
  title: string;
  company: string;
  site: string;
  job_url: string;
  description: string;
  interval_amount: number | null;
  currency: string | null;
  location: string;
  date_posted: string | null;
}

export interface ScrapeRunResult {
  jobs_found: number;
  jobs_added: number;
  jobs: ScrapeResultJob[];
}

// A queued scrape task pulled by the laptop/residential agent (scrape_tasks).
export interface ScrapeTask {
  id: string;
  profile_id: string;
  sites: string[];
  search_terms: string[];
  location: string;
  results_wanted: number;
  hours_old: number;
  is_remote: boolean;
  remove_easy_apply: boolean;
  status: 'pending' | 'claimed' | 'done' | 'failed';
  claimed_at: string | null;
  completed_at: string | null;
  jobs_found: number;
  jobs_added: number;
  error_message: string | null;
  created_at: string;
}

// App-level config (single row in app_config). ai_api_key, when set, is the
// DECRYPTED key — never persisted; only the encrypted form is stored.
export interface AppConfig {
  id: number;
  ai_provider: 'anthropic' | 'openrouter' | 'custom' | 'deepseek';
  ai_model: string;
  ai_base_url: string | null;
  ai_api_key: string | null;
  maintenance_message: string;
  maintenance_enabled: boolean;
  maintenance_target: string;
  auto_refill_enabled: boolean;
  auto_refill_time: string;
  auto_refill_last_run: string | null;
  updated_at: string;
}

// Filter shape used by listJobs.
export interface ListJobsFilter {
  profile_id?: string | string[];
  profile_ids?: string[];
  status?: JobStatus | JobStatus[];
  /** Also include rows with an active tailor_status (live tailoring), so a
   *  client can watch a resume being tailored in real time. */
  liveTailoring?: boolean;
  /** Vetoed (client "don't apply") rows: EXCLUDED by default. Pass `true` to
   *  include them too (the worker queue must see vetoed jobs to skip them);
   *  pass `false` to explicitly exclude. */
  vetoed?: boolean;
  search?: string;
  limit?: number;
}

// A company a client has permanently blocked ("never apply again") for their
// profile. `normalized_company` is the aiJobMatch normalizeCompany() form so
// "Acme Inc." and "  acme " match the same block.
export interface ClientBlockedCompany {
  id: string;
  profile_id: string;
  company: string;
  normalized_company: string;
  blocked_by: string | null;
  blocked_at: string;
}

// Audit trail entry for a client's job-control action.
export type ClientDecisionAction = 'removed' | 'vetoed' | 'restored' | 'unblocked';
export interface ClientDecision {
  id: string;
  profile_id: string;
  job_id: string | null;
  company: string | null;
  action: ClientDecisionAction;
  note: string | null;
  decided_by: string | null;
  created_at: string;
}

// Status ordering — "status >= applied" shows in the client view.
export const STATUS_ORDER: Record<JobStatus, number> = {
  saved: 0,
  tailored: 1,
  applied: 2,
  skipped: 3,
  failed: 4,
  confirmed: 5,
  interview: 6,
};

// Client view shows applied jobs (not skipped/saved/tailored).
export const CLIENT_VISIBLE_STATUSES: JobStatus[] = ['applied'];

// Why a client can ask for an application to be redone. Kept as a closed list
// so the worker sees a consistent category instead of free text.
export const REDO_REASONS = [
  'wrong_resume',
  'poor_quality',
  'wrong_role',
  'not_remote',
  'wrong_location',
  'other',
] as const;
export type RedoReason = (typeof REDO_REASONS)[number];

export const REDO_REASON_LABELS: Record<RedoReason, string> = {
  wrong_resume: 'Used the wrong resume',
  poor_quality: 'Resume quality was poor',
  wrong_role: 'Wrong role or seniority',
  not_remote: 'Not actually remote',
  wrong_location: 'Wrong location or eligibility',
  other: 'Something else',
};

// Complaint categories a worker can file about the software.
export const COMPLAINT_CATEGORIES = [
  'bug',
  'slow',
  'login',
  'resume',
  'proof',
  'job-quality',
  'other',
] as const;
export type ComplaintCategory = (typeof COMPLAINT_CATEGORIES)[number];
export type ComplaintStatus = 'open' | 'in_progress' | 'resolved' | 'wontfix';

export interface Complaint {
  id: string;
  worker_user_id: string | null;
  worker_name: string | null;
  profile_id: string | null;
  client_name: string | null;
  category: string;
  subject: string;
  detail: string;
  url: string | null;
  status: ComplaintStatus;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
}
