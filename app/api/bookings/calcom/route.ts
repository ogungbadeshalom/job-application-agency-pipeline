import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';
import { query } from '@/db/pool';
import { notifyOperator } from '@/lib/bookings';

export const dynamic = 'force-dynamic';

// Cal.com webhook receiver — keeps Pitchr's bookings table + admin BookingsTab
// as the source of record while Cal.com runs the scheduling (slots, calendar
// sync, reminders, video links).
//
// Setup on the Cal.com side: Webhooks → add
//   https://pitchr.com.ng/api/bookings/calcom
//   secret = CALCOM_WEBHOOK_SECRET (.env.local)
// Signature: HMAC-SHA256 hex of the raw body, header `X-Cal-Signature-256`.

function sigOk(raw: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(header.trim().replace(/^sha256=/, ''), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function field(responses: Record<string, unknown> | undefined, key: string): string {
  if (!responses) return '';
  const v = responses[key];
  if (typeof v === 'string') return v.trim();
  if (v && typeof v === 'object' && 'value' in (v as Record<string, unknown>)) {
    return String((v as Record<string, unknown>).value ?? '').trim();
  }
  return '';
}

type CalBooking = {
  uid?: string;
  title?: string;
  description?: string;
  startTime?: string;
  endTime?: string;
  timezone?: string;
  responses?: Record<string, unknown>;
  attendees?: { name?: string; email?: string; timeZone?: string }[];
  eventType?: { slug?: string; title?: string };
  metadata?: Record<string, unknown>;
};

export async function GET() {
  return NextResponse.json({ ok: true, service: 'calcom-webhook' });
}

export async function POST(req: NextRequest) {
  const secret = process.env.CALCOM_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ error: 'CALCOM_WEBHOOK_SECRET not configured' }, { status: 503 });
  }
  const raw = await req.text();
  if (!sigOk(raw, req.headers.get('x-cal-signature-256'), secret)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  }

  let body: { type?: string; payload?: CalBooking };
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }
  const type = body.type ?? '';
  const p = body.payload ?? {};
  const uid = String(p.uid ?? '').trim();
  if (!uid) return NextResponse.json({ error: 'missing booking uid' }, { status: 400 });

  const name =
    field(p.responses, 'name') || p.attendees?.[0]?.name || 'Cal.com guest';
  const email =
    (field(p.responses, 'email') || p.attendees?.[0]?.email || '').toLowerCase();
  if (!email) return NextResponse.json({ error: 'missing attendee email' }, { status: 400 });

  const service =
    p.eventType?.title || p.eventType?.slug || p.title || 'cal.com booking';
  const timezone = p.attendees?.[0]?.timeZone || p.timezone || 'UTC';
  const notes = p.description ? String(p.description).slice(0, 1000) : null;
  const start = p.startTime ? new Date(p.startTime) : null;
  const end = p.endTime ? new Date(p.endTime) : null;
  if (!start || Number.isNaN(start.getTime())) {
    return NextResponse.json({ error: 'missing startTime' }, { status: 400 });
  }
  const startD = start;
  const endD = end && !Number.isNaN(end.getTime()) ? end : new Date(start.getTime() + 30 * 60 * 1000);

  switch (type) {
    case 'BOOKING_CREATED':
    case 'BOOKING_REQUESTED': {
      // CREATED = auto-accepted; REQUESTED = needs operator approval.
      const status = type === 'BOOKING_CREATED' ? 'confirmed' : 'pending';
      const r = await query(
        `insert into bookings (name, email, service, slot_start, slot_end, timezone, notes, calcom_uid, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         on conflict (calcom_uid) where calcom_uid is not null do update
           set name = excluded.name, email = excluded.email, service = excluded.service,
               slot_start = excluded.slot_start, slot_end = excluded.slot_end,
               timezone = excluded.timezone, notes = excluded.notes, status = excluded.status
         returning id, (xmax = 0) as inserted`,
        [name, email, service, startD, endD, timezone, notes, uid, status],
      );
      const row = r.rows[0] as { id: number | string; inserted: boolean };
      if (row.inserted) {
        const mailed = await notifyOperator({
          id: String(row.id), name, email, service: String(service),
          slot_start: startD, slot_end: endD, timezone, notes,
        });
        return NextResponse.json({ ok: true, id: String(row.id), notified: mailed, status });
      }
      return NextResponse.json({ ok: true, id: String(row.id), updated: true });
    }
    case 'BOOKING_RESCHEDULED': {
      await query(
        `update bookings set slot_start = $1, slot_end = $2, timezone = $3
           where calcom_uid = $4`,
        [startD, endD, timezone, uid],
      );
      return NextResponse.json({ ok: true, rescheduled: true });
    }
    case 'BOOKING_CANCELLED': {
      await query(`update bookings set status = 'cancelled' where calcom_uid = $1`, [uid]);
      return NextResponse.json({ ok: true, cancelled: true });
    }
    case 'BOOKING_REJECTED': {
      await query(`update bookings set status = 'declined' where calcom_uid = $1`, [uid]);
      return NextResponse.json({ ok: true, declined: true });
    }
    default:
      // Unknown event — acknowledge so Cal.com stops retrying.
      return NextResponse.json({ ok: true, ignored: type });
  }
}
