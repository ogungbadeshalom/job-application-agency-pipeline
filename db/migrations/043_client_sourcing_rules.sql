-- Client sourcing rules: the client-editable spec that drives pool-based refills.
--
-- One JSONB column per profile keeps it multi-tenant friendly and easy to
-- render/edit from the client Rules tab. Legacy fields (allowed_roles,
-- scrape_location, scrape_search_terms) stay in sync on write (mirror) so old
-- paths (bid_bulk_refill, auto-refill) never break. Empty rules {} fall back to
-- the legacy fields at compile time (lib/sourcingRules.ts).
alter table profiles
  add column if not exists sourcing_rules jsonb not null default '{}'::jsonb;

-- Backfill from legacy fields for existing clients that never touched the tab.
update profiles
set sourcing_rules = jsonb_build_object(
  'roles', coalesce(allowed_roles, '{}'::text[]),
  'remote_only', true,
  'max_age_days', coalesce(scrape_hours_old / 24, 7),
  'max_companies_per_run', 30
)
where sourcing_rules = '{}'::jsonb
  and (cardinality(coalesce(allowed_roles, '{}'::text[])) > 0
       or scrape_location is not null);