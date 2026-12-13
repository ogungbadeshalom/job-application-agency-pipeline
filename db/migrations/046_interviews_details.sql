-- Interviews: capture the full advertisable detail from each staged email.
-- The original poll stored only subject. These columns hold the sender, the
-- interview date (parsed from body/subject where possible), the raw body text
-- for the admin details view, and any calendar/meet links found.
alter table interviews
  add column if not exists email_from text,
  add column if not exists email_body text,        -- truncated plain text (~6k)
  add column if not exists email_links text[],     -- calendly/meet/zoom/schedule urls
  add column if not exists location text,          -- city / remote
  add column if not exists interview_at_parsed boolean not null default false;

create index if not exists idx_interviews_email_from on interviews (email_from);