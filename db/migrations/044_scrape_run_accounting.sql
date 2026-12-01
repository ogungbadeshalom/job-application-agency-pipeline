-- 044: track duplicate + batch-cap accounting on scrape runs (autoRefill bug fix:
-- 30-row insert cap silently discarded extra matches; dups were counted but never
-- persisted, so ops couldn't see supply-side losses).
alter table scrape_runs add column if not exists skipped_duplicates integer not null default 0;
alter table scrape_runs add column if not exists truncated_by_batch_cap integer not null default 0;