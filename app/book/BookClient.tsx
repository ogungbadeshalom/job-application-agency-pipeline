'use client';

import { useEffect, useMemo, useState } from 'react';

// Public booking page — pitchr.com.ng/book. Slots are generated in the
// operator's window (WAT) but rendered in the VISITOR's local timezone.

type Slot = { start: string; available: boolean };
type Day = { date: string; label: string };

const SERVICES = [
  { id: 'intro', label: '15-min intro call — how Pitchr works' },
  { id: 'consult', label: 'Job-search consultation (30 min)' },
  { id: 'onboarding', label: 'New-client onboarding walkthrough' },
];

const slotLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function BookClient() {
  const [days, setDays] = useState<Day[]>([]);
  const [date, setDate] = useState<string>('');
  const [slots, setSlots] = useState<Slot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);

  const [service, setService] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [slot, setSlot] = useState<string>('');
  const [tz, setTz] = useState('UTC');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    try {
      setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    } catch { /* keep UTC */ }
    // Load the bookable day strip.
    const list: Day[] = [];
    const seen = new Set<string>();
    const fmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    for (let i = 0; i < 28 && list.length < 14; i++) {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + i);
      const key = d.toISOString().slice(0, 10);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ date: key, label: fmt.format(d) });
    }
    setDays(list);
  }, []);

  useEffect(() => {
    if (!date) return;
    setLoadingSlots(true);
    setSlot('');
    fetch(`/api/bookings/availability?date=${date}`)
      .then((r) => r.json())
      .then((j) => setSlots(j.slots ?? []))
      .catch(() => setSlots([]))
      .finally(() => setLoadingSlots(false));
  }, [date]);

  const chosen = useMemo(() => slots.find((s) => s.start === slot), [slots, slot]);
  const chosenLocal = slot
    ? new Date(slot).toLocaleString([], {
        weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
      })
    : '';

  async function submit() {
    setError('');
    if (!service) return setError('Pick a meeting type.');
    if (!name.trim() || !email.trim()) return setError('Your name and email are required.');
    if (!slot) return setError('Pick a time slot.');
    setBusy(true);
    try {
      const r = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, service, start: slot, timezone: tz, notes }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not send your request.');
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send your request.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#0b0f17] text-navy-100">
      <div className="mx-auto max-w-2xl px-4 py-10">
        <a href="/" className="text-sm text-navy-400 hover:text-white">← Pitchr</a>
        <h1 className="mt-4 text-3xl font-bold tracking-tight">Book a call</h1>
        <p className="mt-2 text-navy-400">
          30 minutes, free. Pick a time that suits you — you&apos;ll get a confirmation
          email with a calendar invite once it&apos;s approved.
        </p>
        <p className="mt-1 text-xs text-navy-500">Times shown in <b>{tz}</b></p>

        {done ? (
          <div className="mt-8 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-6">
            <h2 className="text-lg font-semibold text-[var(--accent-strong)]">Request sent ✓</h2>
            <p className="mt-2 text-sm text-navy-300">
              {chosenLocal ? `You asked for ${chosenLocal}.` : ''} You&apos;ll get a confirmation
              email with a calendar invite as soon as it&apos;s approved — usually within a few hours.
            </p>
          </div>
        ) : (
          <div className="mt-8 space-y-6">
            {/* Meeting type */}
            <section>
              <h2 className="text-sm font-mono uppercase tracking-[0.12em] text-navy-500 mb-2">1 · Meeting type</h2>
              <div className="grid gap-2">
                {SERVICES.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setService(s.id)}
                    className={`text-left rounded-lg border px-4 py-3 text-sm transition-colors ${
                      service === s.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-white'
                        : 'border-white/10 bg-white/[0.03] text-navy-300 hover:border-white/25'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </section>

            {/* Date + slots */}
            <section>
              <h2 className="text-sm font-mono uppercase tracking-[0.12em] text-navy-500 mb-2">2 · Pick a time</h2>
              <div className="flex gap-2 overflow-x-auto pb-2" role="tablist" aria-label="Day">
                {days.map((d) => (
                  <button
                    key={d.date}
                    role="tab"
                    aria-selected={date === d.date}
                    onClick={() => setDate(d.date)}
                    className={`shrink-0 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      date === d.date
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-white'
                        : 'border-white/10 bg-white/[0.03] text-navy-300 hover:border-white/25'
                    }`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>

              {date && (
                <div className="mt-3 grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {loadingSlots && <p className="text-sm text-navy-500 col-span-full">Loading slots…</p>}
                  {!loadingSlots && slots.length === 0 && (
                    <p className="text-sm text-navy-500 col-span-full">No bookable slots on this day.</p>
                  )}
                  {slots.map((s) => (
                    <button
                      key={s.start}
                      disabled={!s.available}
                      onClick={() => setSlot(s.start)}
                      title={s.available ? undefined : 'Taken or too soon'}
                      className={`rounded-lg border px-2 py-2 text-sm font-mono transition-colors ${
                        slot === s.start
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-white'
                          : s.available
                            ? 'border-white/10 bg-white/[0.03] text-navy-200 hover:border-white/25'
                            : 'border-white/5 bg-transparent text-navy-600 line-through cursor-not-allowed'
                      }`}
                    >
                      {slotLabel(s.start)}
                    </button>
                  ))}
                </div>
              )}
              {slot && (
                <p className="mt-3 text-sm text-[var(--accent-strong)]">
                  Selected: {chosenLocal} ({tz})
                </p>
              )}
            </section>

            {/* Details */}
            <section>
              <h2 className="text-sm font-mono uppercase tracking-[0.12em] text-navy-500 mb-2">3 · Your details</h2>
              <div className="grid gap-3">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full name"
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[var(--accent)] focus:outline-none"
                  style={{ colorScheme: 'dark', WebkitTextFillColor: '#ffffff' }}
                />
                <input
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  type="email"
                  placeholder="Email address"
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[var(--accent)] focus:outline-none"
                  style={{ colorScheme: 'dark', WebkitTextFillColor: '#ffffff' }}
                />
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="What should we focus on? (optional)"
                  rows={3}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[var(--accent)] focus:outline-none"
                  style={{ colorScheme: 'dark', WebkitTextFillColor: '#ffffff' }}
                />
              </div>
            </section>

            {error && <p className="text-sm text-red-400">{error}</p>}
            <button
              onClick={submit}
              disabled={busy}
              className="w-full rounded-lg bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-[#04140a] hover:bg-[var(--accent-strong)] disabled:opacity-50 transition-colors"
            >
              {busy ? 'Sending…' : 'Request this time'}
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
