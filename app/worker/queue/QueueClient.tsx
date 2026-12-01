'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import DashboardLayout from '@/components/DashboardLayout';
import JobTable from '@/components/JobTable';
import { CheckCircle, Ban, Target } from '@/components/Icon';
import type { Job, Profile, User } from '@/lib/types';

const SCROLL_KEY = 'jobbidder_queue_scroll';

// Boards available to the worker's self-serve refill. Only boards that reliably
// return STRICT remote jobs. LinkedIn excluded (its free/guest scrape has no
// remote/onsite signal and yields ~0 strict-remote). Others excluded: dead/banned.
const REFILL_BOARDS = [
  { site: 'greenhouse', label: 'Greenhouse' },
  { site: 'builtin', label: 'BuiltIn' },
  { site: 'jobicy', label: 'Jobicy' },
  { site: 'workingnomads', label: 'WorkingNomads' },
  { site: 'ashby', label: 'Ashby' },
  { site: 'dice', label: 'Dice' },
  { site: 'sprout', label: 'Sprout Social' },
];

export default function QueueClient({
  user,
  nav,
  jobs,
  profiles,
  clientProfiles,
  initialClientId = 'all',
  quota,
  weeklyApplied,
  weeklySkipped,
  clientStats,
  weeklyEarnings,
  earningsByClient,
  clientRoles,
  redoJobs = [],
}: {
  user: User;
  nav: { href: string; label: string; badge?: number }[];
  jobs: Job[];
  profiles: Profile[];
  clientProfiles?: Profile[];
  /** Client to start on, from ?client= in the URL (validated server-side). Passed
   *  down so the switcher survives a refresh / browser back. */
  initialClientId?: string;
  quota: number;
  weeklyApplied: number;
  weeklySkipped: number;
  /** Per-client weekly stats (applied/skipped/quota) so the switcher can show
   *  the selected client's numbers. Optional for backward compat. */
  clientStats?: Record<string, { applied: number; skipped: number; quota: number }>;
  /** Aggregated weekly earnings pool across the worker's clients. */
  weeklyEarnings?: { earnedNaira: number; weeklyCapNaira: number; countThisWeek: number };
  /** Earnings per client (for the client switcher). */
  earningsByClient?: Record<string, { earnedNaira: number; weeklyCapNaira: number; countThisWeek: number }>;
  /** Role guide per assigned client (which roles the resume supports). */
  clientRoles?: Record<string, {
    headline: string;
    families: { id: string; label: string; exampleTitles: string[]; skipNote: string }[];
    exampleTitles: string[];
    skipNote: string;
  }>;
  /** Applications a client flagged for redo. Shown via the ?redo=1 filter so the
   *  worker can see exactly what needs reworking, with the client's reason. */
  redoJobs?: Job[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [clientId, setClientId] = useState(initialClientId);
  const [actionError, setActionError] = useState<string | null>(null);
  // Worker self-refill state
  const [refillState, setRefillState] = useState<{
    preset: string; boards: string[]; busy: boolean; msg: string | null; error: string | null; done: boolean;
    progress: { step: number; totalSteps: number; current: string; jobsFound: number } | null;
  }>({
    preset: '',
    boards: [],
    busy: false,
    msg: null,
    error: null,
    done: false,
    progress: null,
  });
  // Local copy of the jobs list used for OPTIMISTIC quick-actions: flipping a
  // job's status re-renders instantly instead of waiting for a full
  // server round-trip + router.refresh(). Re-seed whenever the server sends a
  // fresh list (e.g. after a refresh reconciles weekly-stats on another action).
  const [jobsState, setJobsState] = useState<Job[]>(jobs);
  useEffect(() => {
    setJobsState(jobs);
  }, [jobs]);
  // Real-time signal that the admin-toggled DAILY AUTO-REFILL is running. While
  // active, the manual Refill button is disabled + a banner shows "in progress",
  // so a worker can't stack a manual scrape on the nightly one (which caused
  // duplicate entries). Polls the lightweight status endpoint every 3s.
  const [autoRefill, setAutoRefill] = useState<{
    active: boolean; currentName: string | null; currentStep: string;
    totalJobsAdded: number; totalProfiles: number; message: string;
  }>({ active: false, currentName: null, currentStep: 'Idle', totalJobsAdded: 0, totalProfiles: 0, message: 'Idle' });
  useEffect(() => {
    let dead = false;
    const poll = async () => {
      if (dead) return;
      try {
        const r = await fetch('/api/auto-refill/status');
        if (r.ok) {
          const d = await r.json();
          setAutoRefill({
            active: !!d.active,
            currentName: d.currentName ?? null,
            currentStep: d.currentStep ?? 'Idle',
            totalJobsAdded: d.totalJobsAdded ?? 0,
            totalProfiles: d.totalProfiles ?? 0,
            message: d.message ?? 'Idle',
          });
        }
      } catch {}
      if (!dead) setTimeout(poll, 3000);
    };
    poll();
    return () => { dead = true; };
  }, []);
  // On initial mount with a specific client, default the preset to its
  // "General" preset so the one-click broad refill is preselected.
  useEffect(() => {
    if (clientId === 'all' || !clientId) return;
    const profile = (clientProfiles ?? []).find((p) => p.id === clientId);
    const general = (profile?.presets ?? []).find((p: { name: string }) => p.name === 'General');
    if (general?.id) {
      setRefillState((s) => (s.preset ? s : { ...s, preset: general.id }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientProfiles, clientId]);
  // Pagination-aware "Jump to my spot": {id, nonce} handed to JobTable, which
  // navigates to the job's page and scrolls to the row. A fresh nonce per click
  // ensures repeat clicks on the same job re-trigger the effect.
  const [pendingJump, setPendingJump] = useState<{ id: string; n: number } | null>(null);

  const requestJump = useCallback((jobId: string) => {
    setPendingJump({ id: jobId, n: Date.now() });
  }, []);

  // Switch the active client AND mirror it into the URL (?client=<id>) so the
  // selection survives a refresh, browser back, or a later "Back to queue".
  function switchClient(id: string) {
    setClientId(id);
    // Auto-select the client's "General" preset by default so the one-click
    // broad refill is the immediate action (workers can still pick a specific
    // role-family preset from the dropdown).
    const profile = (clientProfiles ?? []).find((p) => p.id === id);
    const general = (profile?.presets ?? []).find((p: { name: string }) => p.name === 'General');
    setRefillState((s) => ({ ...s, preset: general?.id ?? '', error: null, msg: null, done: false }));
    const qs = id === 'all' ? '' : `?client=${id}`;
    router.replace(`/worker/queue${qs}`, { scroll: false });
  }

  const filteredJobs = clientId === 'all'
    ? jobsState
    : jobsState.filter((j) => j.profile_id === clientId);

  // Internal queue tabs: which subset of the client-filtered jobs show.
  const [queueTab, setQueueTab] = useState<'working' | 'applied' | 'skipped' | 'redo'>('working');
  // Redo = applications a client flagged and the worker has not reworked yet.
  // These stay in their own view instead of mixing into Working, because they
  // are already-applied jobs that need revisiting, not new work.
  const redoFiltered =
    clientId === 'all' ? redoJobs : redoJobs.filter((j) => j.profile_id === clientId);
  // working = unworked rows only. This must be a POSITIVE list, not "everything
  // that isn't applied/skipped": statuses like confirmed, interview and failed
  // were being bucketed into Working, so a finished interview or a failed
  // submission would show up as a job still waiting to be worked.
  const tabJobs =
    queueTab === 'redo'
      ? redoFiltered
      : queueTab === 'applied'
        ? filteredJobs.filter((j) => j.status === 'applied')
        : queueTab === 'skipped'
          ? filteredJobs.filter((j) => j.status === 'skipped')
          : filteredJobs.filter((j) => j.status === 'saved' || j.status === 'tailored');

  // Role guide for the currently selected client. On the 'all' aggregate, show
  // the guide when the worker has exactly ONE client (defaults to 'all' but the
  // guide still makes sense); hide it only when mixing multiple clients.
  const activeRoleGuide =
    clientRoles == null
      ? undefined
      : clientId !== 'all'
        ? clientRoles[clientId]
        : (clientProfiles ?? []).length === 1
          ? clientRoles[clientProfiles![0].id]
          : undefined;

  // Weekly cards follow the switcher: 'all' shows the aggregate, a specific
  // client shows that client's own applied/skipped/quota for the week.
  const selected = clientStats?.[clientId];
  const cardQuota = selected ? selected.quota : quota;
  const cardApplied = selected ? selected.applied : weeklyApplied;
  const cardSkipped = selected ? selected.skipped : weeklySkipped;
  // Earnings pool for the selected client (or the aggregate). Only worker-safe
  // fields (naira + cap + count) ever reach the client. `clientId` is the
  // profile id; 'all' falls back to the aggregate.
  const selectedEarn = clientId !== 'all' && earningsByClient?.[clientId]
    ? earningsByClient[clientId]
    : weeklyEarnings;
  const cardEarnings = {
    earned: selectedEarn?.earnedNaira ?? 0,
    cap: selectedEarn?.weeklyCapNaira ?? 0,
    count: selectedEarn?.countThisWeek ?? 0,
    pct: selectedEarn && selectedEarn.weeklyCapNaira > 0
      ? Math.min(100, (selectedEarn.earnedNaira / selectedEarn.weeklyCapNaira) * 100)
      : 0,
    maxed: !!selectedEarn && selectedEarn.earnedNaira >= selectedEarn.weeklyCapNaira && selectedEarn.weeklyCapNaira > 0,
  };
  function naira(v: number): string {
    return `₦${Math.round(v).toLocaleString('en-US')}`;
  }

  // ---- Scroll preservation across queue <-> job navigation ----
  // Next.js App Router resets scroll to top on navigation BEFORE the queue
  // unmounts, so capturing scroll in unmount/pagehide gets a stale 0. Instead
  // we continuously persist the queue's scroll offset as the user scrolls
  // (cheap), then restore it on (a) full loads, (b) popstate/Back, and (c)
  // pathname re-entry to /worker/queue.
  const saveScroll = () => {
    try { sessionStorage.setItem(SCROLL_KEY, String(window.scrollY || 0)); }
    catch { /* storage may be unavailable */ }
  };
  const restoreScroll = () => {
    // The queue table renders asynchronously (esp. through a slow tunnel), so a
    // one-shot scrollTo often fires before the page is tall enough and gets
    // clamped to the top. Retry until the target is actually reachable or the
    // page stabilizes. Cheap: a handful of rAF ticks over ~600ms max.
    // Guard against a missing/corrupt stored value (NaN/negative) so scrollTo
    // is never called with an invalid target.
    const raw = sessionStorage.getItem(SCROLL_KEY) || '0';
    sessionStorage.removeItem(SCROLL_KEY);
    const parsed = Number(raw);
    const y = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    if (y <= 0) return;
    let attempt = 0;
    const maxTicks = 24; // ~2s of rAF frames
    const tick = () => {
      attempt += 1;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (attempt < maxTicks && maxScroll < y) {
        // Page not tall enough yet (table still loading) -> retry next frame.
        requestAnimationFrame(tick);
        return;
      }
      try { window.scrollTo({ top: Math.min(y, maxScroll), left: 0, behavior: 'instant' as ScrollBehavior }); } catch { /* ignore */ }
    };
    requestAnimationFrame(tick);
  };

  useEffect(() => {
    // Persist live scroll ONLY while we're on the queue, so a stale value from
    // the job page (scroll 0) can't overwrite the saved offset. Capture is
    // throttled via requestAnimationFrame for cheapness. We deliberately do
    // NOT save on pagehide/unmount — the router resets scroll to 0 before
    // those fire, which would clobber the correct value we already persisted.
    let scheduled = false;
    const onScroll = () => {
      if (pathname !== '/worker/queue') return;
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        saveScroll();
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('popstate', restoreScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('popstate', restoreScroll);
    };
  }, [pathname]);

  // Restore on normal (non-back) re-entry too, e.g. landing on the queue.
  useEffect(() => {
    if (pathname === '/worker/queue') {
      restoreScroll();
    }
  }, [pathname]);

  const quickAction = useCallback(async (job: Job, action: 'applied' | 'skipped' | 'saved') => {
    setActionError(null);
    const prevStatus = job.status;
    const prevSubmitted = job.submitted_at;
    // Optimistic flip: repaint the row NOW so the UI feels instant, then do the
    // PATCH in the background. Revert + show the error if the server disagrees.
    setJobsState((prev) =>
      prev.map((j) =>
        j.id === job.id
          ? {
              ...j,
              status: action,
              submitted_at: action === 'applied' ? (j.submitted_at ?? new Date().toISOString()) : j.submitted_at,
            }
          : j
      )
    );
    try {
      const res = await fetch(`/api/jobs/${job.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: action,
          ...(action === 'applied' ? { submitted_at: new Date().toISOString() } : {}),
        }),
      });
      if (!res.ok) {
        // Revert the optimistic change and surface the real error.
        const d = await res.json().catch(() => null);
        console.warn('Queue action failed', d?.error || res.status);
        setJobsState((prev) =>
          prev.map((j) =>
            j.id === job.id
              ? { ...j, status: prevStatus, submitted_at: prevSubmitted }
              : j
          )
        );
        setActionError(d?.error || `Action failed (${res.status}) — please retry.`);
        return; // don't refresh on failure — the row was reverted
      }
    } catch (e) {
      console.warn('Queue action error', e);
      // Revert + surface the network error.
      setJobsState((prev) =>
        prev.map((j) => (j.id === job.id ? { ...j, status: prevStatus, submitted_at: prevSubmitted } : j))
      );
      setActionError('Action failed — network error. Please retry.');
      return;
    }
    // Success: reconcile in the background so the weekly-stat banner stays
    // accurate, without blocking the row's already-instant repaint.
    router.refresh();
  }, []);

  // Worker self-refill: POST /api/worker-refill with the selected client + preset.
  // For a single-client worker, the default 'all' view maps to that one client.
  // Rate-limited server-side (30 min).
  async function doRefill() {
    const refillProfileId =
      clientId !== 'all' && clientId
        ? clientId
        : (clientProfiles ?? []).length === 1
          ? clientProfiles![0].id
          : null;
    if (!refillProfileId) {
      setRefillState((s) => ({ ...s, error: 'Select a client first.', msg: null }));
      return;
    }
    // Don't let a worker stack a manual refill on the running nightly scan.
    if (autoRefill.active) {
      setRefillState((s) => ({ ...s, error: 'Auto-refill is in progress — new jobs will arrive in a moment.', msg: null }));
      return;
    }
    setRefillState((s) => ({ ...s, busy: true, error: null, msg: null, done: false, progress: null }));
    try {
      const res = await fetch('/api/worker-refill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
        profileId: refillProfileId,
        presetId: refillState.preset || undefined,
        sites: refillState.boards.length ? refillState.boards : undefined,
      }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRefillState((s) => ({ ...s, error: data?.error || `Refill failed (${res.status})`, busy: false, done: true }));
        return;
      }
      const added = data?.jobs_added ?? 0;
      setRefillState((s) => ({
        ...s,
        busy: false,
        msg: added > 0
          ? `✓ Added ${added} new job${added === 1 ? '' : 's'}${data?.deduped_by_company ? ' (kept 1 per company)' : ''}.`
          : 'No new jobs found this round — try a different board or preset.',
        error: null,
        done: true,
      }));
      router.refresh();
    } catch (e) {
      setRefillState((s) => ({ ...s, busy: false, error: 'Network error — please retry.', msg: null, done: true }));
    }
  }

  const selProfile = clientId !== 'all' ? clientProfiles?.find((p) => p.id === clientId) : undefined;

  // ---- Manual "Add Job" (worker-sourced application) ----
  const [addOpen, setAddOpen] = useState(false);
  const [addState, setAddState] = useState<{
    url: string; title: string; company: string; description: string; busy: boolean; error: string | null; msg: string | null;
  }>({ url: '', title: '', company: '', description: '', busy: false, error: null, msg: null });
  const resetAdd = () => setAddState({ url: '', title: '', company: '', description: '', busy: false, error: null, msg: null });

  async function addManualJob() {
    const profileId =
      clientId !== 'all' && clientId
        ? clientId
        : (clientProfiles ?? []).length === 1
          ? clientProfiles![0].id
          : null;
    if (!profileId) {
      setAddState((s) => ({ ...s, error: 'Select a client first.', msg: null }));
      return;
    }
    if (!addState.url.trim()) {
      setAddState((s) => ({ ...s, error: 'Paste a job posting URL.', msg: null }));
      return;
    }
    setAddState((s) => ({ ...s, busy: true, error: null, msg: null }));
    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile_id: profileId,
          url: addState.url.trim(),
          title: addState.title.trim(),
          company: addState.company.trim(),
          description: addState.description.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAddState((s) => ({ ...s, busy: false, error: data?.error || `Add failed (${res.status})`, msg: null }));
        return;
      }
      setAddState((s) => ({ ...s, busy: false, msg: '✓ Added to your queue.', error: null }));
      resetAdd();
      setAddOpen(false);
      router.refresh();
    } catch {
      setAddState((s) => ({ ...s, busy: false, error: 'Network error — please retry.', msg: null }));
    }
  }

  // Poll live refill progress while a refill is running, so the worker sees real
  // progress (current board/search, job count) instead of a blanket time estimate.
  useEffect(() => {
    if (!refillState.busy || refillState.done) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/worker-refill/progress', { cache: 'no-store' });
        if (cancelled) return;
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          const p = data?.progress;
          if (p && typeof p.totalSteps === 'number') {
            setRefillState((s) =>
              s.busy ? { ...s, progress: { step: p.step ?? 0, totalSteps: p.totalSteps, current: p.current ?? '', jobsFound: p.jobsFound ?? 0 } } : s
            );
          }
        }
      } catch { /* transient poll error — ignore, keep trying */ }
    };
    poll();
    const iv = setInterval(poll, 2000);
    return () => { cancelled = true; clearInterval(iv); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refillState.busy, refillState.done]);

  const presets = ((selProfile?.presets ?? []) as { id: string; name: string }[]).slice().sort((a, b) => {
    // General first — it's the broad one-click refill most workers want; the
    // specific role-family presets come after for targeted refinement.
    const ga = a.name === 'General' ? 0 : 1;
    const gb = b.name === 'General' ? 0 : 1;
    return ga - gb;
  });

  return (
    <DashboardLayout user={user} nav={nav} active="/worker/queue">
      <div className="mb-4">
        {actionError && (
          <div className="mb-4 text-sm text-brand-red bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
            {actionError}
          </div>
        )}
        <div data-onboard="queue-header" className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-xl font-semibold text-pretty text-navy-100">My Queue</h1>
          {/* Client switcher — shown only when this worker handles >1 client */}
          {(clientProfiles ?? []).length > 1 && (
            <div className="flex flex-wrap items-center gap-1 rounded-md border border-navy-700 p-0.5 w-fit">
              <button
                onClick={() => switchClient('all')}
                className={`px-2.5 py-1 text-xs font-medium rounded ${
                  clientId === 'all' ? 'bg-brand-green/15 text-brand-green' : 'text-navy-400 hover:text-navy-200'
                }`}
              >
                All
              </button>
              {(clientProfiles ?? []).map((cp) => (
                <button
                  key={cp.id}
                  onClick={() => switchClient(cp.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded ${
                    clientId === cp.id ? 'bg-brand-green/15 text-brand-green' : 'text-navy-400 hover:text-navy-200'
                  }`}
                >
                  {cp.name}
                </button>
              ))}
            </div>
          )}
          {/* Worker self-refill — shown when a specific client is selected, or
              when the worker has exactly ONE client (defaults to 'all' but the
              refill is against that single client, so show it). */}
          {(clientId !== 'all' || (clientProfiles ?? []).length === 1) && (
            <div data-onboard="refill" className="flex flex-col items-stretch sm:items-end gap-1.5 w-full sm:w-auto">
              {autoRefill.active && (
                <div className="inline-flex items-center gap-2 text-xs font-medium text-brand-green bg-brand-green/10 border border-brand-green/30 rounded-md px-2.5 py-1.5 w-full sm:w-auto">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand-green opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-brand-green" />
                  </span>
                  Auto-refill in progress
                  <span className="text-navy-300 font-normal">
                    {autoRefill.currentName
                      ? `— ${autoRefill.currentName} (${autoRefill.totalJobsAdded} added so far)`
                      : `— ${autoRefill.currentStep}`}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs text-navy-500">Preset</label>
                <select
                  value={refillState.preset}
                  onChange={(e) => setRefillState((s) => ({ ...s, preset: e.target.value, error: null, msg: null }))}
                  className="rounded-md bg-navy-800 border border-navy-700 px-2 py-1.5 text-xs text-navy-100 flex-1 min-w-[120px]"
                >
                  <option value="">Default settings</option>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <button
                  onClick={doRefill}
                  disabled={refillState.busy || autoRefill.active}
                  title={autoRefill.active ? 'Auto-refill is running — new jobs will appear shortly.' : undefined}
                  className="px-3 py-1.5 text-xs font-semibold rounded-md bg-brand-green/20 text-brand-green border border-brand-green/30 hover:bg-brand-green/30 disabled:opacity-50"
                >
                  {autoRefill.active ? 'Auto-refilling…' : refillState.busy ? 'Refilling…' : 'Refill'}
                </button>
                <button
                  onClick={() => { resetAdd(); setAddOpen(true); }}
                  className="px-3 py-1.5 text-xs font-semibold rounded-md bg-navy-700 text-navy-100 border border-navy-600 hover:bg-navy-600"
                  title="Add a job you found yourself (paste the posting link)"
                >
                  ＋ Add Job
                </button>
              </div>
              {/* Board selector: workers pick which boards to scrape. */}
              <div className="flex items-center gap-1 flex-wrap justify-end">
                <span className="text-[10px] uppercase text-navy-500 mr-1">Boards</span>
                {REFILL_BOARDS.map((b) => {
                  const on = refillState.boards.includes(b.site);
                  return (
                    <button
                      key={b.site}
                      type="button"
                      onClick={() =>
                        setRefillState((s) => ({
                          ...s,
                          boards: on ? s.boards.filter((x) => x !== b.site) : [...s.boards, b.site],
                        }))
                      }
                      className={`px-2 py-0.5 text-[10px] rounded-full border transition-colors ${
                        on
                          ? 'bg-brand-green/20 text-brand-green border-brand-green/40'
                          : 'bg-navy-800 text-navy-400 border-navy-700 hover:border-navy-600'
                      }`}
                    >
                      {b.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {/* Refill feedback: live progress while busy, then success / 0-new / error */}
          {refillState.busy && (
            <div className="mt-2 w-full sm:w-80">
              <div className="flex items-center gap-2 text-xs text-navy-300">
                <span className="inline-block h-3 w-3 rounded-full border-2 border-brand-green/40 border-t-brand-green animate-spin" />
                <span>
                  {refillState.progress && refillState.progress.totalSteps > 0
                    ? `Scraping… ${refillState.progress.current || 'working'}`
                    : 'Starting scraper…'}
                </span>
              </div>
              {/* Real progress: step/totalStep + jobs found so far */}
              {refillState.progress && refillState.progress.totalSteps > 0 && (
                <div className="mt-1.5">
                  <div className="flex justify-between text-[10px] text-navy-400 mb-0.5">
                    <span>
                      Step {Math.min(refillState.progress.step + 1, refillState.progress.totalSteps)} of {refillState.progress.totalSteps}
                    </span>
                    <span>{refillState.progress.jobsFound} jobs found</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-navy-800 overflow-hidden">
                    <div
                      className="h-full bg-brand-green transition-all duration-500"
                      style={{ width: `${Math.min(100, ((refillState.progress.step + 1) / refillState.progress.totalSteps) * 100)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
          {refillState.done && !refillState.busy && refillState.msg && !refillState.error && (
            <div className="mt-2 w-full sm:w-96 text-xs rounded-md border px-3 py-2 bg-brand-green/10 border-brand-green/30 text-brand-green">
              {refillState.msg}
            </div>
          )}
          {refillState.done && !refillState.busy && refillState.error && (
            <div className="mt-2 w-full sm:w-96 text-xs rounded-md border px-3 py-2 bg-red-500/10 border-red-500/30 text-brand-red">
              {refillState.error}
            </div>
          )}
          <p className="text-sm text-navy-400">
            {tabJobs.length} jobs
            {clientId !== 'all' && (
              <span className="text-navy-300">
                {' '}for <span className="text-navy-200">{clientProfiles?.find((p) => p.id === clientId)?.name}</span>
              </span>
            )}
          </p>
        </div>
        {/* Roles you can apply for — guides the worker so valid titles aren't skipped recklessly */}
        {activeRoleGuide && (
          <div className="mt-3 rounded-md border border-brand-green/30 bg-brand-green/5 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-brand-green">
              <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
              </svg>
              <span className="text-xs font-semibold uppercase tracking-wide">Roles you can apply for</span>
              {activeRoleGuide.headline && (
                <span className="ml-1 normal-case tracking-normal text-[11px] text-navy-300 font-normal">
                  — {activeRoleGuide.headline}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {activeRoleGuide.families.map((f) => (
                <span key={f.id} className="rounded-full bg-brand-green/15 text-brand-green border border-brand-green/30 px-2 py-0.5 text-[11px] font-medium">
                  {f.label}
                </span>
              ))}
            </div>
            {activeRoleGuide.exampleTitles.length > 0 && (
              <p className="mt-1.5 text-[11px] text-navy-300">
                <span className="text-navy-200 font-medium">Example titles: </span>
                {activeRoleGuide.exampleTitles.join(' · ')}
              </p>
            )}
            {activeRoleGuide.skipNote && (
              <p className="mt-1 text-[11px] text-navy-400">
                <span className="text-navy-300 font-medium">Skip if: </span>
                {activeRoleGuide.skipNote}
              </p>
            )}
          </div>
        )}
        {/* Internal queue tabs: Working (excludes applied) vs Applied */}
        <div data-onboard="queue-tabs" className="mt-2 flex items-center gap-1">
          {(
            [
              { id: 'working' as const, label: 'Working' },
              { id: 'applied' as const, label: 'Applied' },
              { id: 'skipped' as const, label: 'Skipped' },
              { id: 'redo' as const, label: 'Redo' },
            ]
          ).map((t) => {
            const count =
              t.id === 'redo'
                ? redoFiltered.length
                : t.id === 'applied'
                  ? filteredJobs.filter((j) => j.status === 'applied').length
                  : t.id === 'skipped'
                    ? filteredJobs.filter((j) => j.status === 'skipped').length
                    : filteredJobs.filter((j) => j.status === 'saved' || j.status === 'tailored').length;
            const active = queueTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setQueueTab(t.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  active
                    ? 'bg-brand-green/20 text-brand-green border border-brand-green/40'
                    : 'text-navy-400 border border-transparent hover:text-navy-200 hover:bg-navy-800/60'
                }`}
              >
                {t.label} <span className="opacity-70">({count})</span>
              </button>
            );
          })}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <span className="text-xs px-2 py-1 rounded-md bg-brand-green/15 text-brand-green">
            💡 Tip
          </span>
          <p className="text-sm text-navy-400">
            Switch between the <span className="text-navy-200 font-medium">Queue</span> and{' '}
            <span className="text-navy-200 font-medium">History</span> tabs in the top nav. Use{' '}
            <span className="text-navy-200">Queue</span> to apply to jobs, and{' '}
            <span className="text-navy-200">History</span> to see everything you have completed, grouped by week.
          </p>
        </div>
      </div>

      {/* Weekly quota banner — reflects the selected client (or all) */}
      <div data-onboard="stats" className="panel p-4 mb-4 grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <div>
          <div className="th-uppercase flex items-center gap-1.5">
            <CheckCircle size={13} className="text-brand-green" />
            Applied this week
            {clientId !== 'all' && <span className="text-navy-500"> · {clientProfiles?.find((p) => p.id === clientId)?.name}</span>}
          </div>
          <div className={`text-2xl font-semibold ${cardApplied >= cardQuota ? 'text-brand-green' : 'text-navy-100'}`}>
            {cardApplied}
          </div>
        </div>
        <div>
          <div className="th-uppercase flex items-center gap-1.5">
            <Target size={13} className="text-brand-blue" />
            Weekly quota
          </div>
          <div className="text-2xl font-semibold text-navy-100">{cardQuota}</div>
        </div>
        <div>
          <div className="th-uppercase flex items-center gap-1.5">
            <Ban size={13} className="text-navy-500" />
            Skipped this week
          </div>
          <div className="text-2xl font-semibold text-navy-300">{cardSkipped}</div>
        </div>
        <div className="col-span-3">
          <div className="h-2 rounded-full bg-navy-800 overflow-hidden">
            <div
              className={`h-full transition-all ${
                cardApplied >= cardQuota ? 'bg-brand-green' : 'bg-brand-blue'
              }`}
              style={{ width: `${Math.min(100, (cardApplied / Math.max(1, cardQuota)) * 100)}%` }}
            />
          </div>
          <p className="text-xs text-navy-500 mt-1">
            {cardApplied} of {cardQuota} this week (Mon–Sun)
          </p>
        </div>
      </div>

      {/* Earnings pool meter — worker's weekly naira, privacy-safe (no rate) */}
      <div className="panel p-4 mb-4">
        <div className="flex items-center justify-between mb-2">
          <span className="th-uppercase">Weekly earnings pool</span>
          <span className="text-xs text-navy-500">
            resets every Monday{cardEarnings.maxed ? ' · maxed' : ''}
          </span>
        </div>
        <div className="flex items-end gap-3">
          <div
            className={`text-3xl sm:text-4xl font-bold tabular-nums transition-colors ${
              cardEarnings.maxed ? 'text-brand-green' : 'text-brand-blue'
            }`}
          >
            {naira(cardEarnings.earned)}
          </div>
          <div className="text-sm text-navy-400 pb-1">
            of <span className="text-navy-200 font-medium">{naira(cardEarnings.cap)}</span> this week
          </div>
        </div>
        {/* Fill meter with animated gradient + milestone ticks */}
        <div className="relative h-4 rounded-full bg-navy-900 overflow-hidden mt-2">
          <div
            className="earns-fill h-full transition-all duration-700"
            style={{ width: `${cardEarnings.pct}%` }}
          />
        </div>
        <div className="flex justify-between text-[11px] text-navy-500 mt-1">
          <span>{naira(0)}</span>
          <span>{naira(cardEarnings.cap)}</span>
        </div>
        {cardEarnings.maxed && (
          <p className="text-xs text-brand-green mt-1">🎉 Week maxed — see you next Monday!</p>
        )}
      </div>

      <ContinueBanner jobs={tabJobs} onJump={requestJump} />

      <div data-onboard="queue-table">
      <JobTable
        jobs={tabJobs}
        profiles={profiles}
        mode="worker"
        onQuickAction={quickAction}
        gotoJobId={pendingJump?.id}
        gotoJobNonce={pendingJump?.n ?? 0}
      />
      </div>

      {/* Manual "Add Job" modal — worker pastes a posting link they found
          themselves; it enters the queue as `saved` (Working tab). */}
      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-lg border border-navy-700 bg-navy-900 p-5 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-semibold text-navy-100">Add a job you found</h2>
              <button
                onClick={() => setAddOpen(false)}
                className="text-navy-400 hover:text-navy-200 text-lg leading-none"
                aria-label="Close"
              >
                ×
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-navy-400 mb-1">Job posting URL *</label>
                <input
                  value={addState.url}
                  onChange={(e) => setAddState((s) => ({ ...s, url: e.target.value, error: null }))}
                  placeholder="https://company.com/careers/123"
                  className="w-full rounded-md bg-navy-800 border border-navy-700 px-3 py-2 text-sm text-navy-100 placeholder-navy-500 focus:border-brand-green/50 focus:outline-none"
                />
                <p className="text-[10px] text-navy-500 mt-1">Tip: title &amp; company auto-fill from the link if available.</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-navy-400 mb-1">Title</label>
                  <input
                    value={addState.title}
                    onChange={(e) => setAddState((s) => ({ ...s, title: e.target.value }))}
                    placeholder="Auto-fetched"
                    className="w-full rounded-md bg-navy-800 border border-navy-700 px-3 py-2 text-sm text-navy-100 placeholder-navy-500 focus:border-brand-green/50 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-navy-400 mb-1">Company</label>
                  <input
                    value={addState.company}
                    onChange={(e) => setAddState((s) => ({ ...s, company: e.target.value }))}
                    placeholder="Auto-fetched"
                    className="w-full rounded-md bg-navy-800 border border-navy-700 px-3 py-2 text-sm text-navy-100 placeholder-navy-500 focus:border-brand-green/50 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-navy-400 mb-1">Notes / description (optional)</label>
                <textarea
                  value={addState.description}
                  onChange={(e) => setAddState((s) => ({ ...s, description: e.target.value }))}
                  rows={2}
                  placeholder="Optional — auto-fetched from the page if available."
                  className="w-full rounded-md bg-navy-800 border border-navy-700 px-3 py-2 text-sm text-navy-100 placeholder-navy-500 focus:border-brand-green/50 focus:outline-none resize-none"
                />
              </div>
              {addState.error && (
                <div className="text-xs rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-brand-red">
                  {addState.error}
                </div>
              )}
              {addState.msg && (
                <div className="text-xs rounded-md border border-brand-green/30 bg-brand-green/10 px-3 py-2 text-brand-green">
                  {addState.msg}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  onClick={() => setAddOpen(false)}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-navy-700 text-navy-300 hover:text-navy-100"
                >
                  Cancel
                </button>
                <button
                  onClick={addManualJob}
                  disabled={addState.busy}
                  className="px-3 py-1.5 text-xs font-semibold rounded-md bg-brand-green text-navy-950 hover:bg-brand-green/90 disabled:opacity-50"
                >
                  {addState.busy ? 'Adding…' : 'Add to queue'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}

// ---- Continue where I left off -------------------------------------------
// The worker's most-recently-viewed (saved) job. A "Jump to my spot" button
// tells the parent + JobTable to scroll the queue to that row — JobTable owns
// the scroll because pagination may need to flip to the job's page first.
function ContinueBanner({ jobs, onJump }: { jobs: Job[]; onJump: (jobId: string) => void }) {
  const viewed = jobs
    .filter((j) => j.last_viewed_at && !['applied', 'skipped'].includes(j.status))
    .sort((a, b) => Date.parse(b.last_viewed_at!) - Date.parse(a.last_viewed_at!));
  const last = viewed[0];

  if (!last) return null;
  return (
    <div className="panel mb-4 p-3 flex flex-wrap items-center justify-between gap-2 border-brand-green/30">
      <div className="text-sm text-navy-200 flex items-center gap-2">
        <span className="text-brand-green">▶</span>
        <span>
          Continue where you left off:{' '}
          <span className="text-navy-100 font-medium">
            {last.title || 'Untitled'}{last.company ? ` — ${last.company}` : ''}
          </span>
        </span>
      </div>
      <button
        onClick={() => onJump(last.id)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md bg-brand-green/20 text-brand-green hover:bg-brand-green/30"
      >
        Jump to my spot
      </button>
    </div>
  );
}
