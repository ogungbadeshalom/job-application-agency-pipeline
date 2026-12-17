import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/db/pool';
import { requireRole } from '@/lib/auth';
import { isUuid } from '@/lib/validate';
import { SERVICES, sendInvite, sendDecline } from '@/lib/bookings';

export const dynamic = 'force-dynamic';

// PATCH /api/bookings/[id] — admin decide. Body: { action: 'confirm' | 'decline' | 'cancel' }
export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await requireRole('admin').catch(() => null);
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: 'Invalid booking id' }, { status: 400 });
  }

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* ignore */ }
  const action = String(body.action ?? '');

  const r = await query(
    `select id, name, email, service, slot_start, slot_end, timezone, status
       from bookings where id = $1`,
    [params.id],
  );
  const b = r.rows[0] as Record<string, unknown> | undefined;
  if (!b) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });

  const serviceLabel = SERVICES.find((s) => s.id === b.service)?.label ?? String(b.service);
  const record = {
    id: String(b.id),
    name: String(b.name),
    email: String(b.email),
    service: serviceLabel,
    slot_start: new Date(String(b.slot_start)),
    slot_end: new Date(String(b.slot_end)),
    timezone: String(b.timezone || 'UTC'),
  };

  if (action === 'confirm') {
    if (b.status === 'confirmed') return NextResponse.json({ ok: true, status: 'confirmed', mailed: false });
    if (record.slot_start.getTime() < Date.now()) {
      return NextResponse.json({ error: 'That slot is already in the past.' }, { status: 400 });
    }
    await query(
      `update bookings set status='confirmed', decided_at=now() where id=$1`,
      [params.id],
    );
    const mailed = await sendInvite(record);
    return NextResponse.json({ ok: true, status: 'confirmed', mailed });
  }

  if (action === 'decline') {
    await query(
      `update bookings set status='declined', decided_at=now() where id=$1`,
      [params.id],
    );
    let mailed = false;
    if (b.status !== 'declined') mailed = await sendDecline(record);
    return NextResponse.json({ ok: true, status: 'declined', mailed });
  }

  if (action === 'cancel') {
    await query(
      `update bookings set status='cancelled', decided_at=now() where id=$1`,
      [params.id],
    );
    return NextResponse.json({ ok: true, status: 'cancelled' });
  }

  return NextResponse.json({ error: 'action must be confirm | decline | cancel' }, { status: 400 });
}
