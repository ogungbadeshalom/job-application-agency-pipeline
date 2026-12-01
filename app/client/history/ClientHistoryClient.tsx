'use client';

import { useMemo, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import DashboardLayout from '@/components/DashboardLayout';
import { Spinner, Search } from '@/components/Icon';
import type { Job, User } from '@/lib/types';

const PAGE_SIZE = 25;

// --- Client decision log (backend: client_decisions table) ---
export interface ClientDecision {
  id: string;
  profile_id: string;
  job_id: string | null;
  company: string | null;
  action: 'removed' | 'vetoed' | 'restored' | 'unblocked';
  note: string | null;
  decided_by: string | null;
  created_at: string;
}

const ACTIONS = ['removed', 'vetoed', 'restored', 'unblocked'] as const;

const ACTION_META: Record<
  ClientDecision['action'],
  { label: string; cls: string }
> = {
  removed: {
    label: 'Removed from pipeline',
    cls: 'text-brand-red border-red-400/40 bg-red-400/10',
  },
  vetoed: {
    label: 'Blocked this job',
    cls: 'text-amber-400 border-amber-400/40 bg-amber-400/10',
  },
  restored: {
    label: 'Restored to queue',
    cls: 'text-brand-green border-brand-green/40 bg-brand-green/10',
  },
  unblocked: {
    label: 'Unblocked company',
    cls: 'text-brand-blue border-brand-blue/40 bg-brand-blue/10',
  },
};

function normalizeDecision(d: unknown): ClientDecision | null {
  if (!d || typeof d !== 'object') return null;
  const o = d as Record<string, unknown>;
  const action = o.action;
  if (typeof action !== 'string' || !(ACTIONS as readonly string[]).includes(action)) {
    return null;
  }
  return {
    id: String(o.id ?? ''),
    profile_id: String(o.profile_id ?? ''),
    job_id: typeof o.job_id === 'string' ? o.job_id : null,
    company: typeof o.company === 'string' ? o.company : null,
    action: action as ClientDecision['action'],
    note: typeof o.note === 'string' ? o.note : null,
    decided_by: typeof o.decided_by === 'string' ? o.decided_by : null,
    created_at: typeof o.created_at === 'string' ? o.created_at : '',
  };
}

// Client's application history: applied jobs grouped by submission week, plus a
// summary of this week's new applications, plus the decision log (removes,
// vetoes, restores, unblocks) from the Worker Pipeline controls.
export default function ClientHistoryClient({
  user,
  jobs,
  decisions = [],
}: {
  user: User;
  jobs: Job[];
  decisions?: ClientDecision[];
}) {
  const router = useRouter();
  // Client-side pagination: newest first, 25 jobs per page. All jobs arrive as
  // props; we slice here so the page stays a bounded list instead of endless.
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  // Reset to page 1 whenever the filters change.
  useEffect(() => {
    setPage(1);
  }, [query, statusFilter]);
  const q = query.trim().toLowerCase();
  const filteredByQuery = [...jobs].filter((j) => {
    if (!j.submitted_at) return false;
    if (q && !`${j.company ?? ''} ${j.title ?? ''}`.toLowerCase().includes(q)) return false;
    if (statusFilter !== 'all' && j.status !== statusFilter) return false;
    return true;
  });
  const sorted = filteredByQuery.sort((a, b) => (a.submitted_at! < b.submitted_at! ? 1 : -1));
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageJobs = sorted.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const nav = [{ href: '/client/jobs', label: 'My Applications', badge: jobs.length }, { href: '/client/resume-lab', label: 'Resume Lab' }, { href: '/client/rules', label: 'Sourcing Rules' }, { href: '/client/history', label: 'History' }];

  // Decision log, newest first; tolerate raw rows that don't match the shape.
  const log = useMemo(
    () =>
      (Array.isArray(decisions) ? decisions : [])
        .map(normalizeDecision)
        .filter((d): d is ClientDecision => d !== null)
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1)),
    [decisions]
  );

  const [restoring, setRestoring] = useState<Record<string, boolean>>({});
  const [restoreError, setRestoreError] = useState<string | null>(null);

  async function restoreDecision(d: ClientDecision) {
    if (!d.job_id || restoring[d.id]) return;
    setRestoring((r) => ({ ...r, [d.id]: true }));
    setRestoreError(null);
    try {
      const res = await fetch(`/api/jobs/${d.job_id}/veto`, {
        method: 'DELETE',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          (body as { error?: string }).error || `Restore failed (${res.status})`
        );
      // Fresh decisions + queue straight from the server.
      router.refresh();
    } catch (e) {
      setRestoreError(e instanceof Error ? e.message : 'Restore failed');
    } finally {
      setRestoring((r) => ({ ...r, [d.id]: false }));
    }
  }

  // Group applied jobs by the Monday of their submission week (local time).
  function monday(iso: string): Date | null {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const mon = new Date(d);
    mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    mon.setHours(0, 0, 0, 0);
    return mon;
  }

  // Group only this page's jobs for the week-grouped list.
  const byWeek = new Map<string, { mon: Date; jobs: Job[] }>();
  for (const j of pageJobs) {
    const mon = monday(j.submitted_at!);
    if (!mon) continue;
    const key = `${mon.getFullYear()}-${String(mon.getMonth() + 1).padStart(2, '0')}-${String(mon.getDate()).padStart(2, '0')}`;
    if (!byWeek.has(key)) byWeek.set(key, { mon, jobs: [] });
    byWeek.get(key)!.jobs.push(j);
  }
  const weeks = Array.from(byWeek.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1));

  // Summary cards always reflect the FULL dataset, not the visible page.
  const now = Date.now();
  const weekStart = (iso: string): number | null => {
    const mon = monday(iso);
    return mon ? mon.getTime() : null;
  };
  const newThisWeek = sorted.filter((j) => {
    const ts = j.submitted_at ? weekStart(j.submitted_at) : null;
    return ts !== null && now >= ts && now < ts + 7 * 86400000;
  }).length;
  const totalApplied = jobs.length;

  const fmtRange = (mon: Date) => {
    const start = mon.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const end = new Date(mon); end.setDate(mon.getDate() + 6);
    return `${start} – ${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
  };

  const fmtWhen = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  return (
    <DashboardLayout user={user} nav={nav} active="/client/history">
      <div className="mb-4" data-onboard="client-history">
        <h1 className="text-xl font-semibold text-navy-100">Application History</h1>
        <p className="text-sm text-navy-400">Every job applied on your behalf, grouped by week — plus every decision you made in the Worker Pipeline.</p>
      </div>

      {/* Search + status filter for the applied list */}
      <div className="panel p-3 mb-4 flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by company or job title…"
            className="w-full pl-9 pr-3 py-2 rounded-md bg-navy-800 border border-navy-700 text-sm text-navy-100 placeholder:text-navy-500 focus:outline-none focus:border-[var(--accent)]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-md bg-navy-800 border border-navy-700 text-sm text-navy-100 focus:outline-none focus:border-[var(--accent)]"
        >
          <option value="all">All statuses</option>
          <option value="applied">Applied</option>
          <option value="confirmed">Confirmed</option>
          <option value="interview">Interview</option>
          <option value="failed">Failed</option>
          <option value="skipped">Skipped</option>
        </select>
      </div>

      {/* Decision log (client job controls audit trail) */}
      <div className="panel p-4 mb-4" data-onboard="client-decisions">
        <div className="flex items-center justify-between gap-3 mb-1">
          <h2 className="text-sm font-semibold text-navy-100">Your decisions &amp; blocks</h2>
          {log.length > 0 && (
            <span className="text-xs text-navy-500">{log.length} logged</span>
          )}
        </div>
        {restoreError && (
          <p className="text-sm text-brand-red mt-2 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
            {restoreError}
          </p>
        )}
        {log.length === 0 ? (
          <p className="text-sm text-navy-500 mt-1">
            No decisions yet. Actions you take in the Worker Pipeline tab —
            removing jobs, blocking jobs or companies, and undo/restores — are
            logged here.
          </p>
        ) : (
          <ul className="divide-y divide-navy-800 mt-2">
            {log.map((d) => {
              const meta = ACTION_META[d.action] ?? ACTION_META.removed;
              const busy = Boolean(restoring[d.id]);
              return (
                <li key={d.id} className="py-2.5 flex items-start gap-3">
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium border shrink-0 mt-0.5 ${meta.cls}`}
                  >
                    {meta.label}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-navy-200 truncate">
                      {d.company ?? '—'}
                      {d.note ? (
                        <span className="text-navy-500"> · “{d.note}”</span>
                      ) : null}
                    </div>
                    <div className="text-xs text-navy-500">
                      {d.created_at ? fmtWhen(d.created_at) : ''}
                      {d.job_id ? (
                        <span className="ml-2 text-navy-600">job {d.job_id.slice(0, 8)}</span>
                      ) : null}
                    </div>
                  </div>
                  {d.action === 'vetoed' && d.job_id && (
                    <button
                      onClick={() => restoreDecision(d)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-brand-greenDark text-white hover:bg-brand-green disabled:opacity-50 shrink-0"
                      title="Undo this veto — put the job back in the pipeline"
                    >
                      {busy ? <Spinner size={12} /> : <UndoIcon />} Restore
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Weekly summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
        <div className="panel p-4">
          <div className="th-uppercase text-navy-400">Set of jobs applied this week</div>
          <div className="text-3xl font-bold text-brand-green">{newThisWeek}</div>
          <div className="text-xs text-navy-500 mt-1">jobs applied in the current week</div>
        </div>
        <div className="panel p-4">
          <div className="th-uppercase text-navy-400">Total applied to date</div>
          <div className="text-3xl font-bold text-navy-100">{totalApplied}</div>
          <div className="text-xs text-navy-500 mt-1">across all weeks</div>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="panel p-6 text-center text-navy-400">
          No applications yet. Jobs we apply to on your behalf will appear here.
        </div>
      ) : (
        <div className="panel">
          <div className="divide-y divide-navy-800">
            {weeks.map(([key, { mon, jobs: wkJobs }]) => {
              const isCurrent = now >= mon.getTime() && now < mon.getTime() + 7 * 86400000;
              return (
                <div key={key} className="px-4 py-4">
                  <div className="flex items-center justify-between mb-3">
                    <div className="text-sm font-medium text-navy-100 flex items-center gap-2">
                      {fmtRange(mon)}
                      {isCurrent && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-green/20 text-brand-green">This week</span>
                      )}
                    </div>
                    <span className="text-sm font-semibold text-navy-200">{wkJobs.length} applied</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {wkJobs.map((j) => (
                      <span key={j.id} className="text-xs px-2 py-0.5 rounded bg-navy-800 text-navy-300">
                        {j.company ? `${j.company} · ` : ''}{j.title}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Pagination controls */}
      {totalPages > 1 && (
        <div className="panel mt-4 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3">
          <span className="text-sm text-navy-400 text-center sm:text-left">
            Page {safePage} of {totalPages} · {sorted.length} total
          </span>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              className="flex-1 sm:flex-none px-3 py-2 sm:py-1.5 rounded bg-brand-greenDark text-white text-sm hover:bg-brand-green disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Previous
            </button>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              className="flex-1 sm:flex-none px-3 py-2 sm:py-1.5 rounded bg-brand-greenDark text-white text-sm hover:bg-brand-green disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}

function UndoIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}