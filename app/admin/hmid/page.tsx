// /admin/hmid — HMID dashboard. Design language modeled on the Helios-style
// fintech reference: fixed sidebar with glowing active states, rounded flat
// cards, smooth gradient area charts, pill range tabs. Server component; the
// only interactive piece is the range selector, done with links + searchParams.

import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { getHmidStats } from '@/lib/hmid-stats';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'HMID · Pitchr' };

const C = {
  page: '#141419', side: '#191921', card: '#20202a', card2: '#262632', line: '#2a2a36',
  text: '#FFFFFF', sub: '#B0B0C3', muted: '#7A7A8C',
  p1: '#6C4DF6', p2: '#B16CEA', pink: '#F857A6',
  green: '#2ECC71', gold: '#E8B33D', coral: '#E0605C', blue: '#4EA3DE',
};
const GLOW = '0 0 28px rgba(177,108,234,0.15)';

const nf = (n: number) => n.toLocaleString('en-US');

// smooth SVG path through points (catmull-rom -> bezier)
function smoothPath(vals: number[], w: number, h: number, pad = 8) {
  if (vals.length < 2) return '';
  const max = Math.max(...vals, 1);
  const step = (w - pad * 2) / (vals.length - 1);
  const pts = vals.map((v, i) => [pad + i * step, h - pad - (v / max) * (h - pad * 2)]);
  let d = `M ${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const cx = (x0 + x1) / 2;
    d += ` C ${cx},${y0} ${cx},${y1} ${x1},${y1}`;
  }
  return d;
}

function Icon({ d }: { d: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

const ICONS = {
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
  funnel: 'M3 4h18l-7 8v6l-4 2v-8L3 4z',
  table: 'M3 5h18M3 12h18M3 19h18M3 5v14M21 5v14',
  queue: 'M6 4h12v4H6zM6 10h12v4H6zM6 16h12v4H6zM4 6h2M4 12h2M4 18h2',
  chart: 'M3 20h18M6 16l4-6 3 3 5-8',
  code: 'M8 6l-5 6 5 6M16 6l5 6-5 6',
};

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
    return <div style={{ padding: 40, color: C.coral }}>HMID stats unavailable: {error}</div>;
  }
  const { totals, contactsByType, emailsByStatus, coverage, boardYield, queue, growth } = stats;

  const sendable = (emailsByStatus.attested || 0) + (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0);
  const rejected = emailsByStatus.rejected || 0;
  const patternGuess = emailsByStatus.pattern_guess || 0;
  const pending = queue.pending || 0;
  const vals = growth.map(g => g.contacts);

  const nav = [
    { label: 'Overview', icon: ICONS.grid, href: '#overview', active: true },
    { label: 'Pipeline', icon: ICONS.funnel, href: '#pipeline' },
    { label: 'Boards', icon: ICONS.table, href: '#boards' },
    { label: 'Queue', icon: ICONS.queue, href: '#queue' },
    { label: 'Trend', icon: ICONS.chart, href: '#trend' },
  ];
  const bottom = [
    { label: 'Stats JSON', icon: ICONS.code, href: '/api/hm/stats' },
    { label: 'Pitchr admin', icon: ICONS.grid, href: '/admin/dashboard' },
  ];

  const kpis = [
    { label: 'Companies crawled', value: coverage.crawledCompanies, sub: `${coverage.pct}% yield contacts`, vals },
    { label: 'Job postings', value: totals.requisitions, sub: 'across all boards', vals },
    { label: 'Named people', value: totals.people, sub: 'resolved from JDs + LinkedIn', vals },
    { label: 'All contacts', value: totals.contacts, sub: 'every kind, incl. inboxes', vals },
  ];

  return (
    <div style={{ background: C.page, minHeight: '100vh', display: 'flex', fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif", color: C.text }}>
      {/* ── sidebar ── */}
      <aside style={{
        width: 236, flexShrink: 0, background: C.side, borderRight: `1px solid ${C.line}`,
        display: 'flex', flexDirection: 'column', padding: '22px 14px', position: 'sticky', top: 0, height: '100vh',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 10px 20px' }}>
          <div style={{
            width: 34, height: 34, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: `linear-gradient(135deg, ${C.p1}, ${C.p2})`, boxShadow: GLOW, fontWeight: 800, fontSize: 15,
          }}>H</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>HMID</div>
            <div style={{ fontSize: 10.5, color: C.muted }}>Hiring-Manager DB</div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {nav.map(n => (
            <a key={n.label} href={n.href} style={{
              display: 'flex', alignItems: 'center', gap: 11, padding: '10px 12px', borderRadius: 12,
              textDecoration: 'none', fontSize: 13.5, fontWeight: n.active ? 700 : 500,
              color: n.active ? '#fff' : C.sub,
              background: n.active ? `linear-gradient(135deg, ${C.p1}66, ${C.p2}33)` : 'transparent',
              boxShadow: n.active ? GLOW : 'none',
            }}>
              <Icon d={n.icon} />{n.label}
            </a>
          ))}
        </div>

        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {bottom.map(n => (
            <a key={n.label} href={n.href} style={{
              display: 'flex', alignItems: 'center', gap: 11, padding: '10px 12px', borderRadius: 12,
              textDecoration: 'none', fontSize: 13, color: C.muted,
            }}>
              <Icon d={n.icon} />{n.label}
            </a>
          ))}
        </div>
      </aside>

      {/* ── main ── */}
      <main style={{ flex: 1, padding: '26px 32px 48px', minWidth: 0 }}>
        {/* header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>
              Welcome back, <span style={{ background: `linear-gradient(90deg, ${C.p2}, ${C.pink})`, WebkitBackgroundClip: 'text', color: 'transparent' }}>Shalom</span>
            </div>
            <div style={{ fontSize: 12.5, color: C.muted, marginTop: 2 }}>
              the lead refinery · nightly maintenance 02:00 UTC · live from Postgres
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 8, background: C.card, border: `1px solid ${C.line}`,
              borderRadius: 999, padding: '8px 16px', fontSize: 12.5, color: C.muted,
            }}>
              <span style={{ width: 7, height: 7, borderRadius: 99, background: pending > 0 ? C.green : C.coral, display: 'inline-block' }} />
              {pending > 0 ? `${nf(pending)} orgs queued` : 'queue drained'}
            </div>
            <div style={{
              width: 36, height: 36, borderRadius: 99, display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: `linear-gradient(135deg, ${C.p2}, ${C.pink})`, fontWeight: 700, fontSize: 14,
            }}>S</div>
          </div>
        </div>

        {/* hero row: total card + area chart */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20, margin: '24px 0 20px' }}>
          <div id="overview" style={{
            background: C.card, borderRadius: 20, padding: '22px 24px', boxShadow: GLOW,
            border: `1px solid ${C.line}`,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1.2, color: C.muted, fontWeight: 600 }}>Total sendable emails</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {[7, 14, 30].map(d => (
                  <a key={d} href={`/admin/hmid?range=${d}`} style={{
                    textDecoration: 'none', fontSize: 11.5, fontWeight: 600, padding: '4px 10px', borderRadius: 999,
                    color: days === d ? '#fff' : C.muted,
                    background: days === d ? `linear-gradient(135deg, ${C.p1}, ${C.p2})` : C.card2,
                  }}>{d}D</a>
                ))}
              </div>
            </div>
            <div style={{ fontSize: 52, fontWeight: 800, letterSpacing: -1, fontVariantNumeric: 'tabular-nums', marginTop: 6 }}>
              {nf(sendable)}
            </div>
            <div style={{ fontSize: 12.5, color: C.muted, marginTop: 2 }}>
              company-published or mailbox-verified · of {nf(totals.emails)} collected
            </div>
            <div style={{ display: 'flex', gap: 14, marginTop: 16 }}>
              <div style={{ flex: 1, background: C.card2, borderRadius: 12, padding: '10px 14px' }}>
                <div style={{ fontSize: 10.5, color: C.muted, textTransform: 'uppercase', letterSpacing: 1 }}>Held back</div>
                <div style={{ fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: C.gold }}>{nf(patternGuess)}</div>
                <div style={{ fontSize: 10.5, color: C.muted }}>pattern guesses — never sent</div>
              </div>
              <div style={{ flex: 1, background: C.card2, borderRadius: 12, padding: '10px 14px' }}>
                <div style={{ fontSize: 10.5, color: C.muted, textTransform: 'uppercase', letterSpacing: 1 }}>Dropped</div>
                <div style={{ fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: C.coral }}>{nf(rejected)}</div>
                <div style={{ fontSize: 10.5, color: C.muted }}>bounces · dead domains</div>
              </div>
            </div>
          </div>

          <div id="trend" style={{
            background: C.card, borderRadius: 20, padding: '22px 24px', border: `1px solid ${C.line}`,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1.2, color: C.muted, fontWeight: 600 }}>Contacts added</div>
              <div style={{ fontSize: 11.5, color: C.muted }}>last {days} days · UTC</div>
            </div>
            <svg viewBox="0 0 460 150" style={{ width: '100%', height: 170, marginTop: 8 }}>
              <defs>
                <linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.p2} stopOpacity="0.35" />
                  <stop offset="100%" stopColor={C.p2} stopOpacity="0" />
                </linearGradient>
                <linearGradient id="lineGrad" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor={C.p1} />
                  <stop offset="100%" stopColor={C.p2} />
                </linearGradient>
              </defs>
              {[0.25, 0.5, 0.75].map(g => (
                <line key={g} x1="8" x2="452" y1={150 * g} y2={150 * g} stroke={C.line} strokeWidth="1" />
              ))}
              <path d={`${smoothPath(vals, 460, 150)} L 452,142 L 8,142 Z`} fill="url(#areaFill)" stroke="none" />
              <path d={smoothPath(vals, 460, 150)} fill="none" stroke="url(#lineGrad)" strokeWidth="2.5" strokeLinecap="round" />
              {vals.length > 1 && (() => {
                const max = Math.max(...vals, 1);
                const step = (460 - 16) / (vals.length - 1);
                const x = 8 + (vals.length - 1) * step;
                const y = 142 - (vals[vals.length - 1] / max) * 126;
                return <circle cx={x} cy={y} r="4" fill="#fff" stroke={C.p2} strokeWidth="2.5" />;
              })()}
              <text x="8" y="146" fontSize="9.5" fill={C.muted}>{growth[0]?.day ?? ''}</text>
              <text x="445" y="146" fontSize="9.5" fill={C.muted} textAnchor="end">{growth[growth.length - 1]?.day ?? ''}</text>
            </svg>
            <div style={{ fontSize: 11.5, color: C.muted }}>
              {growth.reduce((a, g) => a + g.contacts, 0).toLocaleString()} contacts added in the window
            </div>
          </div>
        </div>

        {/* KPI strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 16, margin: '4px 0 20px' }}>
          {kpis.map(k => (
            <div key={k.label} style={{ background: C.card, borderRadius: 18, padding: '16px 18px', border: `1px solid ${C.line}` }}>
              <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: 1.2, color: C.muted, fontWeight: 600 }}>{k.label}</div>
              <div style={{ fontSize: 28, fontWeight: 700, fontVariantNumeric: 'tabular-nums', marginTop: 4 }}>{nf(k.value)}</div>
              <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>{k.sub}</div>
              <svg width="100%" height="22" viewBox="0 0 100 22" preserveAspectRatio="none" style={{ marginTop: 6, opacity: 0.85 }}>
                <path d={smoothPath(k.vals, 100, 22, 2)} fill="none" stroke={C.p2} strokeWidth="1.5" />
              </svg>
            </div>
          ))}
        </div>

        {/* pipeline + mix */}
        <div id="pipeline" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 20, marginBottom: 20 }}>
          <div style={{ background: C.card, borderRadius: 20, padding: '20px 22px', border: `1px solid ${C.line}` }}>
            <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1.2, color: C.muted, fontWeight: 600, marginBottom: 14 }}>
              Accuracy pipeline — every email&apos;s trust journey
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {[
                { k: 'Collected', v: totals.emails, tone: C.blue, note: 'from JD text + published sources' },
                { k: 'Attested', v: emailsByStatus.attested || 0, tone: C.gold, note: 'published by the company itself' },
                { k: 'Verified', v: (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0), tone: C.green, note: 'mailbox-level check passed' },
              ].map((s, i, arr) => (
                <div key={s.k}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{
                      flex: 1, background: C.card2, borderRadius: 12, padding: '12px 14px',
                      borderLeft: `3px solid ${s.tone}`,
                    }}>
                      <div style={{ fontSize: 12, color: C.sub, fontWeight: 600 }}>{s.k}</div>
                      <div style={{ fontSize: 22, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: s.tone }}>{nf(s.v)}</div>
                      <div style={{ fontSize: 10.5, color: C.muted }}>{s.note}</div>
                    </div>
                    {i < arr.length - 1 && (
                      <div style={{ fontSize: 11, color: C.muted, minWidth: 52, textAlign: 'center' }}>
                        {s.v ? `${Math.round(((arr[i + 1].v / s.v) * 100) || 0)}%` : '—'} →
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'space-between', background: '#1b1210', borderRadius: 12, padding: '10px 14px', border: `1px solid ${C.coral}33` }}>
                <span style={{ fontSize: 12, color: C.coral, fontWeight: 600 }}>Dropped</span>
                <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: C.coral }}>{nf(rejected)}</span>
              </div>
            </div>
            <div style={{ fontSize: 11, color: C.muted, marginTop: 12 }}>
              enforced in code: pattern_guess + unverified emails are never sent
            </div>
          </div>

          <div style={{ background: C.card, borderRadius: 20, padding: '20px 22px', border: `1px solid ${C.line}` }}>
            <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1.2, color: C.muted, fontWeight: 600, marginBottom: 14 }}>
              Contact mix
            </div>
            {Object.entries(contactsByType).map(([k, v]) => {
              const max = Math.max(...Object.values(contactsByType), 1);
              return (
                <div key={k} style={{ margin: '8px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                    <span style={{ color: C.sub }}>{k.replace('_', ' ')}</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{nf(v)}</span>
                  </div>
                  <div style={{ background: C.card2, height: 7, borderRadius: 99, marginTop: 4 }}>
                    <div style={{
                      width: `${Math.max(2, (v / max) * 100)}%`, height: 7, borderRadius: 99,
                      background: `linear-gradient(90deg, ${C.p1}, ${C.p2})`,
                    }} />
                  </div>
                </div>
              );
            })}
            <div id="queue" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1.2, color: C.muted, fontWeight: 600, margin: '20px 0 10px' }}>
              Crawl queue health
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {Object.entries(queue).map(([k, v]) => (
                <span key={k} style={{
                  fontSize: 12, fontWeight: 600, padding: '5px 12px', borderRadius: 999,
                  background: k === 'pending' ? '#12253C' : k === 'done' ? '#0F2C26' : k === 'error' || k === 'dead' ? '#2C1614' : C.card2,
                  color: k === 'pending' ? C.blue : k === 'done' ? C.green : k === 'error' || k === 'dead' ? C.coral : C.sub,
                }}>{k}: {nf(v)}</span>
              ))}
            </div>
          </div>
        </div>

        {/* board yield */}
        <div id="boards" style={{ background: C.card, borderRadius: 20, padding: '20px 22px', border: `1px solid ${C.line}` }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1.2, color: C.muted, fontWeight: 600, marginBottom: 12 }}>
            Board yield — orgs crawled vs postings
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ color: C.muted, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.8 }}>
                <th style={{ textAlign: 'left', fontWeight: 600, paddingBottom: 8 }}>Board</th>
                <th style={{ textAlign: 'right', fontWeight: 600, paddingBottom: 8 }}>Orgs</th>
                <th style={{ textAlign: 'right', fontWeight: 600, paddingBottom: 8 }}>Postings</th>
                <th style={{ textAlign: 'right', fontWeight: 600, paddingBottom: 8 }}>Per org</th>
              </tr>
            </thead>
            <tbody>
              {boardYield.map(b => (
                <tr key={b.ats_type} style={{ borderTop: `1px solid ${C.line}` }}>
                  <td style={{ padding: '10px 0', fontWeight: 600 }}>{b.ats_type}</td>
                  <td style={{ padding: '10px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: C.sub }}>{nf(b.orgs)}</td>
                  <td style={{ padding: '10px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{nf(b.reqs)}</td>
                  <td style={{ padding: '10px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: C.sub }}>{b.orgs ? (b.reqs / b.orgs).toFixed(1) : '0.0'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div style={{ color: C.muted, fontSize: 11.5, marginTop: 26, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span>HMID · github.com/Ogungbadeshalom/hmid · cron: hmid-nightly 02:00 UTC</span>
          <span>figures live from Postgres at render time</span>
        </div>
      </main>
    </div>
  );
}
