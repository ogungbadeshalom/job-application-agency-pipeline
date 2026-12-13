-- Store the email's own send date (from the IMAP envelope Date header),
-- so the dashboard can answer "how many interviews in X months".
alter table interviews
  add column if not exists email_date timestamptz;

create index if not exists idx_interviews_email_date on interviews (email_date);