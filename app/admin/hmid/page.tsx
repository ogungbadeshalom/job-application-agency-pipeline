// /admin/hmid — HMID accuracy dashboard.
// Design: dark operations terminal, Stripe-style table discipline, Linear-style
// quiet chrome. Signature element: the accuracy pipeline (collected -> attested
// -> verified -> confirmed) drawn as a literal flow, because that journey IS
// the product. Color is reserved for signal; numerals are tabular.

import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { getHmidStats } from '@/lib/hmid-stats';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'HMID · Pitchr' };

const T = {
  bg: '#0A1120', panel: '#0F1B31', panel2: '#13233E', line: 'rgba(148,175,214,0.14)',
  text: '#E8EEF7', muted: '#8CA2BF', faint: '#5A6E8C',
  gold: '#E8B33D', teal: '#35C4A8', coral: '#E0605C', blue: '#4EA3DE',
};

const nf = (n: number) => n.toLocaleString('en-US');

function Kpi({ label, value, sub, hero = false }: { label: string; value: string; sub?: string; hero?: boolean }) {
  return (
    <div style={{ minWidth: hero ? 280 : 170, flex: hero ? '1 1 280px' : '1 1 170px' }}>
      <div style={{ fontSize: 11, letterSpacing: 1.2, textTransform: 'uppercase', color: T.faint, fontWeight: 600 }}>{label}</div>
      <div style={{
        fontSize: hero ? 56 : 30, fontWeight: hero ? 700 : 600, lineHeight: 1.05,
        fontVariantNumeric: 'tabular-nums', color: T.text, letterSpacing: hero ? -1 : -0.5,
      }} className={hero ? 'hmid-hero-num' : undefined}>{value}</div>
      {sub && <div style={{ fontSize: 12.5, color: T.muted }}>{sub}</div>}
    </div>
  );
}

