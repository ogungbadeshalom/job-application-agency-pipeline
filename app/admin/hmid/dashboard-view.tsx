// HMID dashboard visual — shared by /admin/hmid (authed) and the temporary
// /hm-preview QA route. Pure render: takes stats, draws them.
import type { HmidStats } from '@/lib/hmid-stats';

const C = {
  bg: '#101512', text: '#E7EDE9', muted: '#9DB2A8', faint: '#7C9086', sub: '#B0B0C3',
  line: '#263029', green: '#4ADE80', panel: '#161D19',
};

const nf = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div style={{ borderTop: `2px solid ${C.green}`, paddingTop: 8 }}>
      <div style={{ fontSize: 11.5, color: C.muted, textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: C.text, marginTop: 1 }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: C.faint, marginTop: 0 }}>{sub}</div>}
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h} style={{
              textAlign: i === 0 ? 'left' : 'right', color: C.muted, fontWeight: 600,
              fontSize: 11.5, textTransform: 'uppercase', letterSpacing: 0.5,
              padding: '2px 0 6px', borderBottom: `1px solid ${C.line}`,
            }}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={ri} style={{ borderBottom: `1px solid ${C.line}` }}>
            {r.map((c, ci) => (
              <td key={ci} style={{
                padding: '4px 0',
                textAlign: ci === 0 ? 'left' : 'right',
                fontVariantNumeric: 'tabular-nums',
                color: ci === 0 ? C.text : C.sub,
                fontWeight: ci === 0 ? 500 : 400,
              }}>{typeof c === 'number' ? nf(c) : c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function HmidDashboard({ stats, days = 7, basePath = '/admin/hmid' }: { stats: HmidStats; days?: number; basePath?: string }) {
  const { totals, contactsByType, emailsByStatus, coverage, boardYield, queue, growth } = stats;

  const sendable = (emailsByStatus.attested || 0) + (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0);
  const pending = queue.pending || 0;
  const maxDaily = Math.max(...growth.map(g => g.contacts), 1);

  return (
    <div style={{
      background: C.bg, height: '100vh', overflow: 'hidden', padding: '18px 26px',
      fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif", color: C.text,
      display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1240, margin: '0 auto',
    }}>
      {/* header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexShrink: 0 }}>
        <div>
          <h1 style={{ fontSize: 17, fontWeight: 650, margin: 0 }}>Hiring-Manager Database</h1>
          <div style={{ fontSize: 12.5, color: C.sub }}>
            nightly crawl 02:00 UTC · crawl → enrich → resolve → verify → prune
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          {[7, 14, 30].map(d => (
            <a key={d} href={`${basePath}?range=${d}`} style={{
              textDecoration: 'none', fontSize: 12, padding: '3px 10px', borderRadius: 6,
              color: days === d ? C.green : C.muted,
              background: days === d ? 'rgba(74,222,128,0.10)' : 'transparent',
              border: `1px solid ${days === d ? 'rgba(74,222,128,0.35)' : 'transparent'}`,
            }}>{d}D</a>
          ))}
        </div>
      </div>

      {/* KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 22, flexShrink: 0 }}>
        <Stat label="Sendable emails" value={nf(sendable)} sub="attested or verified only" />
        <Stat label="Companies crawled" value={nf(coverage.crawledCompanies)} sub={`${coverage.pct}% yield contacts`} />
        <Stat label="Job postings" value={nf(totals.requisitions)} />
        <Stat label="Queue pending" value={nf(pending)} />
      </div>

      {/* six panels, 3 x 2 */}
      <div style={{
        flex: 1, minHeight: 0, display: 'grid', gap: 22,
        gridTemplateColumns: 'repeat(3, 1fr)', gridTemplateRows: 'minmax(0, 1fr) minmax(0, 1fr)',
      }}>
        <section style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: '12px 14px', overflow: 'hidden' }}>
          <h2 style={{ fontSize: 12.5, fontWeight: 650, margin: '0 0 6px' }}>Emails by status</h2>
          <Table head={['Status', 'Count']} rows={Object.entries(emailsByStatus).map(([k, v]) => [k, v])} />
          <div style={{ fontSize: 10.5, color: C.faint, marginTop: 7 }}>
            Only attested / verified are sent. Pattern guesses are never sent.
          </div>
        </section>

        <section style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: '12px 14px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <h2 style={{ fontSize: 12.5, fontWeight: 650, margin: '0 0 6px' }}>Contacts added per day</h2>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 5, flex: 1, minHeight: 0 }}>
            {growth.map(g => (
              <div key={g.day} style={{ flex: 1, textAlign: 'center', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                <div style={{ fontSize: 11, color: C.sub, fontVariantNumeric: 'tabular-nums' }}>{g.contacts}</div>
                <div style={{
                  background: C.green, opacity: 0.75, borderRadius: 3,
                  height: `${Math.max(2, (g.contacts / maxDaily) * 70)}px`, marginTop: 3,
                }} />
                <div style={{ fontSize: 10, color: C.muted, marginTop: 3 }}>{g.day}</div>
              </div>
            ))}
          </div>
        </section>

        <section style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: '12px 14px', overflow: 'hidden' }}>
          <h2 style={{ fontSize: 12.5, fontWeight: 650, margin: '0 0 6px' }}>Contacts by type</h2>
          <Table head={['Type', 'Count']} rows={Object.entries(contactsByType).map(([k, v]) => [k.replace('_', ' '), v])} />
        </section>

        <section style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: '12px 14px', overflow: 'hidden' }}>
          <h2 style={{ fontSize: 12.5, fontWeight: 650, margin: '0 0 6px' }}>Board yield</h2>
          <Table
            head={['Board', 'Orgs', 'Postings']}
            rows={boardYield.map(b => [b.ats_type, b.orgs, b.reqs])}
          />
        </section>

        <section style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: '12px 14px', overflow: 'hidden' }}>
          <h2 style={{ fontSize: 12.5, fontWeight: 650, margin: '0 0 6px' }}>Crawl queue</h2>
          <Table head={['State', 'Orgs']} rows={Object.entries(queue).map(([k, v]) => [k, v])} />
        </section>

        <section style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: '12px 14px', overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 style={{ fontSize: 13.5, fontWeight: 650, margin: 0 }}>Coverage</h2>
          <div style={{ fontSize: 24, fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: C.green }}>{coverage.pct}%</div>
          <div style={{ fontSize: 11.5, color: C.muted }}>
            {nf(coverage.withContact)} of {nf(coverage.crawledCompanies)} crawled companies have contacts
          </div>
          <div style={{ fontSize: 11, color: C.muted, marginTop: 'auto' }}>
            Named people: {nf(totals.people)} · Emails: {nf(totals.emails)}
          </div>
          <div style={{ fontSize: 11, color: C.faint }}>
            repo: Ogungbadeshalom/hmid · <a href="/api/hm/stats" style={{ color: C.muted }}>stats JSON</a>
          </div>
        </section>
      </div>
    </div>
  );
}
