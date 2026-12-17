import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/db/pool';
import { requireRole } from '@/lib/auth';
import {
  SERVICES, slotStartsForDay, LEAD_MINUTES, SLOT_MINUTES, notifyOperator,
} from '@/lib/bookings';

export const dynamic = 'force-dynamic';

// POST /api/bookings — public. Body: { name, email, service, start, timezone, notes }
// Creates a pending booking and emails the operator. Confirm/decline is admin.
export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* ignore */ }

  const name = String(body.name ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();
  const service = String(body.service ?? '').trim();
  const timezone = String(body.timezone ?? 'UTC').trim() || 'UTC';
  const notes = String(body.notes ?? '').trim().slice(0, 1000);

  if (!name || !email) {
    return NextResponse.json({ error: 'Name and email are required.' }, { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'Please provide a valid email address.' }, { status: 400 });
  }
  if (!SERVICES.some((s) => s.id === service)) {
    return NextResponse.json({ error: 'Please choose a meeting type.' }, { status: 400 });
  }

  const start = new Date(String(body.start ?? ''));
  if (Number.isNaN(start.getTime())) {
    return NextResponse.json({ error: 'Please pick a time slot.' }, { status: 400 });
  }
  // The slot must be one the engine actually generates (blocks off-window times).
  const dayKey = start.toISOString().slice(0, 10);
  const [yy, mm, dd] = dayKey.split('-').map(Number);
  const realSlot = slotStartsForDay(new Date(Date.UTC(yy, mm - 1, dd)))
    .some((s) => s.getTime() === start.getTime());
  if (!realSlot) {
    return NextResponse.json({ error: 'That time is outside the booking window. Pick another slot.' }, { status: 400 });
  }
  if (start.getTime() < Date.now() + LEAD_MINUTES * 60 * 1000) {
    return NextResponse.json({ error: 'That slot is too soon — pick one further out.' }, { status: 400 });
  }

  const end = new Date(start.getTime() + SLOT_MINUTES * 60 * 1000);

  // No double-booking: overlap against pending/confirmed.
  const clash = await query(
    `select id from bookings
      where status in ('pending','confirmed')
        and slot_start < $2 and slot_end > $1 limit 1`,
    [start, end],
  );
  if (clash.rows.length > 0) {
    return NextResponse.json({ error: 'Someone just took that slot — pick another.' }, { status: 409 });
  }

  const ins = await query(
    `insert into bookings (name, email, service, slot_start, slot_end, timezone, notes)
     values ($1,$2,$3,$4,$5,$6,$7)
     returning id, created_at`,
    [name, email, service, start, end, timezone, notes || null],
  );
  const id = String(ins.rows[0].id);
  const serviceLabel = SERVICES.find((s) => s.id === service)?.label ?? service;

  const mailed = await notifyOperator({
    id, name, email, service: serviceLabel,
    slot_start: start, slot_end: end, timezone, notes: notes || null,
  });

  return NextResponse.json({ ok: true, id, notified: mailed });
}

// GET /api/bookings — admin list.
export async function GET() {
  const user = await requireRole('admin').catch(() => null);
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const r = await query(
    `select id, name, email, service, slot_start, slot_end, timezone, notes,
            status, created_at, decided_at
       from bookings
      order by (status = 'pending') desc, slot_start asc
      limit 500`,
  );
  const pending = r.rows.filter((x: Record<string, unknown>) => x.status === 'pending').length;
  const confirmed = r.rows.filter((x: Record<string, unknown>) => x.status === 'confirmed').length;
  return NextResponse.json({ bookings: r.rows, pending, confirmed });
}
