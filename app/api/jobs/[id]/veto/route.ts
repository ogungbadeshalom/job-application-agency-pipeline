import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { isUuid } from '@/lib/validate';

// Client job controls: veto / restore ("don't apply").
//
// POST   /api/jobs/[id]/veto   { note? }  — soft veto: sets client_vetoed_at,
//        the job leaves the client's pipeline queue and the worker sees a
//        "⛔ Client said don't apply" badge instead of an apply action. Veto is
//        ABSOLUTE until the client undoes it (no worker override).
// DELETE /api/jobs/[id]/veto              — restore: clears the veto; the job
//        returns to the pipeline queue. Records an audit decision either way.
//
// Only the owning client can veto, and only pre-outcome rows (saved/tailored):
// applied/skipped history is never mutated by client controls.
export async function POST(
  req: Request,
  { params }: { params: { id: string } }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.user.is_demo) {
    return NextResponse.json({ error: 'Demo account — read-only.' }, { status: 403 });
  }
  if (session.user.role !== 'client') {
    return NextResponse.json({ error: 'Only clients can veto jobs.' }, { status: 403 });
  }
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: 'Invalid job id' }, { status: 400 });
  }

  const body = (await req.json().catch(() => ({}))) as { note?: string };
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : undefined;

  const job = await db.getJob(params.id);
  if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  if (job.profile_id !== session.user.profile_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const updated = await db.vetoJob(session.user.profile_id, params.id, {
    note: note || null,
    decidedBy: session.user.id,
  });
  if (!updated) {
    return NextResponse.json(
      { error: 'Only saved/tailored pipeline rows can be vetoed — applied/skipped history is protected.' },
      { status: 400 }
    );
  }
  return NextResponse.json({ job: updated });
}

export async function DELETE(
  _req: Request,
  { params }: { params: { id: string } }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.user.is_demo) {
    return NextResponse.json({ error: 'Demo account — read-only.' }, { status: 403 });
  }
  if (session.user.role !== 'client') {
    return NextResponse.json({ error: 'Only clients can restore vetoed jobs.' }, { status: 403 });
  }
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: 'Invalid job id' }, { status: 400 });
  }

  const job = await db.getJob(params.id);
  if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  if (job.profile_id !== session.user.profile_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const updated = await db.unvetoJob(session.user.profile_id, params.id, {
    decidedBy: session.user.id,
  });
  if (!updated) {
    return NextResponse.json({ error: 'Could not restore this job.' }, { status: 400 });
  }
  return NextResponse.json({ job: updated });
}