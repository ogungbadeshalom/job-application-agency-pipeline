import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { query } from '@/db/pool';
import { pollInterviews } from '@/lib/imapInterviews';

// Admin Interviews API — list, confirm/dismiss, manual add, trigger IMAP poll.
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await requireRole('admin').catch(() => null);
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const r = await query(
    `select i.id, i.profile_id, i.client_name, i.company, i.role,
            i.interview_at, i.status, i.source, i.email_subject, i.notes,
            i.created_at, i.confirmed_at,
            i.email_from, i.email_body, i.email_links, i.location, i.kind,
            p.name as profile_name
      from interviews i
      left join profiles p on p.id = i.profile_id
     order by i.created_at desc
     limit 400`
  );
  const confirmed = await query(
    `select count(*)::int as c from interviews where status = 'confirmed'`
  );
  const landed = await query(
    `select count(*)::int as c from interviews where status = 'landed'`
  );
  return NextResponse.json({
    interviews: r.rows,
    confirmedCount: confirmed.rows[0]?.c ?? 0,
    landedCount: landed.rows[0]?.c ?? 0,
    totalCount: (confirmed.rows[0]?.c ?? 0) + (landed.rows[0]?.c ?? 0),
  });
}

export async function PATCH(req: NextRequest) {
  const user = await requireRole('admin').catch(() => null);
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  // { id, status: 'confirmed'|'dismissed', company?, role?, interviewAt?, clientName? }
  if (!body.id || !['confirmed', 'dismissed'].includes(body.status)) {
    return NextResponse.json({ error: 'bad request' }, { status: 400 });
  }
  const isConfirm = body.status === 'confirmed';
  await query(
    `update interviews
        set status = $2,
            confirmed_at = case when $2 = 'confirmed' then coalesce(confirmed_at, now()) else confirmed_at end,
            company = coalesce(nullif($3, ''), company),
            role = coalesce(nullif($4, ''), role),
            interview_at = coalesce($5::timestamptz, interview_at),
            client_name = coalesce(nullif($6, ''), client_name)
      where id = $1`,
    [
      body.id,
      body.status,
      body.company || '',
      body.role || '',
      body.interviewAt ? new Date(body.interviewAt).toISOString() : null,
      body.clientName || '',
    ]
  );
  return NextResponse.json({ ok: true });
}

export async function POST(req: NextRequest) {
  const user = await requireRole('admin').catch(() => null);
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  // manual interview add
  const r = await query(
    `insert into interviews (client_name, company, role, interview_at, status, source, notes)
     values ($1, $2, $3, $4::timestamptz, 'confirmed', 'manual', $5)
     returning id`,
    [
      body.clientName || null,
      body.company || '',
      body.role || '',
      body.interviewAt ? new Date(body.interviewAt).toISOString() : null,
      body.notes || null,
    ]
  );
  return NextResponse.json({ ok: true, id: r.rows[0]?.id });
}

export async function PUT(req: NextRequest) {
  const user = await requireRole('admin').catch(() => null);
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  // trigger an IMAP poll / deep scan now (admin button)
  const body = await req.json().catch(() => ({}));
  if (body.action === 'deepScan') {
    try {
      const { deepScanInterviews } = await import('@/lib/imapInterviews');
      const r = await deepScanInterviews();
      return NextResponse.json({ ok: true, ...r });
    } catch (e: any) {
      return NextResponse.json(
        { ok: false, error: String(e?.message || e).slice(0, 300) },
        { status: 500 }
      );
    }
  }
  if (body.action !== 'poll') {
    return NextResponse.json({ error: 'bad request' }, { status: 400 });
  }
  try {
    const r = await pollInterviews(120);
    return NextResponse.json({ ok: true, ...r });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: String(e?.message || e).slice(0, 300) },
      { status: 500 }
    );
  }
}