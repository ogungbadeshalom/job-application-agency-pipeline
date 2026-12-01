import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { parseSourcingRules } from '@/lib/sourcingRules';

// Client sourcing Rules — the client-editable spec that drives pool refills.
//
//   GET  /api/client/rules            -> { rules }
//   PUT  /api/client/rules {...}     -> save + mirror legacy fields
//
// Ownership: a client edits only their own profile's rules. The saved blob is
// validated/leniently parsed before write, and the legacy fields
// (allowed_roles, scrape_location, scrape_search_terms) are mirrored so the
// old refill paths keep working unchanged.

function mirrorLegacy(rules: ReturnType<typeof parseSourcingRules>) {
  return {
    allowed_roles: rules.roles,
    scrape_location: rules.locations[0] ?? null,
    scrape_search_terms: rules.roles,
  };
}

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.user.role !== 'client' || !session.user.profile_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const profile = await db.getProfile(session.user.profile_id);
  if (!profile) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const rules = parseSourcingRules(profile.sourcing_rules);
  return NextResponse.json({ rules });
}

export async function PUT(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.user.role !== 'client' || !session.user.profile_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const raw = (body as Record<string, unknown> | null)?.rules ?? body;
  if (!raw || typeof raw !== 'object') {
    return NextResponse.json({ error: 'Rules object required' }, { status: 400 });
  }
  const rules = parseSourcingRules(raw);
  // Reject silently-fragile writes: roles must be non-empty for sourcing to
  // mean anything (empty = matches everything).
  if (!rules.roles.length) {
    return NextResponse.json({ error: 'At least one role is required' }, { status: 400 });
  }
  await db.updateSourcingRules(session.user.profile_id, rules as unknown as Record<string, unknown>, mirrorLegacy(rules));
  return NextResponse.json({ rules });
}