'use client';

import { useCallback, useEffect, useState } from 'react';
import { Plus, Spinner } from '@/components/Icon';

// Blocked-company management: companies the client never wants the worker to
// apply to (or even source again). Backed by /api/client/blocklist.
//   GET    /api/client/blocklist              -> list
//   POST   /api/client/blocklist {company}    -> add
//   DELETE /api/client/blocklist?company=...  -> remove

export interface BlockedCompany {
  company: string;
  normalized_company?: string | null;
  blocked_at?: string | null;
}

function normalizeEntry(e: unknown): BlockedCompany | null {
  if (typeof e === 'string') return { company: e };
  if (e && typeof e === 'object') {
    const o = e as Record<string, unknown>;
    const company =
      (typeof o.company === 'string' && o.company) ||
      (typeof o.name === 'string' && o.name) ||
      (typeof o.company_name === 'string' && o.company_name) ||
      null;
    if (!company) return null;
    return {
      company,
      normalized_company:
        typeof o.normalized_company === 'string' ? o.normalized_company : null,
      blocked_at: typeof o.blocked_at === 'string' ? o.blocked_at : null,
    };
  }
  return null;
}

export default function BlocklistPanel({
  refreshKey = 0,
  onChanged,
  onCompanyBlocked,
}: {
  /** Bump to force a refetch (e.g. after a job's "Block co." shortcut). */
  refreshKey?: number;
  /** Called after any successful add/remove so parents can sync. */
  onChanged?: () => void;
  /** Called with a company after a successful block (parent sweeps open rows). */
  onCompanyBlocked?: (company: string) => void;
}) {
  const [companies, setCompanies] = useState<BlockedCompany[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newCompany, setNewCompany] = useState('');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Record<string, boolean>>({});

  const fetchBlocked = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/client/blocklist', { cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (d as { error?: string }).error || `Failed to load (${res.status})`
        );
      }
      // Defensive parse: array, { companies: [...] }, or { data: [...] }.
      const raw = Array.isArray(d)
        ? d
        : Array.isArray((d as { companies?: unknown }).companies)
          ? (d as { companies: unknown[] }).companies
          : Array.isArray((d as { data?: unknown }).data)
            ? (d as { data: unknown[] }).data
            : [];
      setCompanies(
        raw
          .map(normalizeEntry)
          .filter((x): x is BlockedCompany => x !== null)
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load blocked companies');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  useEffect(() => {
    fetchBlocked();
  }, [fetchBlocked]);

  async function addCompany() {
    const company = newCompany.trim();
    if (!company || adding) return;
    setAdding(true);
    setError(null);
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
      setNewCompany('');
      onCompanyBlocked?.(company);
      onChanged?.();
      await fetchBlocked();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Block failed');
    } finally {
      setAdding(false);
    }
  }

  async function removeCompany(c: BlockedCompany) {
    const key = c.company;
    if (removing[key]) return;
    setRemoving((r) => ({ ...r, [key]: true }));
    setError(null);
    try {
      const res = await fetch(
        `/api/client/blocklist?company=${encodeURIComponent(c.company)}`,
        { method: 'DELETE' }
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          (d as { error?: string }).error || `Unblock failed (${res.status})`
        );
      onChanged?.();
      await fetchBlocked();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unblock failed');
    } finally {
      setRemoving((r) => ({ ...r, [key]: false }));
    }
  }

  return (
    <div className="panel p-4" data-onboard="client-blocklist">
      <div className="flex items-center justify-between gap-3 mb-2">
        <div>
          <h2 className="text-sm font-semibold text-navy-100">
            Blocked companies
          </h2>
          <p className="text-xs text-navy-500">
            Companies on this list are never sourced or applied to. Removing a
            company here doesn&apos;t restore jobs you already vetoed.
          </p>
        </div>
        {loading && (
          <span className="inline-flex items-center gap-1.5 text-xs text-navy-400 shrink-0">
            <Spinner size={13} /> Loading…
          </span>
        )}
      </div>

      {error && (
        <p className="text-sm text-brand-red mt-2 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
          {error}
        </p>
      )}

      {/* Add form */}
      <form
        className="flex flex-col sm:flex-row gap-2 mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          addCompany();
        }}
      >
        <input
          value={newCompany}
          onChange={(e) => setNewCompany(e.target.value)}
          placeholder="Company name to block (e.g. Acme Inc.)"
          maxLength={200}
          className="flex-1 bg-navy-950 border border-navy-700 rounded-md px-3 py-2 text-sm text-navy-100 placeholder:text-navy-500 focus:outline-none focus:border-brand-blue"
        />
        <button
          type="submit"
          disabled={!newCompany.trim() || adding}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm rounded-md bg-brand-greenDark text-white hover:bg-brand-green disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {adding ? <Spinner size={14} /> : <Plus size={14} />} Block company
        </button>
      </form>

      {/* List */}
      {!loading && companies.length === 0 ? (
        <p className="text-sm text-navy-500 mt-4 mb-1">
          No blocked companies. Add one above, or use &ldquo;Block co.&rdquo; on any
          queued job.
        </p>
      ) : (
        <ul className="divide-y divide-navy-800 mt-3">
          {companies.map((c) => (
            <li
              key={c.normalized_company ?? c.company}
              className="py-2 flex items-center gap-3"
            >
              <span className="text-sm text-navy-200 flex-1 min-w-0 truncate">
                {c.company}
              </span>
              {c.blocked_at && (
                <span className="text-xs text-navy-500 shrink-0">
                  {new Date(c.blocked_at).toLocaleDateString()}
                </span>
              )}
              <button
                onClick={() => removeCompany(c)}
                disabled={Boolean(removing[c.company])}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-navy-700 text-navy-300 hover:text-navy-100 hover:bg-navy-800 disabled:opacity-50 shrink-0"
              >
                {removing[c.company] ? (
                  <Spinner size={12} />
                ) : (
                  <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M3 6h18" />
                    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  </svg>
                )}
                Unblock
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}