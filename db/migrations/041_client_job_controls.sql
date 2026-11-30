-- Client job controls: per-job veto flag, per-company blocklist, decision audit log.
--
-- Three additive pieces (no job_status enum change; the history-delete guard
-- trigger from 015 stays untouched):
--   1. jobs.client_vetoed_at — soft "don't apply" flag. NULL = not vetoed.
--      Veto is ABSOLUTE until the client undoes it (no worker override), and
--      the refill gate consults it / the company blocklist so blocked
--      companies never re-enter the queue.
--   2. client_blocked_companies — permanent per-profile "never apply again"
--      blocklist. normalized_company is the same normalization the
--      ENTERPRISE_COMPANIES matcher in lib/aiJobMatch.ts uses (trailing
--      whitespace + Inc/LLC/Ltd/Corp/ampersand/punctuation stripped) so
--      "Acme Inc." and "  acme " both match one block.
--   3. client_decisions — audit trail for remove/veto/restore/unblock actions
--      (who/what/when). Keeps the delete-guard semantics intact: hard deletes
--      only ever happen on saved rows; applied/skipped history is immutable.
alter table jobs add column if not exists client_vetoed_at timestamptz;

create table if not exists client_blocked_companies (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  company text not null,
  normalized_company text not null,
  blocked_by uuid references users(id) on delete set null,
  blocked_at timestamptz not null default now(),
  unique (profile_id, normalized_company)
);

create table if not exists client_decisions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  job_id uuid references jobs(id) on delete cascade,
  company text,
  action text not null check (action in ('removed','vetoed','restored','unblocked')),
  note text,
  decided_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists jobs_client_vetoed_idx
  on jobs (profile_id, client_vetoed_at)
  where client_vetoed_at is not null;
create index if not exists client_blocked_companies_profile_idx
  on client_blocked_companies (profile_id, normalized_company);
create index if not exists client_decisions_profile_created_idx
  on client_decisions (profile_id, created_at desc);