'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Modal from '@/components/Modal';
import StatusBadge from '@/components/StatusBadge';
import { External, Search, Spinner } from '@/components/Icon';
import BlocklistPanel from './BlocklistPanel';
import type { Job } from '@/lib/types';

// ---------------------------------------------------------------------------
// Worker Pipeline tab — the saved + tailored queue the worker will apply to
// next, with client controls: Remove (hard delete, saved/tailored only),
// "Don't apply" (soft veto, restorable), and "never apply to this company
// again" (blocklist + sweep of open rows for that company).
//
// API contract (backend built in parallel, matches exactly):
//   DELETE /api/jobs/[id]            -> remove queued job
//   POST   /api/jobs/[id]/veto       -> body { note? }, veto the job
//   DELETE /api/jobs/[id]/veto       -> restore (undo veto)
//   GET/POST /api/client/blocklist + DELETE /api/client/blocklist?company=...
// ---------------------------------------------------------------------------

// Live tailor stages (mirror the server-side stages used on the Applications
// tab and the worker queue).
const TAILOR_STAGES = [
  { id: 'generating', label: 'Generating' },
  { id: 'ats-scoring', label: 'ATS scoring' },
  { id: 'improving', label: 'Improving' },
  { id: 'finalizing', label: 'Finalizing' },
];
const STAGE_ORDER: Record<string, number> = {
  generating: 1,
  'ats-scoring': 2,
  improving: 3,
  finalizing: 4,
};

// Defensive: until the backend excludes vetoed rows from listJobs by default,
// hide rows that already carry a client_vetoed_at timestamp from the queue.
const isVetoed = (j: Job) =>
  Boolean((j as unknown as { client_vetoed_at?: unknown }).client_vetoed_at);

// Only pre-application rows can be removed/vetoed. Applied/skipped/outcome
// rows are immutable for clients (delete-guard semantics + audit).
const isActionable = (j: Job) => j.status === 'saved' || j.status === 'tailored';

interface Toast {
  id: number;
  msg: string;
  undo?: { job: Job };
}

// Local inline icons — keep components/Icon.tsx untouched (self-contained diff).
function TrashIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}

function BanIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="10" />
      <path d="m4.9 4.9 14.2 14.2" />
    </svg>
  );
}

function ShieldIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function UndoIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

