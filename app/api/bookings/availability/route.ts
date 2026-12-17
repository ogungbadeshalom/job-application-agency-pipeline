import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/db/pool';
import { slotStartsForDay, LEAD_MINUTES } from '@/lib/bookings';

export const dynamic = 'force-dynamic';

// GET /api/bookings/availability?date=YYYY-MM-DD
// Public — which 30-min slots on that UTC day are still free. A slot is gone
// when ANY pending/confirmed booking overlaps it.
export async function GET(req: NextRequest) {
  const date = req.nextUrl.searchParams.get('date') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  }

  const [y, m, d] = date.split('-').map(Number);
  const dayStart = new Date(Date.UTC(y, m - 1, d));
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  const taken = await query(
    `select slot_start, slot_end from bookings
      where status in ('pending','confirmed')
        and slot_start < $2 and slot_end > $1`,
    [dayStart, dayEnd],
  );
  const busy = taken.rows.map((r: Record<string, unknown>) => ({
    s: new Date(String(r.slot_start)).getTime(),
    e: new Date(String(r.slot_end)).getTime(),
  }));

  const cutoff = Date.now() + LEAD_MINUTES * 60 * 1000;
  const slots = slotStartsForDay(dayStart)
    .map((start) => {
      const end = new Date(start.getTime() + 30 * 60 * 1000);
      const overlapping = busy.some((b) => start.getTime() < b.e && end.getTime() > b.s);
      return { start: start.toISOString(), available: !overlapping && start.getTime() >= cutoff };
    })
    .sort((a, b) => a.start.localeCompare(b.start));

  return NextResponse.json({ date, slots });
}
