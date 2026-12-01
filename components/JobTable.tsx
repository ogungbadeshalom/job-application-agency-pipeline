'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useMemo, useRef, useState, useEffect } from 'react';
import type { Job, JobStatus, Profile } from '@/lib/types';
import { CLIENT_VISIBLE_STATUSES, STATUS_ORDER } from '@/lib/types';
import StatusBadge, { STATUS_OPTIONS } from './StatusBadge';
import { External, Search, Wand, CheckCircle, Undo, Ban } from './Icon';

export type JobTableMode = 'admin' | 'worker' | 'client';

// Pretty display labels for scraped-source (board) names.
const BOARD_LABELS: Record<string, string> = {
  indeed: 'Indeed',
  linkedin: 'LinkedIn',
  glassdoor: 'Glassdoor',
  zip_recruiter: 'ZipRecruiter',
  remoteok: 'RemoteOK',
  builtin: 'BuiltIn',
  sprout: 'Sprout Social',
};

interface Column {
  key: string;
  label: string;
}

const COLUMNS: Record<JobTableMode, Column[]> = {
  admin: [
    { key: 'title', label: 'Job Title' },
    { key: 'client', label: 'Client' },
    { key: 'company', label: 'Company' },
    { key: 'board', label: 'Board' },
    { key: 'progress', label: 'Progress' },
    { key: 'status', label: 'Status' },
    { key: 'dates', label: 'Added' },
  ],
  worker: [
    { key: 'num', label: '#' },
    { key: 'title', label: 'Title' },
    { key: 'company', label: 'Company' },
    { key: 'board', label: 'Board' },
    { key: 'comp', label: 'Compensation' },
    { key: 'status', label: 'Status' },
    { key: 'date', label: 'Added' },
    { key: 'actions', label: 'Actions' },
  ],
  client: [
    { key: 'num', label: '#' },
    { key: 'title', label: 'Title' },
    { key: 'company', label: 'Company' },
    { key: 'board', label: 'Board' },
    { key: 'status', label: 'Status' },
    { key: 'date', label: 'Date Applied' },
    { key: 'link', label: 'Link' },
  ],
};

