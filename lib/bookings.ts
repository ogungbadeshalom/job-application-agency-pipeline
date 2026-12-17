// Booking engine — availability windows, slot math, .ics invites, mail.
// All slots are computed in the OPERATOR timezone (WAT, UTC+1) and stored as
// UTC timestamptz; the /book page renders them in the visitor's local clock.
import nodemailer from 'nodemailer';

export const OPERATOR_TZ = 'Africa/Lagos';
export const SLOT_MINUTES = 30;
export const LEAD_MINUTES = 180; // must book >= 3h from now
export const BOOKING_WINDOW_DAYS = 14;
export const OPERATOR_NAME = 'Shalom';

// Mon–Fri, 14:00–19:00 WAT = UK afternoon + US East morning.
export const WINDOW = {
  days: [1, 2, 3, 4, 5], // 1=Mon .. 5=Fri (UTC days in WAT calendar)
  startHourWAT: 14,
  endHourWAT: 19,
};

export const SERVICES = [
  { id: 'intro', label: '15-min intro call — how Pitchr works' },
  { id: 'consult', label: 'Job-search consultation (30 min)' },
  { id: 'onboarding', label: 'New-client onboarding walkthrough' },
];

function mailer() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return null;
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: { user, pass },
  });
}

// The wall-clock hour in WAT for a given UTC instant.
function watParts(d: Date) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: OPERATOR_TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const parts = f.formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const widx = weekdays.indexOf(get('weekday'));
  return { weekday: widx === 6 ? 0 : widx + 1, hour: Number(get('hour')), minute: Number(get('minute')) };
}

export function slotStartsForDay(dayStartUTC: Date): Date[] {
  // Day boundary in WAT = 23:00 UTC the previous day (WAT = UTC+1, no DST).
  const starts: Date[] = [];
  // Iterate every hour of the UTC day; a slot qualifies if its WAT hour falls
  // in the window on a WAT weekday. This handles the boundary cleanly.
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += SLOT_MINUTES) {
      const d = new Date(Date.UTC(
        dayStartUTC.getUTCFullYear(), dayStartUTC.getUTCMonth(), dayStartUTC.getUTCDate(), h, m,
      ));
      const p = watParts(d);
      if (!WINDOW.days.includes(p.weekday)) continue;
      if (p.hour < WINDOW.startHourWAT || p.hour >= WINDOW.endHourWAT) continue;
      if (p.minute !== 0 && p.minute !== 30) continue;
      starts.push(d);
    }
  }
  return starts;
}

export function nextBookableDays(count = BOOKING_WINDOW_DAYS): { date: string; label: string }[] {
  const out: { date: string; label: string }[] = [];
  const seen = new Set<string>();
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: OPERATOR_TZ, weekday: 'short', day: 'numeric', month: 'short' });
  for (let i = 0; i < count * 2 && out.length < count; i++) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + i);
    const key = d.toISOString().slice(0, 10);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ date: key, label: fmt.format(d) });
  }
  return out;
}

// ── .ics ─────────────────────────────────────────────────────────────────────
const ics = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const icsStamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function buildIcs(p: { start: Date; end: Date; clientName: string; service: string; uid: string }): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Pitchr//Booking//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    `UID:${p.uid}@pitchr.com.ng`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(p.start)}`,
    `DTEND:${icsStamp(p.end)}`,
    `SUMMARY:${ics(`Pitchr call — ${OPERATOR_NAME} × ${p.clientName}`)}`,
    `DESCRIPTION:${ics(`${p.service}\\nBooked via pitchr.com.ng/book`)}`,
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

