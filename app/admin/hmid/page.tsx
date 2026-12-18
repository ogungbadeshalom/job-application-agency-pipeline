// /admin/hmid — Hiring-Manager Intelligence Database dashboard.
// Server component: queries schema hmid directly (read-only). No client JS needed.

import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { getHmidStats } from '@/lib/hmid-stats';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'HMID Dashboard · Pitchr' };

function Card({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div style={{
      background: '#101a30', border: '1px solid #233452', borderRadius: 10,
      padding: '16px 18px', minWidth: 150,
    }}>
      <div style={{ fontSize: 11, letterSpacing: 1, color: '#6ea8c9', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 30, fontWeight: 700, color: '#f2c14e', lineHeight: 1.2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: '#8ba1bd' }}>{sub}</div>}
    </div>
  );
}

function Bar({ label, value, max, color = '#4ea3de' }: { label: string; value: number; max: number; color?: string }) {
  const w = max ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '6px 0' }}>
      <div style={{ width: 260, fontSize: 13, color: '#c9d6e8', textAlign: 'right' }}>{label}</div>
      <div style={{ flex: 1, background: '#0b1426', borderRadius: 6, height: 18, position: 'relative' }}>
        <div style={{ width: `${w}%`, background: color, height: 18, borderRadius: 6 }} />
      </div>
      <div style={{ width: 70, fontSize: 13, color: '#f0f4fa', fontWeight: 600 }}>{value.toLocaleString()}</div>
    </div>
  );
}

export default async function HmidDashboardPage() {
  const user = await requireRole('admin').catch(() => null);
  if (!user) redirect('/login');

  let stats, error = null;
  try {
    stats = await getHmidStats();
  } catch (e) {
    error = (e as Error).message;
  }
  if (error || !stats) {
    return <div style={{ padding: 40, color: '#f88' }}>HMID stats unavailable: {error}</div>;
  }
  const { totals, contactsByType, emailsByStatus, coverage, boardYield, queue, growth7d } = stats;
  const emailMax = Math.max(...Object.values(emailsByStatus), 1);
  const typeMax = Math.max(...Object.values(contactsByType), 1);
  const statusColors: Record<string, string> = {
    attested: '#4ea3de', verified: '#2ecc71', confirmed: '#27ae60',
    pattern_guess: '#e8b33d', unverified: '#8899aa', rejected: '#e05c5c',
  };

  return (
    <div style={{ background: '#0a1122', minHeight: '100vh', padding: '32px 40px', fontFamily: 'system-ui, sans-serif' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h1 style={{ color: '#f0f4fa', fontSize: 26, margin: 0 }}>
          HMID <span style={{ color: '#6ea8c9', fontSize: 15 }}>· Hiring-Manager Intelligence Database</span>
        </h1>
        <div style={{ color: '#8ba1bd', fontSize: 12 }}>live from Postgres · generated {new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC</div>
      </div>

      <div style={{ display: 'flex', gap: 14, margin: '24px 0', flexWrap: 'wrap' }}>
        <Card label="Companies" value={totals.companies.toLocaleString()} />
        <Card label="Job postings" value={totals.requisitions.toLocaleString()} />
        <Card label="Named people" value={totals.people.toLocaleString()} />
        <Card label="Contacts" value={totals.contacts.toLocaleString()} />
        <Card label="Emails" value={totals.emails.toLocaleString()} sub="company-published or pattern-built" />
        <Card label="Contact coverage" value={`${coverage.pct}%`} sub={`${coverage.withContact.toLocaleString()} of ${coverage.crawledCompanies.toLocaleString()} crawled orgs`} />
      </div>

      <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap' }}>
        <section style={{ flex: 1, minWidth: 380 }}>
          <h2 style={{ color: '#c9d6e8', fontSize: 15 }}>Emails by accuracy status</h2>
          {Object.entries(emailsByStatus).map(([k, v]) => (
            <Bar key={k} label={k} value={v} max={emailMax} color={statusColors[k] || '#8899aa'} />
          ))}
          <div style={{ color: '#67788f', fontSize: 11, marginTop: 6 }}>
            rule: only attested / verified emails are ever sent — pattern_guess is never sent
          </div>
        </section>

        <section style={{ flex: 1, minWidth: 380 }}>
          <h2 style={{ color: '#c9d6e8', fontSize: 15 }}>Contacts by type</h2>
          {Object.entries(contactsByType).map(([k, v]) => (
            <Bar key={k} label={k} value={v} max={typeMax} color="#4ea3de" />
          ))}
          <h2 style={{ color: '#c9d6e8', fontSize: 15, margin: '22px 0 4px' }}>Crawl queue</h2>
          <div style={{ color: '#8ba1bd', fontSize: 13 }}>
            {Object.entries(queue).map(([k, v]) => `${k}: ${v.toLocaleString()}`).join('  ·  ')}
          </div>
          <h2 style={{ color: '#c9d6e8', fontSize: 15, margin: '22px 0 4px' }}>Contacts added (7 days)</h2>
          <div style={{ color: '#f0f4fa', fontSize: 13 }}>
            {growth7d.length ? growth7d.map(g => `${g.day}: ${g.contacts}`).join('  ·  ') : 'no rows in the last 7 days'}
          </div>
        </section>
      </div>

      <section style={{ marginTop: 28 }}>
        <h2 style={{ color: '#c9d6e8', fontSize: 15 }}>Board yield</h2>
        <table style={{ borderCollapse: 'collapse', color: '#c9d6e8', fontSize: 13, marginTop: 8 }}>
          <thead>
            <tr style={{ color: '#6ea8c9' }}>
              <th style={{ textAlign: 'left', padding: '4px 18px 4px 0' }}>Board</th>
              <th style={{ textAlign: 'left', padding: '4px 18px 4px 0' }}>Orgs crawled</th>
              <th style={{ textAlign: 'left', padding: '4px 18px 4px 0' }}>Job postings</th>
            </tr>
          </thead>
          <tbody>
            {boardYield.map(b => (
              <tr key={b.ats_type} style={{ borderTop: '1px solid #233452' }}>
                <td style={{ padding: '5px 18px 5px 0' }}>{b.ats_type}</td>
                <td style={{ padding: '5px 18px 5px 0' }}>{b.orgs.toLocaleString()}</td>
                <td style={{ padding: '5px 18px 5px 0' }}>{b.reqs.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div style={{ color: '#44557a', fontSize: 11, marginTop: 30 }}>
        HMID repo: github.com/Ogungbadeshalom/hmid · nightly maintenance at 02:00 UTC · JSON: /api/hm/stats
      </div>
    </div>
  );
}
