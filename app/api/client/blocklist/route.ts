import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { normalizeCompany } from '@/lib/aiJobMatch';

// Client "never apply again" blocklist, per profile.
//
//   GET    /api/client/blocklist                    -> { companies: [...] }
//   POST   /api/client/blocklist { company }        -> block + sweep current
//                                                      queued rows of the company
//   DELETE /api/client/blocklist?company=...        -> unblock
//
// Companies are normalized exactly like the ENTERPRISE_COMPANIES matcher
// (trailing whitespace, Inc/LLC/Ltd/Corp/ampersand/punctuation stripped), so
// "Acme Inc." and "  acme " hit the same block. The refill gate consults the
// same table (lib/aiJobMatch.ts + scripts/bid_bulk_refill.ts), so a blocked
// company never re-enters the queue.
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.user.role !== 'client' || !session.user.profile_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const companies = await db.listBlockedCompanies(session.user.profile_id);
  return NextResponse.json({ companies });
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.user.is_demo) {
    return NextResponse.json({ error: 'Demo account — read-only.' }, { status: 403 });
  }
  if (session.user.role !== 'client' || !session.user.profile_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = (await req.json().catch(() => ({}))) as { company?: string };
  const company = typeof body.company === 'string' ? body.company.trim() : '';
  if (!company) {
    return NextResponse.json({ error: 'Company name is required.' }, { status: 400 });
  }
  const normalized = normalizeCompany(company);
  if (!normalized) {
    return NextResponse.json({ error: 'That company name can\'t be blocked (nothing left after normalization).' }, { status: 400 });
  }

  const blocked = await db.blockCompany(session.user.profile_id, company, {
    decidedBy: session.user.id,
  });
  // Sweep: rows that entered the queue BEFORE the block stop it from slipping
  // to the worker. Idempotent — already-vetoed rows are untouched.
  const swept = await db.vetoQueuedByCompany(session.user.profile_id, company, {
    decidedBy: session.user.id,
  });
  return NextResponse.json({ blocked, swept });
}

export async function DELETE(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.user.is_demo) {
    return NextResponse.json({ error: 'Demo account — read-only.' }, { status: 403 });
  }
  if (session.user.role !== 'client' || !session.user.profile_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const company = new URL(req.url).searchParams.get('company') ?? '';
  const normalized = normalizeCompany(company);
  if (!normalized) {
    return NextResponse.json({ error: 'company query param is required.' }, { status: 400 });
  }

  const unblocked = await db.unblockCompany(session.user.profile_id, normalized, {
    decidedBy: session.user.id,
  });
  if (!unblocked) {
    return NextResponse.json({ error: 'That company is not on the blocklist.' }, { status: 404 });
  }
  return NextResponse.json({ unblocked: true });
}