function fmtMoney(min: number | null | undefined, max: number | null | undefined) {
  if (!min && !max) return '—';
  const f = (n: number) => `$${(n / 1000).toFixed(0)}k`;
  if (min && max) return `${f(min)}–${f(max)}`;
  return f((min || max)!);
}

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function JobTable({
  jobs,
  profiles,
  mode,
  onQuickAction,
  onRowClick,
  gotoJobId,
  gotoJobNonce = 0,
}: {
  jobs: Job[];
  profiles: Profile[];
  mode: JobTableMode;
  onQuickAction?: (job: Job, action: 'applied' | 'skipped' | 'saved') => void;
  onRowClick?: (job: Job) => void;
  /** When set (id + a nonce that changes on each jump), scroll the table to
   *  that job's row — navigating to its page first if pagination has it hidden. */
  gotoJobId?: string;
  gotoJobNonce?: number;
}) {
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<JobStatus | 'all'>('all');
  const [clientFilter, setClientFilter] = useState<string>('all');

  // Navigate to a job WITHOUT letting Next auto-scroll-to-top, so a Back later
  // returns to the same scroll position. Falls back to a plain Link.
  // Prefetch the target in the background so opening the job feels instant.
  function openJob(href: string) {
    router.prefetch(href);
    router.push(href, { scroll: false });
  }

  const profileName = useMemo(() => {
    const map = new Map(profiles.map((p) => [p.id, p.name]));
    return (id: string) => map.get(id) ?? '—';
  }, [profiles]);

  const filtered = useMemo(() => {
    let out = jobs;
    if (mode === 'client') {
      out = out.filter((j) => CLIENT_VISIBLE_STATUSES.includes(j.status));
    }
    if (statusFilter !== 'all') out = out.filter((j) => j.status === statusFilter);
    if (mode === 'admin' && clientFilter !== 'all')
      out = out.filter((j) => j.profile_id === clientFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      const boardLabel = (b: string) => (BOARD_LABELS[b] ?? b ?? '').toLowerCase();
      out = out.filter(
        (j) =>
          (j.title || '').toLowerCase().includes(q) ||
          (j.company || '').toLowerCase().includes(q) ||
          (j.description || '').toLowerCase().includes(q) ||
          boardLabel(j.board).includes(q) ||
          (j.location || '').toLowerCase().includes(q) ||
          (j.compensation_currency || '').toLowerCase().includes(q)
      );
    }
    return [...out].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  }, [jobs, search, statusFilter, clientFilter, mode]);

  // Client-side pagination: render a fixed page size instead of every row, so
  // large queues (1000+ jobs) stay fast — this is the main performance fix.
  const PAGE = 50;
  const [page, setPage] = useState(0);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const paginated = filtered.slice(safePage * PAGE, safePage * PAGE + PAGE);

  // Reset to page 0 whenever the filtered set changes (new filter/search or a
  // different client's job list). Keys on the result-set IDENTITY, not just the
  // count, so switching clients (or a refresh) to an equally-sized list still
  // resets the page instead of staying on a stale page 3.
  const prevFilterKey = useRef('');
  const jobsSig = useMemo(
    () => `${jobs.length}:${jobs[0]?.id ?? ''}:${jobs[jobs.length - 1]?.id ?? ''}`,
    [jobs]
  );
  const filterKey = `${statusFilter}|${clientFilter}|${search}|${jobsSig}`;
  if (prevFilterKey.current !== filterKey) {
    prevFilterKey.current = filterKey;
    if (page !== 0) setPage(0);
  }

  // ---- "Jump to my spot" (pagination-aware) ------------------------------
  // ContinueBanner lives outside this table, so it can't scroll to a row that
  // pagination hasn't rendered. When a jump is requested, navigate to the page
  // holding the job, then scroll to the row once it exists.
  const pendingScrollRef = useRef<string | null>(null);
  useEffect(() => {
    if (!gotoJobId || gotoJobNonce === 0) return;
    pendingScrollRef.current = gotoJobId;
    const idx = filtered.findIndex((j) => j.id === gotoJobId);
    if (idx >= 0) {
      setPage(Math.floor(idx / PAGE)); // switch to the page that has the row
    }
    // If idx < 0 the job is excluded by the current filter; leave the page as-is.
  }, [gotoJobId, gotoJobNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = pendingScrollRef.current;
    if (!id) return;
    let tries = 0;
    const tick = () => {
      const el = document.getElementById(`job-row-${id}`);
      if (el) {
        pendingScrollRef.current = null; // consumed
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('ring-accent');
        setTimeout(() => el.classList.remove('ring-accent'), 2200);
      } else if (tries < 40) {
        tries += 1;
        requestAnimationFrame(tick);
      } else {
        pendingScrollRef.current = null; // gave up (target filtered out)
      }
    };
    tick();
    // Re-run when a new jump arrives (`gotoJobNonce`) or the visible page
    // changes (`safePage`) — NOT on `paginated` (a fresh array every render,
    // which would fire this effect on every keystroke).
  }, [gotoJobNonce, safePage]); // eslint-disable-line react-hooks/exhaustive-deps

  const cols = COLUMNS[mode];

  return (
    <div className="panel overflow-hidden">
      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-3 p-3 border-b border-navy-700">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-navy-500"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by title, company, board, or location…"
            className="w-full pl-8 pr-3 py-1.5 text-sm bg-navy-950 border border-navy-700 rounded-md text-navy-100 placeholder:text-navy-500 focus:outline-none focus:border-brand-blue"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as JobStatus | 'all')}
          className="text-sm bg-navy-950 border border-navy-700 rounded-md px-2 py-1.5 text-navy-200 focus:outline-none focus:border-brand-blue"
        >
          <option value="all">All statuses</option>
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        {mode === 'admin' && (
          <select
            value={clientFilter}
            onChange={(e) => setClientFilter(e.target.value)}
            className="text-sm bg-navy-950 border border-navy-700 rounded-md px-2 py-1.5 text-navy-200 focus:outline-none focus:border-brand-blue"
          >
            <option value="all">All clients</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto text-xs text-navy-500">{filtered.length} jobs</div>
      </div>

      {/* Mobile: compact card list (replaces the dense table on phones) */}
      <div className="md:hidden divide-y divide-navy-800">
        {filtered.length === 0 && (
          <div className="p-6 text-center text-navy-500 text-sm">No jobs found.</div>
        )}
        {paginated.map((job, i) => (
          <MobileJobCard key={job.id} job={job} index={safePage * PAGE + i} mode={mode} profileName={profileName} onQuickAction={onQuickAction} />
        ))}
      </div>

      {/* Table (desktop+) */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-navy-700">
              {cols.map((c) => (
                <th key={c.key} className="th-uppercase text-left px-3 py-2.5 whitespace-nowrap">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td
                  colSpan={cols.length}
                  className="px-3 py-14 text-center"
                >
                  <div className="text-navy-300 text-sm font-medium">No jobs found</div>
                  <div className="text-navy-500 text-xs mt-1">
                    Try widening your search or clearing the filters.
                  </div>
                </td>
              </tr>
            )}
            {paginated.map((job, i) => {
              const jobHref = mode === 'worker' ? `/worker/job/${job.id}` : undefined;
              const rowNum = safePage * PAGE + i + 1; // global row number (not per-page)
              return (
                <tr key={job.id} id={`job-row-${job.id}`} className="border-b border-navy-800 row-hover">
                  {mode !== 'admin' && <Cell>{rowNum}</Cell>}
                  {mode === 'admin' && (
                    <Cell className="min-w-[260px] max-w-[380px]">
                      <span className="flex items-center gap-1.5">
                        {job.url ? (
                          <a
                            href={job.url}
                            target="_blank"
                            rel="noreferrer"
                            title={job.title || 'Untitled'}
                            className="truncate text-[13.5px] font-semibold text-navy-100 hover:text-brand-blue hover:underline"
                          >
                            {job.title || 'Untitled'}
                          </a>
                        ) : (
                          <span className="truncate text-[13.5px] font-semibold" title={job.title || 'Untitled'}>
                            {job.title || 'Untitled'}
                          </span>
                        )}
                        {job.is_new && <NewBadge />}
                      </span>
                    </Cell>
                  )}
                  {mode === 'admin' && <Cell>{profileName(job.profile_id)}</Cell>}
                  {(mode === 'worker' || mode === 'client') && (
                    <Cell>
                      <span className="flex items-center gap-1.5">
                        {mode === 'client' && onRowClick ? (
                          <button
                            onClick={() => onRowClick(job)}
                            className="text-left font-medium text-navy-100 hover:text-brand-blue hover:underline"
                          >
                            {job.title || 'Untitled'}
                          </button>
                        ) : jobHref ? (
                          <a
                            href={jobHref}
                            onClick={(e) => {
                              e.preventDefault();
                              openJob(jobHref);
                            }}
                            className="font-medium text-navy-100 hover:text-brand-blue hover:underline"
                          >
                            {job.title || 'Untitled'}
                          </a>
                        ) : (
                          <span>{job.title || 'Untitled'}</span>
                        )}
                        {job.is_new && <NewBadge />}
                        {mode === 'worker' && job.verified_remote && <VerifiedBadge />}
                      </span>
                    </Cell>
                  )}
                  <Cell className="text-navy-400">{job.company || '—'}</Cell>
                  <Cell>
                    <span className="capitalize text-navy-300">
                      {BOARD_LABELS[job.board] ?? job.board ?? '—'}
                    </span>
                  </Cell>
                  {/* Admin: compact progress dots (resume / JD / proof) in place of
                      three separate check columns — reduces column sprawl. */}
                  {mode === 'admin' && (
                    <Cell>
                      <div className="flex items-center gap-1.5">
                        <Dot ok={!!job.tailored_resume} title="Resume tailored" />
                        <Dot ok={!!job.description} title="Job description" />
                        <Dot ok={!!job.proof_of_submission} title="Application proof" />
                      </div>
                    </Cell>
                  )}
                  {/* Worker: compensation column (client has NO comp column — see
                      COLUMNS.client — so the money cell must NOT render for client,
                      or it shifts Status/Date/Link one column right). */}
                  {mode === 'worker' && (
                    <Cell className="text-right font-mono text-sm text-navy-200 whitespace-nowrap">{fmtMoney(job.compensation_min, job.compensation_max)}</Cell>
                  )}
                  <Cell>
                    <StatusBadge status={job.status} />
                    {job.client_vetoed_at && (
                      <span
                        title={`Client vetoed this job${job.client_vetoed_at ? ' on ' + new Date(job.client_vetoed_at).toLocaleString() : ''}`}
                        className="ml-1.5 inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-400 whitespace-nowrap"
                      >
                        ⛔ Client said don&apos;t apply
                      </span>
                    )}
                  </Cell>
                  {mode === 'worker' && (
                    <Cell className="text-navy-400 text-xs whitespace-nowrap">
                      <span title={job.created_at ? new Date(job.created_at).toLocaleString() : ''}>
                        {fmtDate(job.created_at)}
                      </span>
                    </Cell>
                  )}

                  {mode === 'admin' && (
                    <Cell className="text-navy-400 text-xs whitespace-nowrap">
                      {fmtDate(job.created_at)}
                    </Cell>
                  )}

                  {mode === 'worker' && (
                    <Cell>
                      <div className="flex items-center gap-1.5">
                        <Link
                          href={`/worker/job/${job.id}`}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md bg-brand-blue/15 text-brand-blue font-medium hover:bg-brand-blue/25"
                        >
                          <Wand size={12} /> Tailor
                        </Link>
                        {STATUS_ORDER[job.status] < STATUS_ORDER.applied && !job.client_vetoed_at && (
                          <button
                            onClick={() => onQuickAction?.(job, 'applied')}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md bg-brand-green/15 text-brand-green hover:bg-brand-green/25"
                          >
                            <CheckCircle size={12} /> Mark Applied
                          </button>
                        )}
                        {job.status === 'skipped' ? (
                          <button
                            onClick={() => onQuickAction?.(job, 'saved')}
                            className="inline-flex items-center gap-1.5 px-2 py-1 text-xs rounded-md bg-brand-green/15 text-brand-green hover:bg-brand-green/25"
                          >
                            <Undo size={12} /> Unskip
                          </button>
                        ) : (
                          <SkipButton onConfirm={() => onQuickAction?.(job, 'skipped')} />
                        )}
                      </div>
                    </Cell>
                  )}

                  {/* Client: Status | Date Applied | Link (matches COLUMNS.client —
                      the date must be under "Date Applied" and the Open link AFTER it) */}
                  {mode === 'client' && (
                    <Cell className="text-navy-400 text-xs whitespace-nowrap">
                      {fmtDate(job.submitted_at)}
                    </Cell>
                  )}
                  {mode === 'client' && (
                    <Cell>
                      {job.url ? (
                        <a
                          href={job.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-brand-blue hover:underline"
                        >
                          Open <External size={12} />
                        </a>
                      ) : (
                        <span className="text-navy-600">—</span>
                      )}
                    </Cell>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination footer — shared by mobile + desktop views */}
      {filtered.length > PAGE && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-navy-700 text-sm">
          <span className="text-navy-500">
            {filtered.length} result{filtered.length === 1 ? '' : 's'} · page {safePage + 1} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={safePage === 0}
              className="px-3 py-1.5 rounded-md text-xs font-medium bg-navy-800 text-navy-200 hover:bg-navy-750 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              ← Prev
            </button>
            <button
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              disabled={safePage >= totalPages - 1}
              className="px-3 py-1.5 rounded-md text-xs font-medium bg-navy-800 text-navy-200 hover:bg-navy-750 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Cell({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <td className={`px-3 py-3 align-middle ${className}`}>{children}</td>;
}

// Compact progress dot for the admin "Progress" column (resume / JD / proof).
function Dot({ ok, title }: { ok: boolean; title: string }) {
  return (
    <span
      title={title}
      aria-label={title}
      className={`inline-block h-2 w-2 rounded-full ${ok ? 'bg-brand-green' : 'bg-navy-700'}`}
    />
  );
}

// Small green "NEW" pill next to freshly-scraped job titles. Borderless by
// request (the old border/ring looked like a white outline — removed). Uses the
// theme accent + a subtle live dot on first appearance.
function NewBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-brand-green/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-green">
      <span className="new-pulse h-1.5 w-1.5 rounded-full bg-brand-green" aria-hidden="true" />
      New
    </span>
  );
}

// Green "Verified" pill shown to workers on jobs the pipeline already confirmed
// as remote (description + link checked). Tells them it's safe to apply without
// manually re-checking the posting. Borderless per the no-badge-border rule.
function VerifiedBadge() {
  return (
    <span
      title="System verified this job is remote (description + link checked)"
      className="inline-flex items-center gap-1 rounded-full bg-brand-green/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-green"
    >
      <svg className="h-2.5 w-2.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path
          fillRule="evenodd"
          d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v2H7a1 1 0 100 2h2v2a1 1 0 102 0v-2h2a1 1 0 100-2h-2V7z"
          clipRule="evenodd"
        />
      </svg>
      Verified
    </span>
  );
}

// Compact, tappable job card for phones — replaces the dense table columns on
// small screens. Mode-aware: shows the fields that matter for each role.
function MobileJobCard({
  job,
  index,
  mode,
  profileName,
  onQuickAction,
}: {
  job: Job;
  index: number;
  mode: JobTableMode;
  profileName: (id: string) => string;
  onQuickAction?: (job: Job, action: 'applied' | 'skipped' | 'saved') => void;
}) {
  const router = useRouter();
  // Soft client-side navigation (same as the desktop table) so tapping a job
  // on mobile doesn't trigger a full page reload. A reload defeats the queue's
  // scroll-preservation (sessionStorage restore) and re-fetches the whole app
  // shell — slow over the tunnel. scroll:false keeps the queue's scroll
  // position so a Back returns where the worker left off.
  function openJob(href: string) {
    router.push(href, { scroll: false });
  }
  const money = (() => {
    const { compensation_min, compensation_max } = job;
    if (!compensation_min && !compensation_max) return null;
    const f = (n: number) => `$${(n / 1000).toFixed(0)}k`;
    return compensation_min && compensation_max ? `${f(compensation_min)}–${f(compensation_max)}` : f((compensation_min || compensation_max)!);
  })();

  return (
    <div className="p-3.5 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {mode === 'worker' ? (
              <a
                href={`/worker/job/${job.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  openJob(`/worker/job/${job.id}`);
                }}
                className="font-medium text-navy-100 text-[15px] leading-snug truncate"
              >
                {job.title || 'Untitled'}
              </a>
            ) : (
              <span className="font-medium text-navy-100 text-[15px] leading-snug">{job.title || 'Untitled'}</span>
            )}
            {job.is_new && <NewBadge />}
            {mode === 'worker' && job.verified_remote && <VerifiedBadge />}
          </div>
          <div className="text-sm text-navy-400 truncate">
            {job.company || '—'}
            {mode === 'admin' && job.profile_id && <span className="text-navy-500"> · #{index + 1}</span>}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <StatusBadge status={job.status} />
          {job.client_vetoed_at && (
            <span
              title={`Client vetoed this job on ${new Date(job.client_vetoed_at).toLocaleString()}`}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-400 whitespace-nowrap"
            >
              ⛔ Client said don&apos;t apply
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-navy-400">
        <span className="capitalize">{BOARD_LABELS[job.board] ?? job.board ?? '—'}</span>
        {money ? <span className="text-navy-200">{money}</span> : null}
        {job.location ? <span>{job.location}</span> : null}
        {mode === 'worker' && <span>Added {fmtDate(job.created_at)}</span>}
      </div>

      {mode === 'admin' && profileName(job.profile_id) !== '—' && (
        <div className="text-xs text-navy-300">{profileName(job.profile_id)}</div>
      )}

      {mode === 'worker' && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <a
            href={`/worker/job/${job.id}`}
            onClick={(e) => { e.preventDefault(); openJob(`/worker/job/${job.id}`); }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md bg-brand-blue/15 text-brand-blue font-medium hover:bg-brand-blue/25"
          >
            <Wand size={12} /> Tailor
          </a>
          {STATUS_ORDER[job.status] < STATUS_ORDER.applied && !job.client_vetoed_at && (
            <button
              onClick={() => onQuickAction?.(job, 'applied')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md bg-brand-green/15 text-brand-green hover:bg-brand-green/25"
            >
              <CheckCircle size={12} /> Mark Applied
            </button>
          )}
          {job.status === 'skipped' ? (
            <button
              onClick={() => onQuickAction?.(job, 'saved')}
              className="inline-flex items-center gap-1.5 px-2 py-1 text-xs rounded-md bg-brand-green/15 text-brand-green hover:bg-brand-green/25"
            >
              <Undo size={12} /> Unskip
            </button>
          ) : (
            <SkipButton onConfirm={() => onQuickAction?.(job, 'skipped')} />
          )}
        </div>
      )}
    </div>
  );
}

// Memoized so a parent re-render (e.g. the queue's client-switcher state change)
// doesn't re-render the whole table when its props are unchanged.
export default memo(JobTable);

/**
 * Two-step Skip button: first click arms a confirm state ("Really skip?"),
 * second click confirms. Escapes after 3s so a mis-click can't linger.
 */
function SkipButton({ onConfirm }: { onConfirm: () => void }) {
  const [arming, setArming] = useState(false);
  useEffect(() => {
    if (!arming) return;
    const t = setTimeout(() => setArming(false), 3000);
    return () => clearTimeout(t);
  }, [arming]);
  return (
    <button
      onClick={() => (arming ? onConfirm() : setArming(true))}
      className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs rounded-md transition-colors ${
        arming
          ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
          : 'text-navy-400 hover:bg-navy-800'
      }`}
      title={arming ? 'Click again to confirm' : 'Skip this job'}
    >
      <Ban size={12} /> {arming ? 'Really skip?' : 'Skip'}
    </button>
  );
}
