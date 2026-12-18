// /admin/hmid — HMID dashboard (authed wrapper around the shared visual).

import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { getHmidStats } from '@/lib/hmid-stats';
import HmidDashboard from './dashboard-view';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'HMID · Pitchr' };

export default async function HmidDashboardPage({
  searchParams,
}: {
  searchParams?: { [key: string]: string | string[] | undefined };
}) {
  const user = await requireRole('admin').catch(() => null);
  if (!user) redirect('/login');

  const rangeRaw = typeof searchParams?.range === 'string' ? searchParams.range : '7';
  const days = [7, 14, 30].includes(Number(rangeRaw)) ? Number(rangeRaw) : 7;

  let stats, error = null;
  try {
    stats = await getHmidStats(days);
  } catch (e) {
    error = (e as Error).message;
  }
  if (error || !stats) {
    return <div style={{ padding: 40, color: '#f87171' }}>HMID stats unavailable: {error}</div>;
  }
  return <HmidDashboard stats={stats} days={days} />;
}