export default function PipelineQueue({
  queuedJobs,
  onOpenApplications,
}: {
  queuedJobs: Job[];
  onOpenApplications?: () => void;
}) {
  const [items, setItems] = useState<Job[]>(() =>
    queuedJobs.filter((j) => !isVetoed(j))
  );
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState<Job | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Job | null>(null);
  const [vetoTarget, setVetoTarget] = useState<Job | null>(null);
  const [vetoNote, setVetoNote] = useState('');
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [sweeping, setSweeping] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [panelKey, setPanelKey] = useState(0);
  const toastSeq = useRef(0);

  // Server data is the source of truth on (re)render/refresh.
  useEffect(() => {
    setItems(queuedJobs.filter((j) => !isVetoed(j)));
  }, [queuedJobs]);

  const setBusyJob = (id: string, on: boolean) =>
    setBusy((b) => ({ ...b, [id]: on }));
  const anyBusy = sweeping || Object.values(busy).some(Boolean);

  function pushToast(msg: string, undo?: { job: Job }) {
    const id = ++toastSeq.current;
    setToasts((t) => [...t, { id, msg, undo }]);
    window.setTimeout(
      () => setToasts((t) => t.filter((x) => x.id !== id)),
      8000
    );
  }
  const dismissToast = (id: number) =>
    setToasts((t) => t.filter((x) => x.id !== id));

  const removeFromQueue = (id: string) =>
    setItems((xs) => xs.filter((x) => x.id !== id));

  // --- Remove: DELETE /api/jobs/[id] (hard delete, saved/tailored only) ---
  async function handleRemove(job: Job) {
    setBusyJob(job.id, true);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${job.id}`, { method: 'DELETE' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          (d as { error?: string }).error || `Remove failed (${res.status})`
        );
      removeFromQueue(job.id);
      setRemoveTarget(null);
      pushToast(`Removed ${job.company} — ${job.title} from the pipeline.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Remove failed');
      setRemoveTarget(null);
    } finally {
      setBusyJob(job.id, false);
    }
  }

  // --- Don't apply: POST /api/jobs/[id]/veto (soft, restorable) ---
  async function handleVeto(job: Job) {
    setBusyJob(job.id, true);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${job.id}/veto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: vetoNote.trim() || undefined }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          (d as { error?: string }).error || `Couldn't save (${res.status})`
        );
      removeFromQueue(job.id);
      setVetoTarget(null);
      setVetoNote('');
      pushToast(`Got it — we won't apply to ${job.company}.`, { job });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
      setVetoTarget(null);
    } finally {
      setBusyJob(job.id, false);
    }
  }

  // --- Undo: DELETE /api/jobs/[id]/veto (restore a vetoed job) ---
  async function handleUndoVeto(t: Toast) {
    const job = t.undo?.job;
    if (!job) return;
    dismissToast(t.id);
    setBusyJob(job.id, true);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${job.id}/veto`, {
        method: 'DELETE',
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          (d as { error?: string }).error || `Restore failed (${res.status})`
        );
      setItems((xs) =>
        xs.some((x) => x.id === job.id) ? xs : [...xs, job]
      );
      pushToast(`Restored ${job.company} — it's back in the queue.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Restore failed');
    } finally {
      setBusyJob(job.id, false);
    }
  }

  // --- Block company: POST blocklist, then veto this company's open rows ---
  async function handleBlockCompany(company: string) {
    setError(null);
    setSweeping(true);
    try {
      const res = await fetch('/api/client/blocklist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          (d as { error?: string }).error || `Block failed (${res.status})`
        );
      setPanelKey((k) => k + 1); // refresh the blocklist panel
      const removed = await sweepCompanyRows(company);
      pushToast(
        `Blocked ${company} — it won't be sourced again.` +
          (removed > 0
            ? ` Removed ${removed} open job${removed === 1 ? '' : 's'} for this company.`
            : '')
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Block failed');
    } finally {
      setSweeping(false);
    }
  }

  // Veto every queued row of a blocked company so it leaves the queue now (the
  // blocklist itself only stops FUTURE refills; existing rows need this sweep).
  async function sweepCompanyRows(company: string): Promise<number> {
    const affected = items.filter(
      (j) => j.company === company && isActionable(j) && !isVetoed(j)
    );
    let done = 0;
    for (const j of affected) {
      try {
        const res = await fetch(`/api/jobs/${j.id}/veto`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note: `Blocked company: ${company}` }),
        });
        if (res.ok) {
          removeFromQueue(j.id);
          done++;
        }
      } catch {
        // keep the row; it will be filtered by the veto anyway
      }
    }
    return done;
  }

  // Live tailoring progress for the job open in the detail modal (same 2s
  // polling pattern as the Applications tab).
  useEffect(() => {
    const job = detail;
    if (!job || !job.tailor_status) return;
    let stopped = false;
    const tick = async () => {
      if (stopped) return true;
      const res = await fetch(`/api/client/jobs/${job.id}`, {
        cache: 'no-store',
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (stopped || !res) return true;
      setDetail((prev) =>
        prev && prev.id === res.id ? { ...prev, ...res } : prev
      );
      setItems((xs) =>
        xs.map((x) => (x.id === res.id ? { ...x, ...res } : x))
      );
      return Boolean(res.tailor_status);
    };
    const id = setInterval(async () => {
      if (!(await tick())) clearInterval(id);
    }, 2000);
    tick();
    return () => {
      stopped = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((j) =>
      [j.company, j.title, j.location ?? '', j.board]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [items, query]);

  const tailoringNow = items.filter((j) => Boolean(j.tailor_status)).length;

  return (
    <section data-onboard="client-pipeline">
      {/* Header + queue summary */}
      <div className="panel p-4 mb-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex items-center gap-3">
            <div className="text-3xl font-bold text-brand-blue">{items.length}</div>
            <div>
              <div className="font-semibold text-navy-100">jobs queued for the worker</div>
              <div className="text-sm text-navy-400">
                Saved roles we&apos;re preparing to apply to. {tailoringNow > 0 && (
                  <span className="text-brand-blue">{tailoringNow} tailoring right now.</span>
                )}
              </div>
            </div>
          </div>
          <div className="sm:ml-auto flex items-center gap-2">
            {anyBusy && (
              <span className="inline-flex items-center gap-1.5 text-xs text-navy-400">
                <Spinner size={14} /> Working…
              </span>
            )}
            <button
              onClick={() => onOpenApplications?.()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-md bg-navy-800 text-navy-200 hover:bg-navy-750"
            >
              Applied jobs <External size={13} />
            </button>
          </div>
        </div>
        <p className="text-xs text-navy-500 mt-2">
          Jobs you told us not to apply to are hidden here — you can restore them
          from the History page. Once a job has been applied to, it can&apos;t be
          removed; that&apos;s the application record.
        </p>
      </div>

      {/* Error banner */}
      {error && (
        <div className="panel p-3 mb-4 flex items-center justify-between gap-3 border border-red-500/30 bg-red-500/10">
          <p className="text-sm text-brand-red">{error}</p>
          <button
            onClick={() => setError(null)}
            className="text-xs text-navy-400 hover:text-navy-100 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Search */}
      <div className="relative mb-4">
        <Search
          size={15}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-500"
        />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search the queue by company, role, location or board…"
          className="w-full bg-navy-950 border border-navy-700 rounded-md pl-9 pr-3 py-2.5 text-sm text-navy-100 placeholder:text-navy-500 focus:outline-none focus:border-brand-blue"
        />
      </div>

      {/* Queue list */}
      {filtered.length === 0 ? (
        <div className="panel p-6 text-center">
          {items.length === 0 ? (
            <>
              <div className="mb-2 text-navy-500">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <p className="text-sm text-navy-400">
                Nothing queued right now — the worker is sourcing new jobs for
                you. New roles will appear here before they&apos;re applied to.
              </p>
            </>
          ) : (
            <p className="text-sm text-navy-400">
              No jobs match &ldquo;{query}&rdquo;. Try a different search.
            </p>
          )}
        </div>
      ) : (
        <div className="panel divide-y divide-navy-800" data-onboard="client-queue">
          {filtered.map((job) => {
            const actionable = isActionable(job);
            const jobBusy = Boolean(busy[job.id]);
            const stage = job.tailor_status as string | null | undefined;
            return (
              <div
                key={job.id}
                className="px-4 py-3 flex flex-col md:flex-row md:items-center gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-navy-100">{job.company}</span>
                    <StatusBadge status={job.status} />
                    {stage && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-brand-blue bg-brand-blue/10 border border-brand-blue/30 rounded-md px-2 py-0.5">
                        <Spinner size={11} />
                        {TAILOR_STAGES.find((s) => s.id === stage)?.label ??
                          stage}
                      </span>
                    )}
                    {job.ats_score != null && (
                      <span
                        className={`inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded-md border ${
                          job.ats_score >= 70
                            ? 'text-brand-green border-brand-green/40 bg-brand-green/10'
                            : job.ats_score >= 45
                              ? 'text-amber-400 border-amber-400/40 bg-amber-400/10'
                              : 'text-brand-red border-red-400/40 bg-red-400/10'
                        }`}
                        title="ATS fit score"
                      >
                        ATS {job.ats_score}/100
                      </span>
                    )}
                  </div>
                  <div className="text-sm text-navy-400 truncate mt-0.5">
                    {job.title}
                    {job.location ? ` · ${job.location}` : ''}
                    <span className="text-navy-600 capitalize"> · {job.board}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap md:shrink-0">
                  <button
                    onClick={() => setDetail(job)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md bg-navy-800 text-navy-200 hover:bg-navy-750"
                  >
                    View JD <External size={12} />
                  </button>
                  {jobBusy ? (
                    <span className="inline-flex px-2.5 py-1.5">
                      <Spinner size={14} className="text-navy-400" />
                    </span>
                  ) : (
                    <>
                      <button
                        onClick={() => {
                          setVetoNote('');
                          setVetoTarget(job);
                        }}
                        disabled={!actionable}
                        title={
                          actionable
                            ? "Don't apply to this job"
                            : 'Only queued jobs (saved/tailored) can be vetoed'
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-amber-400/40 text-amber-400 hover:bg-amber-400/10 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <BanIcon /> Don&apos;t apply
                      </button>
                      <button
                        onClick={() => setRemoveTarget(job)}
                        disabled={!actionable}
                        title={
                          actionable
                            ? 'Remove from the pipeline'
                            : 'Already applied/skipped — cannot be removed'
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-red-400/40 text-brand-red hover:bg-red-400/10 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <TrashIcon /> Remove
                      </button>
                      <button
                        onClick={() => handleBlockCompany(job.company)}
                        disabled={sweeping || !actionable}
                        title="Never apply to this company again"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md text-navy-400 hover:text-navy-100 hover:bg-navy-800 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ShieldIcon /> Block co.
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Blocklist management */}
      <div className="mt-4">
        <BlocklistPanel
          refreshKey={panelKey}
          onCompanyBlocked={(company) => {
            sweepCompanyRows(company).then((n) => {
              if (n > 0)
                pushToast(
                  `Removed ${n} open job${n === 1 ? '' : 's'} from blocked company ${company}.`
                );
            });
          }}
        />
      </div>

      {/* --- Confirm: Remove --- */}
      <Modal
        open={!!removeTarget}
        onClose={() => setRemoveTarget(null)}
        title="Remove this job?"
        subtitle={removeTarget ? `${removeTarget.company} · ${removeTarget.title}` : ''}
        footer={
          <>
            <button
              onClick={() => setRemoveTarget(null)}
              className="px-3 py-2 rounded-md text-sm text-navy-300 hover:bg-navy-800"
            >
              Cancel
            </button>
            <button
              onClick={() => removeTarget && handleRemove(removeTarget)}
              disabled={!removeTarget}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-sm bg-brand-red text-white hover:bg-red-600 disabled:opacity-50"
            >
              <TrashIcon /> Remove job
            </button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-navy-400">
          <p>
            This permanently removes the job from your pipeline. It can&apos;t be
            undone.
          </p>
          {removeTarget?.status === 'tailored' && (
            <p className="text-amber-400 bg-amber-400/10 border border-amber-400/30 rounded-md px-3 py-2">
              This job has a tailored resume — removing it deletes that work too.
            </p>
          )}
          <p className="text-xs text-navy-500">
            Once a job has been applied to it can&apos;t be removed — that&apos;s the
            application record.
          </p>
        </div>
      </Modal>

      {/* --- Modal: Don't apply (veto) --- */}
      <Modal
        open={!!vetoTarget}
        onClose={() => setVetoTarget(null)}
        title="Don't apply to this job?"
        subtitle={vetoTarget ? `${vetoTarget.company} · ${vetoTarget.title}` : ''}
        footer={
          <>
            <button
              onClick={() => setVetoTarget(null)}
              className="px-3 py-2 rounded-md text-sm text-navy-300 hover:bg-navy-800"
            >
              Cancel
            </button>
            <button
              onClick={() => vetoTarget && handleVeto(vetoTarget)}
              disabled={!vetoTarget}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-sm bg-amber-500 text-navy-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <BanIcon size={15} /> Don&apos;t apply
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-navy-400">
            We&apos;ll skip this one — it leaves the queue and the worker will see
            it as blocked. You can undo this at any time.
          </p>
          <label className="block">
            <span className="th-uppercase mb-1 block">Reason (optional)</span>
            <textarea
              value={vetoNote}
              onChange={(e) => setVetoNote(e.target.value)}
              maxLength={300}
              rows={3}
              placeholder="e.g. duplicate posting, wrong location, already applied myself…"
              className="w-full bg-navy-950 border border-navy-700 rounded-md px-3 py-2 text-sm text-navy-100 placeholder:text-navy-500 focus:outline-none focus:border-brand-blue"
            />
          </label>
        </div>
      </Modal>

      {/* --- Modal: Job detail (JD + fit + tailoring progress) --- */}
      <Modal
        open={!!detail}
        onClose={() => setDetail(null)}
        title={detail?.title ?? ''}
        subtitle={detail ? `${detail.company} · ${detail.location ?? ''}` : ''}
        wide
      >
        {detail && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 flex-wrap">
              <StatusBadge status={detail.status} />
              <span className="text-xs text-navy-500 capitalize">{detail.board}</span>
              {detail.ats_score != null && (
                <span
                  className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md border ${
                    detail.ats_score >= 70
                      ? 'text-brand-green border-brand-green/40 bg-brand-green/10'
                      : detail.ats_score >= 45
                        ? 'text-amber-400 border-amber-400/40 bg-amber-400/10'
                        : 'text-brand-red border-red-400/40 bg-red-400/10'
                  }`}
                  title={
                    detail.ats_feedback?.overallScore != null
                      ? 'ATS fit score'
                      : undefined
                  }
                >
                  ATS {detail.ats_score}/100
                </span>
              )}
              <a
                href={detail.url}
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-sm text-brand-blue hover:underline"
              >
                View posting <External size={13} />
              </a>
            </div>

            {detail.tailor_status && (
              <div className="rounded-md border border-brand-blue/40 bg-brand-blue/10 px-4 py-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-brand-blue">
                  <Spinner size={14} />
                  Tailoring your resume in real time
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                  {TAILOR_STAGES.map((s) => {
                    const active = s.id === detail.tailor_status;
                    const passed =
                      STAGE_ORDER[(detail.tailor_status as string) ?? ''] >
                      STAGE_ORDER[s.id];
                    return (
                      <span
                        key={s.id}
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 border font-medium ${
                          active
                            ? 'text-white bg-brand-blue border-brand-blue'
                            : passed
                              ? 'text-brand-green border-brand-green/40 bg-brand-green/10'
                              : 'text-navy-500 border-navy-700'
                        }`}
                      >
                        {passed ? <StepCheck /> : active ? <StepDot /> : null}
                        {s.label}
                      </span>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-navy-400">
                  The tailored resume and ATS score appear here the moment
                  they&apos;re ready — this box updates live.
                </p>
              </div>
            )}

            {detail.tailored_resume && (
              <div>
                <h3 className="th-uppercase mb-1">Tailored Resume</h3>
                <pre className="text-xs text-navy-300 whitespace-pre-wrap font-mono bg-navy-950 border border-navy-800 rounded-md p-3 max-h-48 overflow-y-auto">
                  {detail.tailored_resume}
                </pre>
              </div>
            )}

            <div>
              <h3 className="th-uppercase mb-1">Job Description</h3>
              <div className="text-sm text-navy-400 whitespace-pre-wrap max-h-72 overflow-y-auto">
                {detail.description || '—'}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* --- Toasts (with Undo for vetoes) --- */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-full max-w-sm">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="panel p-3 flex items-center gap-3 shadow-2xl"
          >
            <p className="text-sm text-navy-200 flex-1">{t.msg}</p>
            {t.undo && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleUndoVeto(t)}
                  disabled={Boolean(busy[t.undo.job.id])}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md bg-brand-greenDark text-white hover:bg-brand-green disabled:opacity-50"
                >
                  <UndoIcon size={12} /> Undo
                </button>
                <button
                  onClick={() => dismissToast(t.id)}
                  className="p-1.5 text-navy-500 hover:text-navy-200"
                  aria-label="Dismiss"
                >
                  <span className="sr-only">Dismiss</span>
                  <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/* Inline status glyphs for the tailoring stage list — check for passed
   stages, dot for the active one (10px, stroke 1.5, currentColor). */
function StepCheck() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function StepDot() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}