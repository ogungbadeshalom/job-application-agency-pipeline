-- Client meeting bookings — public /book page → operator confirms → .ics invite.
create table if not exists bookings (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  email       text not null,
  service     text not null,
  slot_start  timestamptz not null,
  slot_end    timestamptz not null,
  timezone    text not null default 'UTC',
  notes       text,
  status      text not null default 'pending' check (status in ('pending','confirmed','declined','cancelled')),
  created_at  timestamptz not null default now(),
  decided_at  timestamptz
);

create index if not exists idx_bookings_slot on bookings (slot_start);
create index if not exists idx_bookings_status on bookings (status);
