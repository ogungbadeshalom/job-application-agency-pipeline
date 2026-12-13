'use client';

// InterviewsTab — admin tracking of interviews landed.
//  - Pending queue from the IMAP auto-ingest (confirm / dismiss / edit)
//  - Manual add form (phone/offline interviews)
//  - Confirmed list grouped newest-first with company/role/date
//  - "Poll mailbox now" button to trigger IMAP ingestion on demand

import { useEffect, useState, Fragment } from 'react';

type Interview = {
  id: number;
  profile_id: number | null;
  client_name: string | null;
  company: string;
  role: string;
  interview_at: string | null;
  status: 'landed' | 'confirmed' | 'dismissed';
  source: 'imap' | 'manual';
  email_subject: string | null;
  notes: string | null;
  created_at: string;
  confirmed_at: string | null;
  email_from: string | null;
  email_body: string | null;
  email_links: string[] | null;
  location: string | null;
  kind?: 'interview' | 'ai_screen' | 'confirm' | 'junk' | null;
};

export default function InterviewsTab() {
  const [interviews, setInterviews] = useState<Interview[]>([]);
  const [confirmedCount, setConfirmedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(false);
  const [filter, setFilter] = useState<'landed' | 'confirmed' | 'dismissed' | 'all'>('landed');
  const [pollMsg, setPollMsg] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<'all' | 'interview' | 'ai_screen' | 'confirm' | 'junk'>('all');
  const [kindCounts, setKindCounts] = useState<Record<string, number>>({});
  const [monthData, setMonthData] = useState<{ mon: string; human: number; ai: number }[]>([]);
  const [spanText, setSpanText] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [deepScanning, setDeepScanning] = useState(false);

  // manual-add form
  const [showAdd, setShowAdd] = useState(false);
  const [add, setAdd] = useState({ clientName: '', company: '', role: '', interviewAt: '' });

  async function load() {
    setLoading(true);
    try {
      const r = await fetch('/api/interviews', { cache: 'no-store' });
      const d = await r.json();
      setInterviews(d.interviews ?? []);
      setConfirmedCount(d.confirmedCount ?? 0);
      const kc: Record<string, number> = {};
      for (const x of d.interviews ?? []) {
        const k = x.kind || 'interview';
        kc[k] = (kc[k] || 0) + 1;
      }
      setKindCounts(kc);
      // month breakdown for the span brag (independent of the main fetch)
      fetch('/api/stats', { cache: 'no-store' })
        .then((r) => r.json())
        .then((d) => {
          const iv = d.interviews;
          if (!iv) return;
          setMonthData(iv.byMonth ?? []);
          if (iv.firstDate && iv.lastDate && iv.human) {
            const f = new Date(iv.firstDate + 'T00:00:00Z');
            const l = new Date(iv.lastDate + 'T00:00:00Z');
            const months = Math.max(1, Math.round((l.getTime() - f.getTime()) / 2629800000));
            const fStr = f.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
            const lStr = l.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
            setSpanText(`${iv.human} human interviews · ${months === 1 ? '1 month' : months + ' months'} (${fStr} → ${lStr})`);
          }
        })
        .catch(() => {});
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
  }, []);

  async function setStatus(id: number, status: 'confirmed' | 'dismissed') {
    await fetch('/api/interviews', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, status }),
    });
    load();
  }

  async function pollNow() {
    setPolling(true);
    setPollMsg(null);
    try {
      const r = await fetch('/api/interviews', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'poll' }),
      });
      const d = await r.json();
      setPollMsg(
        d.ok
          ? `Polled mailbox: ${d.staged} staged, ${d.scanned} interview-looking, ${d.skipped} scanned`
          : `Poll failed: ${d.error ?? 'unknown'}`
      );
      load();
    } finally {
      setPolling(false);
    }
  }

  async function deepScan() {
    setDeepScanning(true);
    setPollMsg(null);
    try {
      const r = await fetch('/api/interviews', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deepScan' }),
      });
      const d = await r.json();
      setPollMsg(
        d.ok
          ? `Deep scan done: ${d.staged} staged from ${d.hits} mail hits (${d.skipped} skipped)`
          : `Deep scan failed: ${d.error ?? 'unknown'}`
      );
      load();
    } finally {
      setDeepScanning(false);
    }
  }

  async function addManual(e: React.FormEvent) {
    e.preventDefault();
    await fetch('/api/interviews', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(add),
    });
    setAdd({ clientName: '', company: '', role: '', interviewAt: '' });
    setShowAdd(false);
    load();
  }

  const rows = interviews.filter(
    (i) => (filter === 'all' || i.status === filter) && (kindFilter === 'all' || (i.kind ?? 'interview') === kindFilter)
  );

  const fmt = (s: string | null) =>
    s ? new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—';

  return (
    <div className="space-y-6">
      {/* header stats */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-navy-50">Interviews landed</h2>
          <p className="text-sm text-navy-300 mt-1">
            Human interviews, AI screens, and confirmations — auto-sorted from the mailbox
          </p>
        </div>
        <div className="flex items-center gap-5">
          <div className="text-right">
            <div className="text-3xl font-bold text-[var(--accent)] tabular-nums">{kindCounts.interview ?? 0}</div>
            <div className="text-xs text-navy-300">human interviews</div>
          </div>
          <div className="text-right">
            <div className="text-3xl font-bold text-amber-400 tabular-nums">{kindCounts.ai_screen ?? 0}</div>
            <div className="text-xs text-navy-300">AI screens</div>
          </div>
          <div className="text-right">
            <div className="text-3xl font-bold text-navy-100 tabular-nums">{confirmedCount}</div>
            <div className="text-xs text-navy-300">verified</div>
          </div>
        </div>
      </div>

      {/* kind filter chips */}
      <div className="flex flex-wrap gap-1.5 text-sm">
        {([
          ['all', 'All'],
          ['interview', `Human interviews (${kindCounts.interview ?? 0})`],
          ['ai_screen', `AI screens (${kindCounts.ai_screen ?? 0})`],
          ['confirm', `Confirmations (${kindCounts.confirm ?? 0})`],
          ['junk', `Junk (${kindCounts.junk ?? 0})`],
        ] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setKindFilter(k)}
            className={`px-3 py-1.5 rounded-lg ${
              kindFilter === k ? 'bg-white/10 text-white' : 'text-navy-300 hover:text-navy-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 6-month span brag + month strip */}
      {spanText ? (
        <div className="rounded-xl border border-white/10 p-4">
          <div className="text-sm font-medium text-navy-50">{spanText}</div>
          <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-3">
            {monthData.map((m) => {
              const max = Math.max(1, ...monthData.map((x) => x.human));
              const label = new Date(m.mon + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'short' });
              return (
                <div key={m.mon} className="flex flex-col items-center gap-1.5">
                  <div className="text-[11px] text-navy-300 tabular-nums">{m.human}</div>
                  <div
                    className="w-7 rounded-t bg-[var(--accent)]/80"
                    style={{ height: `${Math.max(4, Math.round((m.human / max) * 56))}px` }}
                    title={`${m.mon}: ${m.human} human`}
                  />
                  <div className="text-[11px] text-navy-400">{label}</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* actions */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => setShowAdd((v) => !v)}
          className="px-4 py-2 text-sm rounded-lg bg-[var(--accent)] text-white font-medium hover:opacity-90"
        >
          + Add manual interview
        </button>
        <button
          onClick={pollNow}
          disabled={polling}
          className="px-4 py-2 text-sm rounded-lg border border-white/10 text-navy-50 hover:bg-white/5 disabled:opacity-50"
        >
          {polling ? 'Polling mailbox…' : 'Poll mailbox now'}
        </button>
        <button
          onClick={deepScan}
          disabled={deepScanning}
          className="px-4 py-2 text-sm rounded-lg border border-white/10 text-navy-50 hover:bg-white/5 disabled:opacity-50"
        >
          {deepScanning ? 'Scanning whole mailbox…' : 'Deep scan (full history)'}
        </button>
        {pollMsg ? <span className="text-xs text-navy-300">{pollMsg}</span> : null}
        <div className="ml-auto flex gap-1 text-sm">
          {(['landed', 'confirmed', 'dismissed', 'all'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-lg capitalize ${
                filter === f ? 'bg-white/10 text-white' : 'text-navy-300 hover:text-navy-100'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {showAdd ? (
        <form onSubmit={addManual} className="rounded-xl border border-white/10 p-4 space-y-3 max-w-xl">
          <div className="grid grid-cols-2 gap-3">
            <input
              placeholder="Client name"
              value={add.clientName}
              onChange={(e) => setAdd({ ...add, clientName: e.target.value })}
              className="px-3 py-2 text-sm rounded-lg bg-white/5 border border-white/10 text-white placeholder:text-navy-400"
            />
            <input
              placeholder="Company"
              required
              value={add.company}
              onChange={(e) => setAdd({ ...add, company: e.target.value })}
              className="px-3 py-2 text-sm rounded-lg bg-white/5 border border-white/10 text-white placeholder:text-navy-400"
            />
            <input
              placeholder="Role"
              value={add.role}
              onChange={(e) => setAdd({ ...add, role: e.target.value })}
              className="px-3 py-2 text-sm rounded-lg bg-white/5 border border-white/10 text-white placeholder:text-navy-400"
            />
            <input
              type="date"
              value={add.interviewAt}
              onChange={(e) => setAdd({ ...add, interviewAt: e.target.value })}
              className="px-3 py-2 text-sm rounded-lg bg-white/5 border border-white/10 text-white"
            />
          </div>
          <button type="submit" className="px-4 py-2 text-sm rounded-lg bg-[var(--accent)] text-white font-medium">
            Save interview
          </button>
        </form>
      ) : null}

      {/* list */}
      <div className="rounded-xl border border-white/10 overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-white/[0.03] text-navy-300">
            <tr className="text-left">
              <th className="px-4 py-3 font-medium">Company</th>
              <th className="px-4 py-3 font-medium">Role</th>
              <th className="px-4 py-3 font-medium">Client</th>
              <th className="px-4 py-3 font-medium">Date</th>
              <th className="px-4 py-3 font-medium">Source</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-navy-400">
                  {loading ? 'Loading…' : 'No interviews yet — poll the mailbox or add one manually.'}
                </td>
              </tr>
            ) : (
              rows.map((i) => (
                <Fragment key={i.id}>
                  <tr
                    className="border-t border-white/[0.06] hover:bg-white/[0.02] cursor-pointer"
                    onClick={() => setOpenId(openId === i.id ? null : i.id)}
                  >
                    <td className="px-4 py-3 text-white font-medium">{i.company || '—'}</td>
                    <td className="px-4 py-3 text-navy-200">{i.role || '—'}</td>
                    <td className="px-4 py-3 text-navy-200">{i.client_name || i.profile_id ? `#${i.profile_id}` : '—'}</td>
                    <td className="px-4 py-3 text-navy-300 tabular-nums">{fmt(i.interview_at || i.created_at)}</td>
                    <td className="px-4 py-3 text-navy-300">{i.source === 'imap' ? 'email' : 'manual'}</td>
                    <td className="px-4 py-3">
                      {i.status === 'confirmed' ? (
                        <span className="text-xs px-2 py-1 rounded-md bg-emerald-500/15 text-emerald-300">confirmed</span>
                      ) : i.status === 'dismissed' ? (
                        <span className="text-xs px-2 py-1 rounded-md bg-white/5 text-navy-400">dismissed</span>
                      ) : (
                        <span className="text-xs px-2 py-1 rounded-md bg-amber-500/15 text-amber-300">landed</span>
                      )}
                      {i.kind === 'interview' ? (
                        <span className="text-xs px-2 py-1 rounded-md bg-emerald-500/10 text-emerald-200 ml-1">human</span>
                      ) : i.kind === 'ai_screen' ? (
                        <span className="text-xs px-2 py-1 rounded-md bg-sky-500/10 text-sky-300 ml-1">AI screen</span>
                      ) : i.kind === 'confirm' ? (
                        <span className="text-xs px-2 py-1 rounded-md bg-white/5 text-navy-400 ml-1">confirmation</span>
                      ) : i.kind === 'junk' ? (
                        <span className="text-xs px-2 py-1 rounded-md bg-white/5 text-navy-500 ml-1">junk</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {i.status === 'landed' ? (
                        <div className="flex gap-2 justify-end">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setStatus(i.id, 'confirmed');
                            }}
                            className="text-xs px-2.5 py-1 rounded-md bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                          >
                            Confirm
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setStatus(i.id, 'dismissed');
                            }}
                            className="text-xs px-2.5 py-1 rounded-md bg-white/5 text-navy-300 hover:bg-white/10"
                          >
                            Dismiss
                          </button>
                        </div>
                      ) : null}
                      {i.email_subject ? (
                        <div className="text-[11px] text-navy-500 mt-1 max-w-[260px] truncate ml-auto" title={i.email_subject}>
                          {i.email_subject}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                  {openId === i.id ? (
                    <tr className="border-t border-white/[0.06] bg-[var(--accent)]/[0.06]">
                      <td colSpan={7} className="px-4 py-4">
                        <div className="grid md:grid-cols-2 gap-4 text-sm">
                          <div className="space-y-2">
                            {i.email_subject ? (
                              <div>
                                <div className="text-[11px] uppercase tracking-wide text-navy-400">Subject</div>
                                <div className="text-navy-100">{i.email_subject}</div>
                              </div>
                            ) : null}
                            {i.email_from ? (
                              <div>
                                <div className="text-[11px] uppercase tracking-wide text-navy-400">From</div>
                                <div className="text-navy-100">{i.email_from}</div>
                              </div>
                            ) : null}
                            {i.location ? (
                              <div>
                                <div className="text-[11px] uppercase tracking-wide text-navy-400">Location</div>
                                <div className="text-navy-100">{i.location}</div>
                              </div>
                            ) : null}
                            {i.interview_at ? (
                              <div>
                                <div className="text-[11px] uppercase tracking-wide text-navy-400">Interview date</div>
                                <div className="text-navy-100">{fmt(i.interview_at)}</div>
                              </div>
                            ) : null}
                            {i.email_links && i.email_links.length > 0 ? (
                              <div>
                                <div className="text-[11px] uppercase tracking-wide text-navy-400">Links ({i.email_links.length})</div>
                                <div className="flex flex-wrap gap-2">
                                  {i.email_links.map((l, li) => (
                                    <a
                                      key={li}
                                      href={l}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-[12px] px-2 py-1 rounded bg-white/5 text-sky-300 hover:bg-white/10 break-all"
                                    >
                                      {l.replace(/^https?:\/\//, '').slice(0, 60)}
                                    </a>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                          </div>
                          <div>
                            {i.email_body ? (
                              <>
                                <div className="text-[11px] uppercase tracking-wide text-navy-400">Email body</div>
                                <pre className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-navy-200 max-h-64 overflow-y-auto font-sans">
                                  {i.email_body}
                                </pre>
                              </>
                            ) : (
                              <div className="text-navy-400 text-xs">
                                No body captured (HTML-only email). Subject + metadata shown.
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}