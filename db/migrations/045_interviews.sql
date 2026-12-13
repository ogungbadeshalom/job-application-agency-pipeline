-- Interviews landed tracking.
--
-- One row per interview invitation. Records come from two sources:
--   1. IMAP auto-ingest (source = 'imap'): the mailbox poll finds forwarded
--      interview invites (subject/body match + calendar/meet links) and inserts
--      them as status 'pending' for admin confirmation.
--   2. Manual add (source = 'manual'): admin enters interviews that never hit
--      the inbox (phone calls, in-person, etc).
--
-- email_id UNIQUE de-dupes re-polls of the same message (Gmail message-id
-- header). status drives the admin queue: pending = needs review,
-- confirmed = counts toward "interviews landed", dismissed = false positive.
create table if not exists interviews (
  id            serial primary key,
  profile_id    uuid references profiles(id) on delete set null,
  client_name   text,               -- denormalized for quick display/filter
  company       text not null default '',
  role          text not null default '',
  interview_at  timestamptz,        -- scheduled interview time if parseable
  status        text not null default 'pending'
                check (status in ('pending', 'confirmed', 'dismissed')),
  source        text not null default 'manual'
                check (source in ('imap', 'manual')),
  email_id      text unique,        -- Gmail Message-Id header, dedupe key
  email_subject text,               -- original subject for click-through sanity
  notes         text,
  created_at    timestamptz not null default now(),
  confirmed_at  timestamptz
);

create index if not exists idx_interviews_status
  on interviews (status, created_at desc);
create index if not exists idx_interviews_profile
  on interviews (profile_id);