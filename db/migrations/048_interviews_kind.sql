-- Classify each interview row into a type bucket so the dashboard can split:
--   interview = real human interview invite/confirmation
--   ai_screen = automated AI/video/typed screening platform (still an interview,
--               but not a human conversation)
--   confirm   = application/status confirmation, next-steps paperwork, reminders
--   junk      = job alerts, newsletters, content farms, recruiter spam blasts
alter table interviews
  add column if not exists kind text default 'interview'
  check (kind in ('interview', 'ai_screen', 'confirm', 'junk'));

create index if not exists idx_interviews_kind on interviews (kind);