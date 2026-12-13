'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Complaint } from '@/lib/types';

const STATUS_STYLE: Record<string, string> = {
  open: 'bg-yellow-500/15 text-yellow-300 border-yellow-500/40',
  in_progress: 'bg-blue-500/15 text-blue-300 border-blue-500/40',
  resolved: 'bg-green-500/15 text-green-300 border-green-500/40',
  wontfix: 'bg-navy-800 text-navy-400 border-navy-700',
};
const CATEGORY_LABELS: Record<string, string> = {
  bug: 'Bug', slow: 'Slow', login: 'Login', resume: 'Resume',
  proof: 'Proof', 'job-quality': 'Job quality', other: '… Other',
};

const CATEGORY_ICONS: Record<string, ReactNode> = {
  bug: <BugIcon />,
  slow: <ClockIcon />,
  login: <KeyIcon />,
  resume: <FileIcon />,
  proof: <CameraIcon />,
  'job-quality': <TargetIcon />,
};

export default function ComplaintsTab() {
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');

  const load = useCallback(async () => {
    const res = await fetch(`/api/complaints${statusFilter ? `?status=${statusFilter}` : ''}`, { cache: 'no-store' });
    if (res.ok) setComplaints((await res.json()).complaints ?? []);
    setLoading(false);
  }, [statusFilter]);

  useEffect(() => { load(); }, [load]);

  const update = async (id: string, patch: { status?: string; admin_note?: string }) => {
    await fetch(`/api/complaints/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    load();
  };

  return (
    <section className="panel overflow-hidden">
      <div className="p-3 border-b border-navy-700 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-navy-200">Worker Issues</h3>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="bg-navy-950 border border-navy-700 rounded-md px-2 py-1 text-xs text-navy-100"
        >
          <option value="">All statuses</option>
          <option value="open">Open</option>
          <option value="in_progress">In progress</option>
          <option value="resolved">Resolved</option>
          <option value="wontfix">Won&apos;t fix</option>
        </select>
      </div>

      {loading ? (
        <p className="p-4 text-sm text-navy-500">Loading…</p>
      ) : complaints.length === 0 ? (
        <p className="p-4 text-sm text-navy-500">No {statusFilter || ''} issues. When a worker reports a problem it shows up here.</p>
      ) : (
        <div className="divide-y divide-navy-800">
          {complaints.map((c) => (
            <div key={c.id} className="p-3 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-xs px-2 py-0.5 rounded-md border ${STATUS_STYLE[c.status] ?? STATUS_STYLE.open}`}>
                      {c.status}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-xs text-navy-400">
                      {CATEGORY_ICONS[c.category]}
                      {CATEGORY_LABELS[c.category] ?? c.category}
                    </span>
                    {c.client_name && <span className="text-xs text-navy-500">· {c.client_name}</span>}
                  </div>
                  <div className="text-sm font-semibold text-navy-100 mt-1">{c.subject}</div>
                  {c.detail && <div className="text-sm text-navy-400 mt-0.5 whitespace-pre-wrap">{c.detail}</div>}
                  {c.url && (
                    <a href={c.url} target="_blank" rel="noreferrer" className="text-xs text-brand-blue hover:underline break-all">
                      {c.url}
                    </a>
                  )}
                </div>
                <div className="shrink-0 text-right text-xs text-navy-500">{c.worker_name ?? '—'}<br />{new Date(c.created_at).toLocaleString()}</div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={c.status}
                  onChange={(e) => update(c.id, { status: e.target.value })}
                  className="bg-navy-950 border border-navy-700 rounded-md px-2 py-1 text-xs text-navy-100"
                >
                  <option value="open">Open</option>
                  <option value="in_progress">In progress</option>
                  <option value="resolved">Resolved</option>
                  <option value="wontfix">Won&apos;t fix</option>
                </select>
                <button
                  onClick={() => {
                    const note = prompt('Note for the worker / history:', c.admin_note ?? '');
                    if (note !== null) update(c.id, { admin_note: note });
                  }}
                  className="text-xs text-navy-400 hover:text-navy-200"
                >
                  {c.admin_note ? 'Edit note' : '+ Add note'}
                </button>
                {c.admin_note && <span className="text-xs text-navy-500 italic">“{c.admin_note}”</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* Inline line icons (16px, stroke 1.5) — same style as the landing pages. */
function LineIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function BugIcon() {
  return (
    <LineIcon>
      <path d="M8 2v4" /><path d="M16 2v4" /><path d="M12 2v4" />
      <path d="M8 8a4 4 0 0 0 8 0" /><path d="M4 8h16" />
      <path d="M20 12v2a8 8 0 0 1-16 0v-2" /><path d="M4 12H2" /><path d="M20 12h2" />
      <path d="m12 10 4 4" /><path d="m12 14 4-4" />
    </LineIcon>
  );
}

function ClockIcon() {
  return (
    <LineIcon>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </LineIcon>
  );
}

function KeyIcon() {
  return (
    <LineIcon>
      <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
    </LineIcon>
  );
}

function FileIcon() {
  return (
    <LineIcon>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </LineIcon>
  );
}

function CameraIcon() {
  return (
    <LineIcon>
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </LineIcon>
  );
}

function TargetIcon() {
  return (
    <LineIcon>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="2" />
    </LineIcon>
  );
}