'use client';

// RemoveTab — admin removal of clients and workers.
//  - Clients come from /api/profiles (soft-delete via DELETE /api/profiles/[id]:
//    hidden everywhere, but their jobs/history stay intact, worker unassigned)
//  - Workers come from /api/users (hard-delete via DELETE /api/users/[id],
//    cascades their assignments; client account also soft-deletes if linked)
//  - Two-step confirm: type nothing, just a real confirm dialog + button state.

import { useEffect, useState, Fragment } from 'react';

type Profile = { id: string; name: string | null; email: string | null; jobCount?: number };
type User = { id: string; email: string; full_name: string | null; role: string; profile_id: string | null; disabled_at: string | null };

type ConfirmTarget = { kind: 'client' | 'worker'; id: string; label: string } | null;

export default function RemoveTab() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmTarget>(null);

  async function load() {
    setLoading(true);
    setMsg(null);
    try {
      const [pr, ur] = await Promise.all([
        fetch('/api/profiles', { cache: 'no-store' }),
        fetch('/api/users', { cache: 'no-store' }),
      ]);
      const pd = await pr.json();
      const ud = await ur.json();
      setProfiles(pd.profiles ?? []);
      setUsers(ud.users ?? []);
    } catch {
      setMsg('Failed to load accounts.');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
  }, []);

  const workers = users.filter((u) => u.role === 'worker');
  const clientUsers = users.filter((u) => u.role === 'client');
  const clientProfiles = profiles.filter((p) => !p.name?.includes('(deleted)'));

  async function doDelete() {
    if (!confirm) return;
    setBusy(true);
    try {
      const url =
        confirm.kind === 'client'
          ? `/api/profiles/${confirm.id}`
          : `/api/users/${confirm.id}`;
      const r = await fetch(url, { method: 'DELETE' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMsg(`Delete failed: ${d.error ?? r.status}`);
      } else {
        setMsg(`${confirm.kind === 'client' ? 'Client' : 'Worker'} removed: ${confirm.label}`);
      }
      setConfirm(null);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const rowCls = 'border-t border-white/[0.06] hover:bg-white/[0.02]';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-navy-50">Remove accounts</h2>
          <p className="text-sm text-navy-300 mt-1">
            Clients are soft-deleted (history kept, hidden everywhere). Workers are hard-deleted with
            their assignments. Both need a confirmation step — no undo.
          </p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <div className="text-right">
            <div className="text-2xl font-bold text-navy-50 tabular-nums">{clientProfiles.length}</div>
            <div className="text-xs text-navy-300">clients</div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-bold text-navy-50 tabular-nums">{workers.length}</div>
            <div className="text-xs text-navy-300">workers</div>
          </div>
        </div>
      </div>

      {msg ? (
        <div className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2.5 text-sm text-navy-100">
          {msg}
        </div>
      ) : null}

      {/* confirm dialog */}
      {confirm ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/[0.06] p-4">
          <div className="text-sm font-medium text-red-200">
            Remove {confirm.kind === 'client' ? 'client' : 'worker'}“{confirm.label}”?
          </div>
          <p className="text-xs text-navy-300 mt-1">
            {confirm.kind === 'client'
              ? 'Soft-delete: the client disappears everywhere, but their application history is preserved. Applications can be recovered only by restoring the DB.'
              : 'Hard-delete: the account and its worker assignments are permanently removed from the database.'}
          </p>
          <div className="flex gap-2 mt-3">
            <button
              onClick={doDelete}
              disabled={busy}
              className="px-4 py-2 text-sm rounded-lg bg-red-500 text-white font-medium hover:bg-red-600 disabled:opacity-50"
            >
              {busy ? 'Removing…' : 'Yes, remove'}
            </button>
            <button
              onClick={() => setConfirm(null)}
              disabled={busy}
              className="px-4 py-2 text-sm rounded-lg border border-white/10 text-navy-200 hover:bg-white/5"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {/* clients */}
      <div>
        <h3 className="text-sm font-semibold text-navy-100 mb-2">Clients ({clientProfiles.length})</h3>
        <div className="rounded-xl border border-white/10 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-white/[0.03] text-navy-300 text-left">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Email</th>
                <th className="px-4 py-2.5 font-medium">Account login</th>
                <th className="px-4 py-2.5 text-right font-medium">Remove</th>
              </tr>
            </thead>
            <tbody>
              {clientProfiles.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-navy-400">No clients.</td></tr>
              ) : (
                clientProfiles.map((p) => {
                  const owner = clientUsers.find((u) => u.profile_id === p.id);
                  return (
                    <tr key={p.id} className={rowCls}>
                      <td className="px-4 py-2.5 text-navy-50">{p.name || '—'}</td>
                      <td className="px-4 py-2.5 text-navy-300">{p.email || '—'}</td>
                      <td className="px-4 py-2.5 text-navy-300 text-xs">
                        {owner ? owner.email : <span className="text-navy-500">no login</span>}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          onClick={() => setConfirm({ kind: 'client', id: p.id, label: p.name || p.email || p.id.slice(0, 8) })}
                          className="text-xs px-3 py-1.5 rounded-md bg-red-500/15 text-red-300 hover:bg-red-500/25"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* workers */}
      <div>
        <h3 className="text-sm font-semibold text-navy-100 mb-2">Workers ({workers.length})</h3>
        <div className="rounded-xl border border-white/10 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-white/[0.03] text-navy-300 text-left">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Email</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Remove</th>
              </tr>
            </thead>
            <tbody>
              {workers.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-navy-400">No workers.</td></tr>
              ) : (
                workers.map((u) => (
                  <tr key={u.id} className={rowCls}>
                    <td className="px-4 py-2.5 text-navy-50">{u.full_name || '—'}</td>
                    <td className="px-4 py-2.5 text-navy-300">{u.email}</td>
                    <td className="px-4 py-2.5">
                      {u.disabled_at ? (
                        <span className="text-xs px-2 py-1 rounded-md bg-white/5 text-navy-400">disabled</span>
                      ) : (
                        <span className="text-xs px-2 py-1 rounded-md bg-emerald-500/15 text-emerald-300">active</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        onClick={() => setConfirm({ kind: 'worker', id: u.id, label: u.full_name || u.email })}
                        className="text-xs px-3 py-1.5 rounded-md bg-red-500/15 text-red-300 hover:bg-red-500/25"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}