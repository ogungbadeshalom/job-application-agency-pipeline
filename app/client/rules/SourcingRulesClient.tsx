'use client';

import { useCallback, useEffect, useState } from 'react';
import DashboardLayout from '@/components/DashboardLayout';

interface SourcingRules {
  roles: string[];
  exclude_roles: string[];
  locations: string[];
  remote_only: boolean;
  exclude_companies: string[];
  gov_jobs: boolean;
  max_age_days: number;
  max_companies_per_run: number;
}

const EMPTY: SourcingRules = {
  roles: [],
  exclude_roles: [],
  locations: [],
  remote_only: true,
  exclude_companies: [],
  gov_jobs: false,
  max_age_days: 10,
  max_companies_per_run: 30,
};

type Status = 'idle' | 'saving' | 'saved' | 'error';

function ChipInput({
  label,
  placeholder,
  value,
  onChange,
  suggestions,
}: {
  label: string;
  placeholder: string;
  value: string[];
  onChange: (next: string[]) => void;
  suggestions?: string[];
}) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const v = draft.trim();
    if (!v || value.some((x) => x.toLowerCase() === v.toLowerCase())) return;
    onChange([...value, v]);
    setDraft('');
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <div className="flex flex-wrap gap-1.5">
        {value.map((v) => (
          <span
            key={v}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-muted px-2.5 py-0.5 text-xs"
          >
            {v}
            <button
              type="button"
              aria-label={`Remove ${v}`}
              className="text-muted-foreground hover:text-foreground inline-flex"
              onClick={() => onChange(value.filter((x) => x !== v))}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-1.5">
        <input
          className="h-8 w-full rounded-md border border-border bg-background px-2 text-sm"
          placeholder={placeholder}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          className="rounded-md border border-border px-2.5 text-sm hover:bg-muted"
          onClick={add}
        >
          Add
        </button>
      </div>
      {suggestions && suggestions.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Pick from my queue</summary>
          <div className="mt-1 flex max-h-32 flex-wrap gap-1 overflow-auto">
            {suggestions.map((s) => {
              const taken = value.some((x) => x.toLowerCase() === s.toLowerCase());
              return (
                <button
                  key={s}
                  type="button"
                  disabled={taken}
                  className="rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-muted disabled:opacity-40"
                  onClick={() => onChange(taken ? value : [...value, s])}
                >
                  {s}
                </button>
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
}

export default function SourcingRulesClient({
  user,
  profile,
}: {
  user: { id: string; profile_id: string | null; full_name: string; email: string; role: 'admin' | 'worker' | 'client'; accent: string; avatar_url?: string | null };
  profile: { sourcing_rules: Record<string, unknown> | null } | null;
}) {
  const nav = [
    { href: '/client/jobs', label: 'My Applications' },
    { href: '/client/resume-lab', label: 'Resume Lab' },
    { href: '/client/rules', label: 'Sourcing Rules' },
    { href: '/client/history', label: 'History' },
  ];
  const [rules, setRules] = useState<SourcingRules>(EMPTY);
  const [status, setStatus] = useState<Status>('idle');
  const [queueCompanies, setQueueCompanies] = useState<string[]>([]);

  useEffect(() => {
    const raw = profile?.sourcing_rules ?? {};
    setRules({
      roles: Array.isArray(raw.roles) ? raw.roles.map(String) : [],
      exclude_roles: Array.isArray(raw.exclude_roles) ? raw.exclude_roles.map(String) : [],
      locations: Array.isArray(raw.locations) ? raw.locations.map(String) : [],
      remote_only: raw.remote_only !== false,
      exclude_companies: Array.isArray(raw.exclude_companies) ? raw.exclude_companies.map(String) : [],
      gov_jobs: raw.gov_jobs === true,
      max_age_days: Number(raw.max_age_days) > 0 ? Number(raw.max_age_days) : 10,
      max_companies_per_run: Number(raw.max_companies_per_run) > 0 ? Number(raw.max_companies_per_run) : 30,
    });
  }, [profile]);

  const loadQueueCompanies = useCallback(async () => {
    try {
      const r = await fetch('/api/jobs?status=saved&status=tailored&limit=500');
      if (!r.ok) return;
      const d = await r.json();
      const companies = Array.from(
        new Set<string>(
          (d.jobs ?? []).map((j: { company?: string }) => (j.company || '').trim()).filter(Boolean)
        )
      );
      setQueueCompanies(companies.sort());
    } catch {
      /* non-fatal; suggestions stay hidden */
    }
  }, []);

  const save = async () => {
    if (!rules.roles.length) {
      setStatus('error');
      return;
    }
    setStatus('saving');
    try {
      const r = await fetch('/api/client/rules', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rules }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        setStatus('error');
        alert(e.error || 'Failed to save');
        return;
      }
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 2500);
    } catch {
      setStatus('error');
    }
  };

  const set = <K extends keyof SourcingRules>(k: K, v: SourcingRules[K]) =>
    setRules((prev) => ({ ...prev, [k]: v }));

  return (
    <DashboardLayout user={user} nav={nav} active="/client/rules">
    <div className="mx-auto max-w-2xl px-4 py-6">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">Sourcing rules</h1>
        <p className="text-sm text-muted-foreground">
          Tell the system exactly which jobs to find for you. These rules drive
          what lands in your Worker Pipeline queue.
        </p>
      </header>

      <div className="flex flex-col gap-5">
        <ChipInput
          label="Roles (at least one) — jobs must match one of these"
          placeholder="e.g. software engineer"
          value={rules.roles}
          onChange={(v) => set('roles', v)}
        />

        <ChipInput
          label="Exclude roles — never show these"
          placeholder="e.g. data engineer"
          value={rules.exclude_roles}
          onChange={(v) => set('exclude_roles', v)}
        />

        <ChipInput
          label="Locations"
          placeholder="e.g. United States"
          value={rules.locations}
          onChange={(v) => set('locations', v)}
        />

        <ChipInput
          label="Never apply to these companies"
          placeholder="e.g. GitLab"
          value={rules.exclude_companies}
          onChange={(v) => set('exclude_companies', v)}
        />

        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-muted"
            onClick={loadQueueCompanies}
          >
            Load companies from my queue
          </button>
          {queueCompanies.length > 0 && (
            <span className="text-xs text-muted-foreground">
              {queueCompanies.length} companies loaded — open the picker below to block them
            </span>
          )}
        </div>

        {queueCompanies.length > 0 && (
          <div className="flex max-h-40 flex-wrap gap-1 overflow-auto rounded-md border border-border p-2">
            {queueCompanies.map((c) => {
              const taken = rules.exclude_companies.some(
                (x) => x.toLowerCase() === c.toLowerCase()
              );
              return (
                <button
                  key={c}
                  type="button"
                  disabled={taken}
                  className="rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-muted disabled:opacity-40"
                  onClick={() =>
                    set(
                      'exclude_companies',
                      taken ? rules.exclude_companies : [...rules.exclude_companies, c]
                    )
                  }
                >
                  {c}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-center justify-between rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium">Remote only</p>
            <p className="text-xs text-muted-foreground">
              Require the posting to explicitly allow remote work
            </p>
          </div>
          <input
            type="checkbox"
            checked={rules.remote_only}
            onChange={(e) => set('remote_only', e.target.checked)}
            className="h-4 w-4"
          />
        </div>

        <div className="flex items-center justify-between rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium">Allow government roles</p>
            <p className="text-xs text-muted-foreground">Defaults to off</p>
          </div>
          <input
            type="checkbox"
            checked={rules.gov_jobs}
            onChange={(e) => set('gov_jobs', e.target.checked)}
            className="h-4 w-4"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Max age (days)</span>
            <input
              type="number"
              min={1}
              max={90}
              value={rules.max_age_days}
              onChange={(e) => set('max_age_days', Math.max(1, Number(e.target.value) || 1))}
              className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Max companies per refill</span>
            <input
              type="number"
              min={1}
              max={200}
              value={rules.max_companies_per_run}
              onChange={(e) => set('max_companies_per_run', Math.max(1, Number(e.target.value) || 1))}
              className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            />
          </label>
        </div>

        <button
          type="button"
          disabled={status === 'saving'}
          onClick={save}
          className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          {status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : 'Save rules'}
        </button>
        {status === 'error' && (
          <p className="text-xs text-destructive">At least one role is required.</p>
        )}
      </div>
    </div>
    </DashboardLayout>
  );
}