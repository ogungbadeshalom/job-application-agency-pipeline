// GET /api/hm/stats — HMID accuracy dashboard data (JSON).
// Read-only. Auth: behind the same middleware as the rest of /api.

import { NextResponse } from 'next/server';
import { getHmidStats } from '@/lib/hmid-stats';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const stats = await getHmidStats();
    return NextResponse.json({ ok: true, generated_at: new Date().toISOString(), ...stats });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
