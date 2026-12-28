-- Cal.com integration: track which Pitchr booking row came from which Cal.com booking
alter table bookings add column if not exists calcom_uid text;
create unique index if not exists bookings_calcom_uid_key on bookings (calcom_uid) where calcom_uid is not null;
