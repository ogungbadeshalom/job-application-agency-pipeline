-- Rename status 'pending' -> 'landed'.
-- 'landed' = auto-detected interview (counts toward the total immediately —
-- human or AI-screen, it's still an interview). 'confirmed' = admin verified
-- the details. 'dismissed' = junk (newsletter/alert), excluded from counts.
alter table interviews
  drop constraint if exists interviews_status_check;
update interviews set status = 'landed' where status = 'pending';
alter table interviews
  add constraint interviews_status_check
  check (status in ('landed', 'confirmed', 'dismissed'));
alter table interviews
  alter column status set default 'landed';