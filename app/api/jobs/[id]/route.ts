import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/auth';
import type { Job, JobStatus } from '@/lib/types';
import { isUuid } from '@/lib/validate';

const ALLOWED_PATCH = new Set([
  'status',
  'tailored_resume',
  'tailored_resume_pdf_url',
  'submitted_at',
  'proof_of_submission',
  'notes',
]);

// Client-safe statuses for the DELETE surface: pipeline rows only. Applied /
// skipped history is immutable for clients (audit + proof protection, and the
// 015 guard trigger stays the backstop for non-client deletes).
const CLIENT_DELETABLE_STATUSES: JobStatus[] = ['saved', 'tailored'];

async function canTouchJob(
  session: NonNullable<Awaited<ReturnType<typeof getSession>>>['user'],
  job: Job | null,
  action: 'patch' | 'delete' = 'patch'
): Promise<boolean> {
  if (!job) return false;
  if (session.role === 'admin') return true;
  if (session.role === 'worker') {
    return await db.workerHasClient(session.id ?? '', job.profile_id);
  }
  // Clients never PATCH (status/tailoring are worker/admin fields) and never
  // touch another profile's rows. Their only write surface on this route is
  // the client-safe DELETE below.
  if (session.role !== 'client') return false;
  if (action !== 'delete') return false;
  if (job.profile_id !== session.profile_id) return false;
  return CLIENT_DELETABLE_STATUSES.includes(job.status);
}

// GET /api/jobs/[id]
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: 'Invalid job id' }, { status: 400 });
  }
  const job = await db.getJob(params.id);
  if (!job) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  if (session.user.role === 'admin') {
    /* ok */
  } else if (session.user.role === 'worker') {
    if (!(await db.workerHasClient(session.user.id, job.profile_id)))
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  } else {
    // client: own profile + applied only
    if (job.profile_id !== session.user.profile_id || job.status !== 'applied') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }
  return NextResponse.json({ job });
}

// PATCH /api/jobs/[id]
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: 'Invalid job id' }, { status: 400 });
  }

  const job = await db.getJob(params.id);
  if (!(await canTouchJob(session.user, job))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const patch: Partial<Job> = {};
  for (const [k, v] of Object.entries(body)) {
    if (ALLOWED_PATCH.has(k)) (patch as Record<string, unknown>)[k] = v;
  }

  // Auto-fill submitted_at when moving to applied without a date.
  if (patch.status === ('applied' as JobStatus) && !patch.submitted_at && !job!.submitted_at) {
    patch.submitted_at = new Date().toISOString();
  }

  // Apply-time duplicate guard: refuse to mark applied if this posting (same
  // normalized URL OR same company+title) is already applied for the profile.
  // Prevents double-submitting to one employer when near-duplicate queue rows
  // exist. Only fires on the saved->applied transition (re-patching notes on an
  // already-applied row has patch.status undefined here and is unaffected).
  if (patch.status === ('applied' as JobStatus) && job!.status !== 'applied') {
    // Veto is absolute: a client "don't apply" cannot be overridden by the
    // worker marking the job applied. The worker's correct move is Skip.
    if (job!.client_vetoed_at) {
      return NextResponse.json(
        { error: `This job was vetoed by the client — don't apply. Skip it instead (the client can restore it from their controls).` },
        { status: 409 }
      );
    }
    const dup = await db.hasAppliedDuplicate(job!.profile_id, {
      url: job!.url,
      company: job!.company,
      title: job!.title,
    });
    if (dup) {
      return NextResponse.json(
        { error: `This posting (or a duplicate of it) is already marked as applied for this client. Skip it instead.` },
        { status: 409 }
      );
    }
    // Apply without an in-app tailored resume is allowed (Shalom 2026-11-04: a
    // separate tailoring app produces the sent resume now, so the Tailor step is
    // no longer a hard precondition for marking a job applied).
  }

  const updated = await db.updateJob(params.id, patch);
  return NextResponse.json({ job: updated });
}

// DELETE /api/jobs/[id] — client-safe "Remove from pipeline".
// Saved rows are hard-deleted; tailored rows are soft-vetoed (removeJob — the
// worker did work on them, deleting the tailored resume is wasteful and
// destroys audit). Applied/skipped rows are REFUSED here (canTouchJob); the
// 015 guard trigger remains the backstop for every other delete path.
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
    return NextResponse.json({ error: 'Only clients can remove pipeline jobs.' }, { status: 403 });
  }
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: 'Invalid job id' }, { status: 400 });
  }

  const job = await db.getJob(params.id);
  if (!(await canTouchJob(session.user, job, 'delete'))) {
    if (!job) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (job.profile_id !== session.user.profile_id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    return NextResponse.json(
      { error: 'This job is already applied/skipped — application history can\'t be removed.' },
      { status: 403 }
    );
  }

  // canTouchJob guarantees a client session here: same profile AND a
  // saved/tailored row, which implies the user's profile_id is set.
  const res = await db.removeJob(session.user.profile_id as string, params.id, {
    decidedBy: session.user.id,
  });
  if (!res.removed) {
    return NextResponse.json(
      { error: 'This job can\'t be removed right now.' },
      { status: 409 }
    );
  }
  return NextResponse.json({ removed: true, job: res.job });
}
