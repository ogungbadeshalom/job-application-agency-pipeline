'use client';

import AccentSetting from '@/components/AccentSetting';
import ProofCaptureSetting from '@/components/ProofCaptureSetting';
import DashboardLayout from '@/components/DashboardLayout';
import { FileText, Shield, Palette } from '@/components/Icon';
import type { Role } from '@/lib/types';

export default function SettingsClient({
  user,
}: {
  user: { full_name: string; email: string; role: Role; accent: string };
}) {
  const roleLabel = user.role === 'admin' ? 'Admin' : user.role === 'worker' ? 'Worker' : 'Client';
  return (
    <DashboardLayout user={user} nav={navFor(user.role)} active="/settings">
      <div className="max-w-2xl space-y-4">
        <div data-onboard="settings">
          <h1 className="text-xl font-semibold text-pretty text-navy-100">Settings</h1>
          <p className="text-sm text-navy-400 mt-1">
            Customize your view. Your choices are saved to your account and follow
            you on any device.
          </p>
        </div>

        {/* Account profile card — who you're signed in as */}
        <section className="panel p-4">
          <h3 className="text-sm font-semibold text-navy-200 flex items-center gap-2">
            <Shield size={15} className="text-[var(--accent)]" /> Account
          </h3>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-navy-500 mb-1">Name</label>
              <div className="px-3 py-2 rounded-md bg-navy-800/60 text-sm text-navy-100 border border-navy-700">
                {user.full_name}
              </div>
            </div>
            <div>
              <label className="block text-xs text-navy-500 mb-1">Email</label>
              <div className="px-3 py-2 rounded-md bg-navy-800/60 text-sm text-navy-100 border border-navy-700">
                {user.email}
              </div>
            </div>
            <div>
              <label className="block text-xs text-navy-500 mb-1">Role</label>
              <div className="px-3 py-2 rounded-md bg-navy-800/60 text-sm text-navy-100 border border-navy-700 capitalize">
                {roleLabel}
              </div>
            </div>
          </div>
        </section>

        <section className="panel p-4">
          <h3 className="text-sm font-semibold text-navy-200 flex items-center gap-2">
            <Palette size={15} className="text-[var(--accent)]" /> Appearance
          </h3>
          <div className="mt-3">
            <AccentSetting />
          </div>
        </section>

        {/* Proof Capture extension — workers generate/paste their token here */}
        {user.role === 'worker' && (
          <section className="panel p-4">
            <h3 className="text-sm font-semibold text-navy-200 flex items-center gap-2">
              <FileText size={15} className="text-[var(--accent)]" /> Proof Capture
            </h3>
            <div className="mt-3">
              <ProofCaptureSetting />
            </div>
          </section>
        )}

        {/* Admin full settings live in the Dashboard; point them there. */}
        {user.role === 'admin' && (
          <section className="panel p-4">
            <h3 className="text-sm font-semibold text-navy-200">Admin controls</h3>
            <p className="text-sm text-navy-400 mt-1">
              AI configuration, earnings pool, backups, team, and maintenance live
              in the dashboard&apos;s{' '}
              <a
                href="/admin/dashboard#settings"
                className="text-brand-blue hover:underline"
              >
                Settings tab
              </a>
              .
            </p>
          </section>
        )}
      </div>
    </DashboardLayout>
  );
}

function navFor(role: Role): { href: string; label: string }[] {
  switch (role) {
    case 'admin':
      return [{ href: '/admin/dashboard', label: 'Dashboard' }];
    case 'worker':
      return [
        { href: '/worker/queue', label: 'Queue' },
        { href: '/worker/history', label: 'History' },
        { href: '/worker/report', label: 'Report a problem' },
      ];
    case 'client':
    default:
      return [
        { href: '/client/jobs', label: 'My Applications' },
        { href: '/client/resume-lab', label: 'Resume Lab' },
        { href: '/client/rules', label: 'Sourcing Rules' },
        { href: '/client/history', label: 'History' },
      ];
  }
}