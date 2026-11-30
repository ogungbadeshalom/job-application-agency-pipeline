import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import ClientHistoryClient, {
  type ClientDecision,
} from './ClientHistoryClient';

export default async function ClientHistoryPage() {
  const user = await requireRole('client').catch(() => null);
  if (!user || !user.profile_id) redirect('/login');

  // History should show every application that was actually submitted —
  // including ones that progressed. Filtering only 'applied' meant a job that
  // moved to confirmed/interview would vanish from the client's history, which
  // reads as if it had been deleted.
  const jobs = await db.listJobsSlim({
    profile_id: user.profile_id,
    status: ['applied', 'confirmed', 'interview'],
  });

  // Decision log: client remove/veto/restore/unblock actions (client job
  // controls). Tolerate the data-layer method not being present yet so this
  // page keeps building/rendering solo — once backend lands, it lights up.
  const repo = db as unknown as Record<string, unknown>;
  const listDecisions =
    typeof repo.listClientDecisions === 'function'
      ? (repo.listClientDecisions as (id: string, limit?: number) => Promise<unknown[]>)
      : typeof repo.listDecisions === 'function'
        ? (repo.listDecisions as (id: string, limit?: number) => Promise<unknown[]>)
        : null;
  const rawDecisions = listDecisions
    ? await listDecisions(user.profile_id, 100).catch(() => [])
    : [];
  const decisions = rawDecisions as ClientDecision[];

  return <ClientHistoryClient user={user} jobs={jobs} decisions={decisions} />;
}