'use client';

import { useCallback, useEffect, useState } from 'react';

// Admin Bookings — public /book requests. Confirm sends the client a calendar
// invite (.ics) automatically; decline sends a polite rebook email.
type Booking = {
  id: string;
  name: string;
  email: string;
  service: string;
  slot_start: string;
  slot_end: string;
  timezone: string;
  notes: string | null;
  status: string;
  created_at: string;
};

const fmtWAT = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }) + ' WAT';

const fmtLocal = (iso: string, tz: string) => {
  try {
    return new Date(iso).toLocaleString('en-GB', {
      timeZone: tz || 'UTC', weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
  } catch {
    return fmtWAT(iso);
  }
};

const statusPill: Record<string, string> = {
  pending: 'bg-amber-400/10 text-amber-300 border-amber-400/30',
  confirmed: 'bg-emerald-400/10 text-emerald-300 border-emerald-400/30',
  declined: 'bg-red-400/10 text-red-300 border-red-400/30',
  cancelled: 'bg-white/5 text-navy-400 border-white/10',
};

export default function BookingsTab() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [pending, setPending] = useState(0);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ id: string; text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/bookings');
      const j = await r.json();
      setBookings(j.bookings ?? []);
      setPending(j.pending ?? 0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function decide(id: string, action: 'confirm' | 'decline' | 'cancel') {
    setMsg(null);
    const r = await fetch(`/api/bookings/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg({ id, text: j.error || 'Failed', ok: false });
    } else {
      const mailed = j.mailed === true;
      setMsg({
        id,
        text: action === 'confirm'
          ? (mailed ? 'Confirmed — invite emailed to the client.' : 'Confirmed — but the invite email FAILED to send (check SMTP).')
          : 'Declined — rebook email sent.',
        ok: action !== 'confirm' || mailed,
      });
    }
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-white/[0.07] bg-[linear-gradient(180deg,rgba(17,24,38,0.9),rgba(11,15,23,0.6))] p-4">
        <h2 className="text-sm font-semibold text-navy-100">Booking requests</h2>
        <p className="text-sm text-navy-400 mt-1">
          Requests from <a href="/book" className="text-[var(--accent-strong)] hover:underline">pitchr.com.ng/book</a>.
          {pending > 0 && <b className="text-amber-300"> {pending} pending.</b>} Confirm = client gets a calendar invite automatically.
        </p>
      </div>

      {loading && <p className="text-sm text-navy-500">Loading…</p>}
      {!loading && bookings.length === 0 && (
        <div className="rounded-xl border border-white/[0.07] p-4"><p className="text-sm text-navy-500">No booking requests yet.</p></div>
      )}

      {msg && (
        <p className={`text-sm ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{msg.text}</p>
      )}

      <div className="space-y-3">
        {bookings.map((b) => (
          <div key={b.id} className="rounded-xl border border-white/[0.07] bg-[linear-gradient(180deg,rgba(17,24,38,0.9),rgba(11,15,23,0.6))] p-4">
            <div className="flex flex-wrap items-center gap-2 justify-between">
              <div>
                <p className="text-sm font-semibold text-navy-50">
                  {b.name} <span className="text-navy-500 font-normal">· {b.email}</span>
                </p>
                <p className="text-sm text-navy-300 mt-0.5">
                  {b.service} — <b>{fmtWAT(b.slot_start)}</b>
                  <span className="text-navy-500"> ({fmtLocal(b.slot_start, b.timezone)} their time)</span>
                </p>
                {b.notes && <p className="text-xs text-navy-400 mt-1">“{b.notes}”</p>}
              </div>
              <div className="flex items-center gap-2">
                <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusPill[b.status] ?? statusPill.cancelled}`}>
                  {b.status}
                </span>
                {b.status === 'pending' && (
                  <>
                    <button
                      onClick={() => decide(b.id, 'confirm')}
                      className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[#04140a] hover:bg-[var(--accent-strong)]"
                    >
                      Confirm
                    </button>
                    <button
                      onClick={() => decide(b.id, 'decline')}
                      className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-navy-300 hover:border-white/25"
                    >
                      Decline
                    </button>
                  </>
                )}
                {b.status === 'confirmed' && (
                  <button
                    onClick={() => decide(b.id, 'cancel')}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-navy-400 hover:border-white/25"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
