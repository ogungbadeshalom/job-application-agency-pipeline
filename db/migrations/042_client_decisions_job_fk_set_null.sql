-- client_decisions.job_id must SURVIVE its job's hard delete.
--
-- 041 used ON DELETE CASCADE on this FK, which silently destroys the audit
-- trail: client controls hard-delete SAVED rows (removeJob), and cascade would
-- wipe every 'vetoed'/'restored'/'removed' decision referencing the job the
-- moment the row is deleted — the decision log is the ONLY record that those
-- actions happened. SET NULL keeps the decision rows (job_id nulled) so the
-- client history page still lists who/what/when.
alter table client_decisions
  drop constraint client_decisions_job_id_fkey,
  add constraint client_decisions_job_id_fkey
    foreign key (job_id) references jobs(id) on delete set null;