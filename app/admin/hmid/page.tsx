// /admin/hmid — HMID dashboard. Plain and readable on purpose: no glows, no
// gradients, no gauges. Dark, green-accented, plain tables. One screen.

import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { getHmidStats } from '@/lib/hmid-stats';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'HMID · Pitchr' };

const C = {
  bg: '#101512', text: '#E7EDE9', muted: '#8FA39A', faint: '#5E6E67',
  line: '#263029', green: '#4ADE80', panel: '#161D19',
};

const nf = (n: number) => n.toLocaleString('en-US');

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div style={{ borderTop: `2px solid ${C.green}`, paddingTop: 8 }}>
      <div style={{ fontSize: 11, color: C.muted, textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: C.text, marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: C.faint, marginTop: 1 }}>{sub}</div>}
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h} style={{
              textAlign: i === 0 ? 'left' : 'right', color: C.muted, fontWeight: 500,
              fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5,
              padding: '4px 0 8px', borderBottom: `1px solid ${C.line}`,
            }}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={ri} style={{ borderBottom: `1px solid ${C.line}` }}>
            {r.map((c, ci) => (
              <td key={ci} style={{
                padding: '7px 0',
                textAlign: ci === 0 ? 'left' : 'right',
                fontVariantNumeric: 'tabular-nums',
                color: ci === 0 ? C.text : C.muted,
                fontWeight: ci === 0 ? 500 : 400,
              }}>{typeof c === 'number' ? nf(c) : c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function HmidDashboardPage({
  searchParams,
}: {
  searchParams?: { [key: string]: string | string[] | undefined };
}) {
  const user = await requireRole('admin').catch(() => null);
  if (!user) redirect('/login');

  const rangeRaw = typeof searchParams?.range === 'string' ? searchParams.range : '7';
  const days = [7, 14, 30].includes(Number(rangeRaw)) ? Number(rangeRaw) : 7;

  let stats, error = null;
  try {
    stats = await getHmidStats(days);
  } catch (e) {
    error = (e as Error).message;
  }
  if (error || !stats) {
    return <div style={{ padding: 40, color: '#f87171' }}>HMID stats unavailable: {error}</div>;
  }
  const { totals, contactsByType, emailsByStatus, coverage, boardYield, queue, growth } = stats;

  const sendable = (emailsByStatus.attested || 0) + (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0);
  const pending = queue.pending || 0;
  const maxDaily = Math.max(...growth.map(g => g.contacts), 1);

  return (
    <div style={{
      background: C.bg, minHeight: '100vh', padding: '28px 32px',
      fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif", color: C.text,
      display: 'flex', flexDirection: 'column', gap: 26, maxWidth: 1180, margin: '0 auto',
    }}>
      {/* header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1 style={{ fontSize: 19, fontWeight: 650, margin: 0 }}>Hiring-Manager Database</h1>
          <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>
            nightly crawl 02:00 UTC · maintenance: crawl → enrich → resolve → verify → prune
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          {[7, 14, 30].map(d => (
            <a key={d} href={`/admin/hmid?range=${d}`} style={{
              textDecoration: 'none', fontSize: 12.5, padding: '3px 10px', borderRadius: 6,
              color: days === d ? C.green : C.muted,
              background: days === d ? 'rgba(74,222,128,0.10)' : 'transparent',
              border: `1px solid ${days === d ? 'rgba(74,222,128,0.35)' : 'transparent'}`,
            }}>{d}D</a>
          ))}
        </div>
      </div>

      {/* key numbers */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 18 }}>
        <Stat label="Sendable emails" value={nf(sendable)} sub="attested or verified only" />
        <Stat label="Companies crawled" value={nf(coverage.crawledCompanies)} sub={`${coverage.pct}% yield contacts`} />
        <Stat label="Job postings" value={nf(totals.requisitions)} />
        <Stat label="Named people" value={nf(totals.people)} />
        <Stat label="Queue pending" value={nf(pending)} />
      </div>

      {/* emails + growth */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 32 }}>
        <section>
          <h2 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 10px' }}>Emails by status</h2>
          <Table head={['Status', 'Count']} rows={Object.entries(emailsByStatus).map(([k, v]) => [k, v])} />
          <div style={{ fontSize: 11.5, color: C.faint, marginTop: 8 }}>
            Only attested / verified emails are sent. Pattern guesses are never sent.
          </div>
        </section>

        <section>
          <h2 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 10px' }}>Contacts added per day</h2>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 120 }}>
            {growth.map(g => (
              <div key={g.day} style={{ flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: 10.5, color: C.muted, fontVariantNumeric: 'tabular-nums' }}>{g.contacts}</div>
                <div style={{
                  background: C.green, opacity: 0.75, borderRadius: 3,
                  height: `${Math.max(2, (g.contacts / maxDaily) * 88)}px`, marginTop: 4,
                }} />
                <div style={{ fontSize: 10, color: C.faint, marginTop: 4 }}>{g.day}</div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* tables */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 32 }}>
        <section>
          <h2 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 10px' }}>Contacts by type</h2>
          <Table head={['Type', 'Count']} rows={Object.entries(contactsByType).map(([k, v]) => [k.replace('_', ' '), v])} />
        </section>

        <section>
          <h2 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 10px' }}>Board yield</h2>
          <Table
            head={['Board', 'Orgs', 'Postings']}
            rows={boardYield.map(b => [b.ats_type, b.orgs, b.reqs])}
          />
        </section>

        <section>
          <h2 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 10px' }}>Crawl queue</h2>
          <Table head={['State', 'Orgs']} rows={Object.entries(queue).map(([k, v]) => [k, v])} />
          <div style={{ fontSize: 11.5, color: C.faint, marginTop: 8 }}>
            Coverage: {nf(coverage.withContact)} of {nf(coverage.crawledCompanies)} crawled companies have contacts ({coverage.pct}%)
          </div>
        </section>
      </div>

      <div style={{ fontSize: 11, color: C.faint, marginTop: 'auto' }}>
        repo: Ogungbadeshalom/hmid · <a href="/api/hm/stats" style={{ color: C.muted }}>stats JSON</a> · <a href="/admin/hmid" style={{ color: C.muted }}>refresh</a>
      </div>
    </div>
  );
}