function Panel({ title, right, children, style }: { title?: string; right?: React.ReactNode; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 12, padding: 20, ...style }}>
      {title && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 14 }}>
          <h2 style={{ fontSize: 13, color: T.muted, margin: 0, fontWeight: 600, letterSpacing: 0.3 }}>{title}</h2>
          {right}
        </div>
      )}
      {children}
    </section>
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
    return <div style={{ padding: 40, color: T.coral }}>HMID stats unavailable: {error}</div>;
  }
  const { totals, contactsByType, emailsByStatus, coverage, boardYield, queue, growth7d } = stats;

  const sendable = (emailsByStatus.attested || 0) + (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0);
  const rejected = emailsByStatus.rejected || 0;
  const patternGuess = emailsByStatus.pattern_guess || 0;
  const funnel = [
    { k: 'Collected', v: totals.emails, tone: T.blue },
    { k: 'Attested', v: emailsByStatus.attested || 0, tone: T.gold },
    { k: 'Verified', v: (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0), tone: T.teal },
  ];
  const conv = (a: number, b: number) => (a ? `${Math.round((b / a) * 100)}%` : '—');
  const gMax = Math.max(...growth7d.map(g => g.contacts), 1);
  const pending = queue.pending || 0;
  const healthy = pending > 0 && totals.contacts > 0;

  return (
    <div className="hmid-wrap" style={{ background: T.bg, minHeight: '100vh', padding: '28px 36px 48px', fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif", color: T.text }}>
      <style>{`
        @media (max-width: 720px) {
          .hmid-wrap { padding: 16px 14px 40px !important; }
          .hmid-hero-num { font-size: 40px !important; }
        }
      `}</style>
      {/* status strip */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${T.line}`, paddingBottom: 14, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: healthy ? T.teal : T.coral, display: 'inline-block' }} />
          <span style={{ fontSize: 12.5, color: T.muted }}>
            {healthy ? 'Pipeline healthy' : 'Pipeline stalled'} · nightly maintenance 02:00 UTC
          </span>
        </div>
        <div style={{ fontSize: 12, color: T.faint }}>
          {pending.toLocaleString()} orgs queued · next crawl 02:00 UTC · <a href="/api/hm/stats" style={{ color: T.blue, textDecoration: 'none' }}>JSON</a> · <a href="/admin/hmid" style={{ color: T.blue, textDecoration: 'none' }}>Refresh</a>
        </div>
      </div>

      {/* hero verdict */}
      <div style={{ margin: '30px 0 8px', display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Kpi hero label="Sendable emails" value={nf(sendable)} sub={`company-published or mailbox-verified · of ${nf(totals.emails)} collected`} />
        <Kpi label="Rejected" value={nf(rejected)} sub="never sent — caught before outreach" />
        <Kpi label="Pattern guesses" value={nf(patternGuess)} sub="held back until verified" />
      </div>

      {/* KPI strip */}
      <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', margin: '26px 0 30px', paddingBottom: 26, borderBottom: `1px solid ${T.line}` }}>
        <Kpi label="Companies crawled" value={nf(coverage.crawledCompanies)} sub={`${coverage.pct}% yield contacts`} />
        <Kpi label="Job postings" value={nf(totals.requisitions)} />
        <Kpi label="Named people" value={nf(totals.people)} />
        <Kpi label="All contacts" value={nf(totals.contacts)} />
        <Kpi label="Queue backlog" value={nf(pending)} sub="orgs awaiting first crawl" />
      </div>

      {/* signature: accuracy pipeline */}
      <Panel title="Accuracy pipeline — every email's trust journey" style={{ marginBottom: 22 }}>
        <div style={{ display: 'flex', alignItems: 'stretch', gap: 12, flexWrap: 'wrap' }}>
          {funnel.map((f, i) => (
            <div key={f.k} style={{ flex: '1 1 200px', minWidth: 180 }}>
              <div style={{ background: T.panel2, border: `1px solid ${T.line}`, borderRadius: 10, padding: '14px 16px', position: 'relative', overflow: 'hidden' }}>
                <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, background: f.tone }} />
                <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, color: T.faint, fontWeight: 600 }}>{f.k}</div>
                <div style={{ fontSize: 34, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: f.tone }}>{nf(f.v)}</div>
                {i > 0 ? (
                  <div style={{ fontSize: 11.5, color: T.muted, marginTop: 2 }}>
                    {conv(funnel[i - 1].v, f.v)} of {funnel[i - 1].k.toLowerCase()}
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: T.muted, marginTop: 2 }}>from JD text + published sources</div>
                )}
              </div>
            </div>
          ))}
          <div style={{ flex: '1 1 200px', minWidth: 180 }}>
            <div style={{ background: '#1b1210', border: `1px solid ${T.coral}44`, borderRadius: 10, padding: '14px 16px' }}>
              <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, color: '#c98a86', fontWeight: 600 }}>Dropped</div>
              <div style={{ fontSize: 34, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: T.coral }}>{nf(rejected)}</div>
              <div style={{ fontSize: 11.5, color: T.muted, marginTop: 2 }}>bounces, dead domains, opt-outs</div>
            </div>
          </div>
        </div>
        <div style={{ color: T.faint, fontSize: 11.5, marginTop: 12 }}>
          Rule enforced in code: <span style={{ color: T.muted }}>pattern_guess</span> and <span style={{ color: T.muted }}>unverified</span> emails are never sent. Verified comes only from a mailbox-level check.
        </div>
      </Panel>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 22 }}>
        {/* growth */}
        <Panel title="Contacts added — last 7 days" right={<span style={{ fontSize: 11, color: T.faint }}>UTC days</span>}>
          {growth7d.length ? (
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, height: 150, paddingTop: 6 }}>
              {growth7d.map(g => (
                <div key={g.day} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, height: '100%', justifyContent: 'flex-end' }}>
                  <div style={{ fontSize: 11.5, color: T.muted, fontVariantNumeric: 'tabular-nums' }}>{nf(g.contacts)}</div>
                  <div style={{ width: '100%', maxWidth: 46, height: `${(g.contacts / gMax) * 100}%`, minHeight: 3, background: `linear-gradient(180deg, ${T.blue}, #2a5f8f)`, borderRadius: 4 }} />
                  <div style={{ fontSize: 11, color: T.faint }}>{g.day}</div>
                </div>
              ))}
            </div>
          ) : <div style={{ color: T.faint, fontSize: 13 }}>No contacts added in the last 7 days — the nightly crawl will fill this.</div>}
        </Panel>

        {/* board yield table */}
        <Panel title="Board yield — orgs crawled vs postings">
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ color: T.faint, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.8 }}>
                <th style={{ textAlign: 'left', fontWeight: 600, paddingBottom: 8 }}>Board</th>
                <th style={{ textAlign: 'right', fontWeight: 600, paddingBottom: 8 }}>Orgs</th>
                <th style={{ textAlign: 'right', fontWeight: 600, paddingBottom: 8 }}>Postings</th>
                <th style={{ textAlign: 'right', fontWeight: 600, paddingBottom: 8 }}>Per org</th>
              </tr>
            </thead>
            <tbody>
              {boardYield.map(b => (
                <tr key={b.ats_type} style={{ borderTop: `1px solid ${T.line}` }}>
                  <td style={{ padding: '10px 0', color: T.text, fontWeight: 600 }}>{b.ats_type}</td>
                  <td style={{ padding: '10px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: T.muted }}>{nf(b.orgs)}</td>
                  <td style={{ padding: '10px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: T.text }}>{nf(b.reqs)}</td>
                  <td style={{ padding: '10px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: T.muted }}>{b.orgs ? (b.reqs / b.orgs).toFixed(1) : '0.0'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        {/* contacts by type + queue */}
        <Panel title="Contact mix & queue health">
          <div style={{ marginBottom: 14 }}>
            {Object.entries(contactsByType).map(([k, v]) => (
              <div key={k} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 0', borderBottom: `1px solid ${T.line}` }}>
                <span style={{ fontSize: 13, color: T.muted }}>{k.replace('_', ' ')}</span>
                <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{nf(v)}</span>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {Object.entries(queue).map(([k, v]) => (
              <Chip key={k} tone={k === 'pending' ? 'blue' : k === 'done' ? 'teal' : k === 'error' || k === 'dead' ? 'coral' : 'mute'}>
                {k}: {nf(v)}
              </Chip>
            ))}
          </div>
        </Panel>
      </div>

      <div style={{ color: T.faint, fontSize: 11.5, marginTop: 30, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <span>HMID · github.com/Ogungbadeshalom/hmid · cron: hmid-nightly 02:00 UTC</span>
        <span>figures are live from Postgres at render time</span>
      </div>
    </div>
  );
}

function Chip({ tone, children }: { tone: 'teal' | 'gold' | 'coral' | 'blue' | 'mute'; children: React.ReactNode }) {
  const map = {
    teal: ['#0F2C26', '#35C4A8'], gold: ['#2C2410', '#E8B33D'],
    coral: ['#2C1614', '#E0605C'], blue: ['#12253C', '#4EA3DE'],
    mute: ['#18243A', '#8CA2BF'],
  } as const;
  const [bg, fg] = map[tone];
  return (
    <span style={{ background: bg, color: fg, border: `1px solid ${fg}33`, borderRadius: 999, padding: '2px 10px', fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap' }}>
      {children}
    </span>
  );
}
