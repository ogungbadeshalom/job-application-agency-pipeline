'use client';

import { useState, useEffect } from 'react';
import DashboardLayout from '@/components/DashboardLayout';
import JobTable from '@/components/JobTable';
import Modal from '@/components/Modal';
import ZoomableImage from '@/components/ZoomableImage';
import StatusBadge from '@/components/StatusBadge';
import RedoRequestPanel from '@/components/RedoRequestPanel';
import PipelineQueue from './PipelineQueue';
import { Download, External } from '@/components/Icon';
import type { Job, Profile, User } from '@/lib/types';

export default function ClientJobsClient({
  user,
  jobs,
  profiles,
  resumeWeeks = [],
  queuedJobs = [],
}: {
  user: User;
  jobs: Job[];
  profiles: Profile[];
  resumeWeeks: { week: string; count: number }[];
  queuedJobs?: Job[];
}) {
  // Two views: Applications (outcomes + WIP, read-only) and Worker Pipeline
  // (saved + tailored queue the worker will apply to next — with controls).
  const [tab, setTab] = useState<'applications' | 'pipeline'>('applications');
  const [selected, setSelected] = useState<Job | null>(null);
  const [week, setWeek] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [dlError, setDlError] = useState<string | null>(null);

  // If the client's profile has allow_resume_download = false, hide the PDF
  // download button (the /api/pdf endpoint is also gated server-side).
  const canDownload = (profiles[0]?.allow_resume_download ?? true) !== false;

  // The headline number is what this client will actually care about: roles we
  // SUBMITTED. A job is only counted once it has a submission timestamp (or a
  // status that implies one), so 'tailored' work-in-progress no longer inflates
  // the total — that made 50 real applications read as "63 jobs landed".
  const SUBMITTED_STATUSES = new Set(['applied', 'confirmed', 'interview']);
  const appliedCount = jobs.filter(
    (j) => Boolean(j.submitted_at) || SUBMITTED_STATUSES.has(j.status)
  ).length;
  const inProgressCount = jobs.filter(
    (j) => j.status === 'tailored' && !j.submitted_at
  ).length;

  // Human-readable week label, e.g. "Sep 21 – Sep 27"
  function weekLabel(iso: string): string {
    try {
      const monday = new Date(iso + 'T00:00:00Z');
      const sunday = new Date(monday);
      sunday.setUTCDate(sunday.getUTCDate() + 6);
      const f = (dt: Date) => dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      return `${f(monday)} – ${f(sunday)}`;
    } catch {
      return iso;
    }
  }

  async function downloadWeek() {
    if (!week || downloading) return;
    setDownloading(true);
    setDlError(null);
    try {
      const res = await fetch(`/api/client/resumes/weekly?week=${week}`, { cache: 'no-store' });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Tailored-Resumes-${week}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setDlError(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  }

  const nav = [
    { href: '/client/jobs', label: 'My Applications', badge: jobs.length },
    { href: '/client/resume-lab', label: 'Resume Lab' },
    { href: '/client/rules', label: 'Sourcing Rules' },
    { href: '/client/history', label: 'History' },
  ];

  // Proof of submission can be a stored image path (proof/<profileId>/x.png) —
  // render that as an image served via /api/files. Fall back to plain text for
  // any legacy text-only values.
  function isImagePath(v: string): boolean {
    return /^proof\//.test(v);
  }

  // Guard against a malformed submitted_at: a throw from toLocaleDateString on
  // an Invalid Date would crash the whole read-only modal.
  function fmtApplied(iso: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
  }

  async function downloadPdf(job: Job) {
    if (!job.tailored_resume) return;
    const res = await fetch('/api/pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: job.tailored_resume }),
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    // Name the file "Company - Role.pdf" so it's instantly identifiable instead
    // of a generic name. Strip characters illegal in Windows/macOS filenames.
    const safe = (s: string) => (s || '').replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').trim();
    const company = safe(job.company) || 'resume';
    const role = safe(job.title) || '';
    a.href = url;
    a.download = role ? `${company} - ${role}.pdf` : `${company}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- Live tailor: stages + order (mirrors the server-side stages) ---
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

  // While the worker is tailoring the selected job, poll its live stage (ATS
  // score + tailored resume included) so the client watches it happen.
  useEffect(() => {
    const job = selected;
    if (!job || !job.tailor_status) return;
    let stopped = false;
    const tick = async () => {
      if (stopped) return true;
      const res = await fetch(`/api/client/jobs/${job.id}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (stopped || !res) return true;
      setSelected((prev) => (prev && prev.id === res.id ? { ...prev, ...res } : prev));
      // Stop once tailoring finished (server clears tailor_status to null).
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
  }, [selected?.id]);

  return (
    <DashboardLayout user={user} nav={nav} active="/client/jobs">
      <div data-onboard="client-header" className="mb-4">
        <h1 className="text-xl font-semibold text-navy-100">My Jobs</h1>
        <p className="text-sm text-navy-400">
          Applications submitted on your behalf, and the pipeline of jobs we&apos;re
          preparing to apply to next.
        </p>
      </div>

      {/* Tab switcher: outcomes vs the pre-application queue */}
      <div className="flex items-center gap-1 mb-4 border-b border-navy-800">
        <button
          onClick={() => setTab('applications')}
          className={`px-3 py-2 text-sm font-medium -mb-px border-b-2 transition-colors ${
            tab === 'applications'
              ? 'border-brand-blue text-navy-100'
              : 'border-transparent text-navy-500 hover:text-navy-300'
          }`}
        >
          Applications
          <span className="ml-1.5 text-xs text-navy-500">{jobs.length}</span>
        </button>
        <button
          onClick={() => setTab('pipeline')}
          className={`px-3 py-2 text-sm font-medium -mb-px border-b-2 transition-colors ${
            tab === 'pipeline'
              ? 'border-brand-blue text-navy-100'
              : 'border-transparent text-navy-500 hover:text-navy-300'
          }`}
        >
          Worker Pipeline
          {queuedJobs.length > 0 && (
            <span className="ml-1.5 text-xs px-1.5 py-0.5 rounded-md bg-brand-blue/15 text-brand-blue">
              {queuedJobs.length}
            </span>
          )}
        </button>
      </div>

      {tab === 'applications' ? (
        <>

      <div data-onboard="client-count" className="panel p-4 mb-4 flex items-center gap-4">
        <div className="text-4xl font-bold text-brand-green">{appliedCount}</div>
        <div>
          <div className="font-semibold text-navy-100">jobs applied to</div>
          <div className="text-sm text-navy-400">
            {appliedCount > 0 ? 'Submitted on your behalf.' : 'Nothing submitted yet — we are working on it.'}
            {inProgressCount > 0 && (
              <span className="text-navy-500"> {inProgressCount} more tailored, awaiting submission.</span>
            )}
          </div>
        </div>
      </div>

      {/* Weekly tailored-resume download (past weeks only) */}
      {canDownload && resumeWeeks.length > 0 && (
        <div className="panel p-4 mb-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-navy-100">Download resumes by week</h2>
              <p className="text-sm text-navy-400">
                Grab a ZIP of all tailored resumes submitted in a past week.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
              <select
                value={week}
                onChange={(e) => setWeek(e.target.value)}
                className="w-full sm:w-auto bg-navy-950 border border-navy-700 rounded-md px-3 py-2 text-sm text-navy-100 focus:outline-none focus:border-brand-blue"
              >
                <option value="">Select a past week…</option>
                {resumeWeeks.map((w) => (
                  <option key={w.week} value={w.week}>
                    {weekLabel(w.week)}
                  </option>
                ))}
              </select>
              <button
                onClick={downloadWeek}
                disabled={!week || downloading}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm rounded-md bg-brand-greenDark text-white hover:bg-brand-green disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Download size={14} /> {downloading ? 'Preparing…' : 'Download ZIP'}
              </button>
            </div>
          </div>
          {dlError && (
            <p className="text-sm text-brand-red mt-2 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
              {dlError}
            </p>
          )}
        </div>
      )}

      <div data-onboard="client-table">
      <JobTable
        jobs={jobs}
        profiles={profiles}
        mode="client"
        onQuickAction={() => {}}
        onRowClick={setSelected}
      />
      </div>

      <Modal
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.title ?? ''}
        subtitle={selected ? `${selected.company} · ${selected.location ?? ''}` : ''}
        wide
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 flex-wrap">
              <StatusBadge status={selected.status} />
              <span className="text-xs text-navy-500 capitalize">{selected.board}</span>
              <span className="text-xs text-navy-500">Applied {fmtApplied(selected.submitted_at)}</span>
              {selected.ats_score != null && (
                <span
                  className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md border ${
                    selected.ats_score >= 70
                      ? 'text-brand-green border-brand-green/40 bg-brand-green/10'
                      : selected.ats_score >= 45
                        ? 'text-amber-400 border-amber-400/40 bg-amber-400/10'
                        : 'text-brand-red border-red-400/40 bg-red-400/10'
                  }`}
                  title={selected.ats_feedback?.overallScore != null ? 'ATS fit score' : undefined}
                >
                  ATS {selected.ats_score}/100
                </span>
              )}
              <a
                href={selected.url}
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-sm text-brand-blue hover:underline"
              >
                View posting <External size={13} />
              </a>
            </div>

            <RedoRequestPanel
              job={selected}
              onFlagged={(updated) =>
                setSelected((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev))
              }
            />

            {selected.tailor_status && (
              <div className="rounded-md border border-brand-blue/40 bg-brand-blue/10 px-4 py-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-brand-blue">
                  <span className="inline-block h-2 w-2 rounded-full bg-brand-blue"></span>
                  Tailoring your resume in real time
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                  {TAILOR_STAGES.map((s) => {
                    const ts = selected.tailor_status as string;
                    const active = s.id === ts;
                    const passed = STAGE_ORDER[ts] > STAGE_ORDER[s.id];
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
                  The tailored resume, ATS score and outcome appear here the moment they&apos;re ready.
                </p>
              </div>
            )}

            {selected.tailored_resume && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-navy-200">Tailored Resume</h3>
                  {canDownload && (
                    <button
                      onClick={() => downloadPdf(selected)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md bg-navy-800 text-navy-200 hover:bg-navy-750"
                    >
                      <Download size={13} /> PDF
                    </button>
                  )}
                </div>
                <pre className="text-xs text-navy-300 whitespace-pre-wrap font-mono bg-navy-950 border border-navy-800 rounded-md p-3 max-h-72 overflow-y-auto">
                  {selected.tailored_resume}
                </pre>
              </div>
            )}

            <div>
              <h3 className="th-uppercase mb-1">Job Description</h3>
              <div className="text-sm text-navy-400 whitespace-pre-wrap max-h-60 overflow-y-auto">
                {selected.description || '—'}
              </div>
            </div>

            {selected.proof_of_submission && (
              <div>
                <h3 className="th-uppercase mb-1">Proof of Submission</h3>
                {isImagePath(selected.proof_of_submission) ? (
                  <ZoomableImage
                    src={`/api/files/${selected.proof_of_submission.split('/').filter(Boolean).join('/')}`}
                    alt="Proof of submission"
                    maxBox="max-w-md"
                  />
                ) : (
                  <p className="text-sm text-navy-400 whitespace-pre-wrap">{selected.proof_of_submission}</p>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>
        </>
      ) : (
        <PipelineQueue
          queuedJobs={queuedJobs}
          onOpenApplications={() => setTab('applications')}
        />
      )}
    </DashboardLayout>
  );
}

/* Inline status glyphs for the tailoring stage list (10px, stroke 1.5). */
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
