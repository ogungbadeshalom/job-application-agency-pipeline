import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import SourcingRulesClient from './SourcingRulesClient';

export default async function SourcingRulesPage() {
  const user = await requireRole('client').catch(() => null);
  if (!user || !user.profile_id) redirect('/login');

  const profile = await db.getProfile(user.profile_id);

  return <SourcingRulesClient user={user} profile={profile} />;
}