// ── mail ─────────────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function notifyOperator(b: {
  id: string; name: string; email: string; service: string;
  slot_start: Date; slot_end: Date; timezone: string; notes: string | null;
}): Promise<boolean> {
  const t = mailer();
  if (!t) return false;
  const to = process.env.GMAIL_USER || 'badeshalom@gmail.com';
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: OPERATOR_TZ, weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(b.slot_start);
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <h2 style="margin:0 0 10px;">New call request — ${esc(b.service)}</h2>
    <p><b>${esc(b.name)}</b> (${esc(b.email)}) requested <b>${esc(when)} WAT</b>.</p>
    ${b.notes ? `<p>Notes: ${esc(b.notes)}</p>` : ''}
    <p style="color:#666">Confirm or decline it in Admin → Bookings. On confirm, the client gets a calendar invite automatically.</p>
  </div>`;
  try {
    await t.sendMail({
      from: `"Pitchr bookings" <${to}>`,
      to,
      replyTo: b.email,
      subject: `Call request: ${b.name} — ${when} WAT`,
      text: `${b.name} (${b.email}) requested ${when} WAT — ${b.service}. Notes: ${b.notes || '—'}`,
      html,
    });
    return true;
  } catch (e) {
    console.error('[bookings] operator notify failed:', e instanceof Error ? e.message : e);
    return false;
  }
}

export async function sendInvite(b: {
  id: string; name: string; email: string; service: string;
  slot_start: Date; slot_end: Date; timezone: string;
}): Promise<boolean> {
  const t = mailer();
  if (!t) return false;
  const from = process.env.GMAIL_USER || 'badeshalom@gmail.com';
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: b.timezone || 'UTC', weekday: 'long', day: 'numeric', month: 'long',
    hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short',
  }).format(b.slot_start);
  const icsContent = buildIcs({
    start: b.slot_start, end: b.slot_end, clientName: b.name, service: b.service, uid: b.id,
  });
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <h2 style="margin:0 0 10px;">Confirmed — see you then</h2>
    <p>Hi ${esc(b.name.split(' ')[0])}, your Pitchr call is confirmed for
    <b>${esc(when)}</b> (your timezone).</p>
    <p>The invite is attached — accept it and it lands in your calendar.</p>
    <p>Need to reschedule? Just reply to this email.</p>
    <p style="color:#666">— ${OPERATOR_NAME}, Pitchr</p>
  </div>`;
  try {
    await t.sendMail({
      from: `"Pitchr" <${from}>`,
      to: b.email,
      subject: `Confirmed: Pitchr call — ${when}`,
      text: `Hi ${b.name.split(' ')[0]}, your Pitchr call is confirmed for ${when} (your timezone). Invite attached. Need to reschedule? Just reply.`,
      html,
      icalEvent: { content: icsContent, method: 'REQUEST' },
    });
    return true;
  } catch (e) {
    console.error('[bookings] invite send failed:', e instanceof Error ? e.message : e);
    return false;
  }
}

export async function sendDecline(b: { name: string; email: string; slot_start: Date; timezone: string }): Promise<boolean> {
  const t = mailer();
  if (!t) return false;
  const from = process.env.GMAIL_USER || 'badeshalom@gmail.com';
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: b.timezone || 'UTC', weekday: 'long', day: 'numeric', month: 'long',
    hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short',
  }).format(b.slot_start);
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <p>Hi ${esc(b.name.split(' ')[0])}, unfortunately I can't take the ${esc(when)} slot.</p>
    <p>Pick any other time that suits you at <a href="https://pitchr.com.ng/book">pitchr.com.ng/book</a> — or reply with two times and I'll confirm one.</p>
    <p style="color:#666">— ${OPERATOR_NAME}, Pitchr</p>
  </div>`;
  try {
    await t.sendMail({
      from: `"Pitchr" <${from}>`,
      to: b.email,
      subject: `Re: your Pitchr call request`,
      text: `Hi ${b.name.split(' ')[0]}, I can't take the ${when} slot. Book another time at https://pitchr.com.ng/book or reply with two options.`,
      html,
    });
    return true;
  } catch (e) {
    console.error('[bookings] decline send failed:', e instanceof Error ? e.message : e);
    return false;
  }
}
