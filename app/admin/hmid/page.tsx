// /admin/hmid — HMID dashboard. Single screen, no scroll: everything visible
// at once in a fixed grid (topbar + 3 rows). Helios-style vibe only: rounded
// flat cards, purple glow accents, smooth gradient area chart.

import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { getHmidStats } from '@/lib/hmid-stats';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'HMID · Pitchr' };

const C = {
  page: '#141419', card: '#20202a', card2: '#262632', line: '#2a2a36',
  text: '#FFFFFF', sub: '#B0B0C3', muted: '#7A7A8C',
  p1: '#6C4DF6', p2: '#B16CEA', pink: '#F857A6',
  green: '#2ECC71', gold: '#E8B33D', coral: '#E0605C', blue: '#4EA3DE',
};
const GLOW = '0 0 24px rgba(177,108,234,0.15)';
const nf = (n: number) => n.toLocaleString('en-US');

function smoothPath(vals: number[], w: number, h: number, pad = 4) {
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

const card: React.CSSProperties = {
  background: C.card, borderRadius: 16, border: `1px solid ${C.line}`,
  padding: '13px 15px', minWidth: 0, minHeight: 0, overflow: 'hidden',
  display: 'flex', flexDirection: 'column',
};
const label: React.CSSProperties = {
  fontSize: 9.5, textTransform: 'uppercase', letterSpacing: 1, color: C.muted, fontWeight: 600,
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
  const typeMax = Math.max(...Object.values(contactsByType), 1);

  const pipeline = [
    { k: 'Collected', v: totals.emails, tone: C.blue },
    { k: 'Attested', v: emailsByStatus.attested || 0, tone: C.gold },
    { k: 'Verified', v: (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0), tone: C.green },
  ];

  return (
    <div style={{
      background: C.page, height: '100vh', overflow: 'hidden', display: 'flex', flexDirection: 'column',
      fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif", color: C.text, padding: '14px 18px', gap: 12,
    }}>
      {/* ── top bar ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
        <div style={{
          width: 34, height: 34, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: `linear-gradient(135deg, ${C.p1}, ${C.p2})`, boxShadow: GLOW, fontWeight: 800, fontSize: 15,
        }}>H</div>
        <div style={{ fontSize: 15, fontWeight: 700 }}>
          HMID <span style={{ color: C.muted, fontWeight: 500, fontSize: 11.5 }}>· hiring-manager intelligence</span>
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          {[7, 14, 30].map(d => (
            <a key={d} href={`/admin/hmid?range=${d}`} style={{
              textDecoration: 'none', fontSize: 11, fontWeight: 600, padding: '4px 11px', borderRadius: 999,
              color: days === d ? '#fff' : C.muted,
              background: days === d ? `linear-gradient(135deg, ${C.p1}, ${C.p2})` : C.card,
              boxShadow: days === d ? GLOW : 'none',
            }}>{d}D</a>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, background: C.card, border: `1px solid ${C.line}`, borderRadius: 999, padding: '6px 14px', fontSize: 11.5, color: C.muted }}>
          <span style={{ width: 7, height: 7, borderRadius: 99, background: pending > 0 ? C.green : C.coral, display: 'inline-block' }} />
          {pending > 0 ? `${nf(pending)} queued` : 'drained'} · crawl 02:00 UTC
        </div>
      </div>

      {/* ── fixed grid: 3 cols x 3 rows, fills the viewport ── */}
      <div style={{
        flex: 1, minHeight: 0, display: 'grid', gap: 12,
        gridTemplateColumns: '1.05fr 1.45fr 1fr',
        gridTemplateRows: 'minmax(0,1.15fr) minmax(0,1.05fr) minmax(0,0.8fr)',
        gridTemplateAreas: `
          'hero chart chart'
          'pipe mix kpis'
          'boards boards queue'
        `,
      }}>
        {/* hero */}
        <div style={{ ...card, gridArea: 'hero', background: `linear-gradient(160deg, ${C.card}, #232038)`, boxShadow: GLOW, justifyContent: 'space-between' }}>
          <div style={label}>Total sendable emails</div>
          <div style={{ fontSize: 'clamp(30px, 5.2vh, 46px)', fontWeight: 800, letterSpacing: -1, fontVariantNumeric: 'tabular-nums' }}>{nf(sendable)}</div>
          <div style={{ fontSize: 11, color: C.muted }}>company-published or mailbox-verified · of {nf(totals.emails)} collected</div>
          <div style={{ display: 'flex', gap: 10 }}>
            <div style={{ flex: 1, background: C.card2, borderRadius: 10, padding: '8px 10px' }}>
              <div style={{ ...label, fontSize: 8.5 }}>Held back</div>
              <div style={{ fontSize: 18, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: C.gold }}>{nf(patternGuess)}</div>
              <div style={{ fontSize: 9, color: C.muted }}>never sent</div>
            </div>
            <div style={{ flex: 1, background: C.card2, borderRadius: 10, padding: '8px 10px' }}>
              <div style={{ ...label, fontSize: 8.5 }}>Dropped</div>
              <div style={{ fontSize: 18, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: C.coral }}>{nf(rejected)}</div>
              <div style={{ fontSize: 9, color: C.muted }}>bounces · dead</div>
            </div>
          </div>
        </div>

        {/* trend chart */}
        <div style={{ ...card, gridArea: 'chart' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={label}>Contacts added</div>
            <div style={{ fontSize: 10.5, color: C.muted }}>last {days} days · UTC · total {nf(growth.reduce((a, g) => a + g.contacts, 0))}</div>
          </div>
          <svg viewBox="0 0 460 150" preserveAspectRatio="none" style={{ width: '100%', flex: 1, minHeight: 0, marginTop: 6 }}>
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
            <text x="8" y="146" fontSize="9" fill={C.muted}>{growth[0]?.day ?? ''}</text>
            <text x="445" y="146" fontSize="9" fill={C.muted} textAnchor="end">{growth[growth.length - 1]?.day ?? ''}</text>
          </svg>
        </div>

        {/* pipeline */}
        <div style={{ ...card, gridArea: 'pipe' }}>
          <div style={label}>Accuracy pipeline</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, justifyContent: 'space-evenly', minHeight: 0 }}>
            {pipeline.map((s, i, arr) => (
              <div key={s.k}>
                <div style={{ background: C.card2, borderRadius: 10, padding: '7px 11px', borderLeft: `3px solid ${s.tone}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: C.sub, fontWeight: 600 }}>{s.k}</span>
                  <span style={{ fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: s.tone }}>{nf(s.v)}</span>
                </div>
                {i < arr.length - 1 && (
                  <div style={{ fontSize: 9.5, color: C.muted, textAlign: 'center', padding: '1px 0' }}>
                    ↓ {s.v ? `${Math.round(((arr[i + 1].v / s.v) * 100) || 0)}%` : '—'}
                  </div>
                )}
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'space-between', background: '#1b1210', borderRadius: 10, padding: '7px 11px', border: `1px solid ${C.coral}33` }}>
              <span style={{ fontSize: 11.5, color: C.coral, fontWeight: 600 }}>Dropped</span>
              <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: C.coral }}>{nf(rejected)}</span>
            </div>
            <div style={{ fontSize: 9, color: C.muted }}>enforced in code: pattern_guess + unverified never sent</div>
          </div>
        </div>

        {/* contact mix */}
        <div style={{ ...card, gridArea: 'mix' }}>
          <div style={label}>Contact mix</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flex: 1, justifyContent: 'space-evenly' }}>
            {Object.entries(contactsByType).map(([k, v]) => (
              <div key={k}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                  <span style={{ color: C.sub }}>{k.replace('_', ' ')}</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{nf(v)}</span>
                </div>
                <div style={{ background: C.card2, height: 5, borderRadius: 99, marginTop: 3 }}>
                  <div style={{
                    width: `${Math.max(2, (v / typeMax) * 100)}%`, height: 5, borderRadius: 99,
                    background: `linear-gradient(90deg, ${C.p1}, ${C.p2})`,
                  }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* KPI 2x2 */}
        <div style={{ ...card, gridArea: 'kpis', display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr', gap: 10, padding: 12 }}>
          {[
            { l: 'Companies', v: coverage.crawledCompanies, s: `${coverage.pct}% yield` },
            { l: 'Postings', v: totals.requisitions, s: 'all boards' },
            { l: 'Named people', v: totals.people, s: 'JDs + LinkedIn' },
            { l: 'All contacts', v: totals.contacts, s: 'incl. inboxes' },
          ].map(k => (
            <div key={k.l} style={{ background: C.card2, borderRadius: 12, padding: '8px 11px', display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: 0 }}>
              <div style={{ ...label, fontSize: 8.5 }}>{k.l}</div>
              <div style={{ fontSize: 21, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{nf(k.v)}</div>
              <div style={{ fontSize: 9, color: C.muted }}>{k.s}</div>
            </div>
          ))}
        </div>

        {/* board yield */}
        <div style={{ ...card, gridArea: 'boards' }}>
          <div style={label}>Board yield — orgs crawled vs postings</div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, flex: 1 }}>
            <thead>
              <tr style={{ color: C.muted, fontSize: 9.5, textTransform: 'uppercase', letterSpacing: 0.8 }}>
                <th style={{ textAlign: 'left', fontWeight: 600, padding: '4px 0' }}>Board</th>
                <th style={{ textAlign: 'right', fontWeight: 600, padding: '4px 0' }}>Orgs</th>
                <th style={{ textAlign: 'right', fontWeight: 600, padding: '4px 0' }}>Postings</th>
                <th style={{ textAlign: 'right', fontWeight: 600, padding: '4px 0' }}>Per org</th>
              </tr>
            </thead>
            <tbody>
              {boardYield.map(b => (
                <tr key={b.ats_type} style={{ borderTop: `1px solid ${C.line}` }}>
                  <td style={{ padding: '6px 0', fontWeight: 600 }}>{b.ats_type}</td>
                  <td style={{ padding: '6px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: C.sub }}>{nf(b.orgs)}</td>
                  <td style={{ padding: '6px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{nf(b.reqs)}</td>
                  <td style={{ padding: '6px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: C.sub }}>{b.orgs ? (b.reqs / b.orgs).toFixed(1) : '0.0'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* queue */}
        <div style={{ ...card, gridArea: 'queue' }}>
          <div style={label}>Crawl queue</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, justifyContent: 'space-evenly' }}>
            {Object.entries(queue).map(([k, v]) => (
              <div key={k} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: C.card2, borderRadius: 10, padding: '6px 11px' }}>
                <span style={{ fontSize: 11.5, color: C.sub, fontWeight: 600, textTransform: 'capitalize' }}>{k}</span>
                <span style={{
                  fontVariantNumeric: 'tabular-nums', fontWeight: 700, fontSize: 13,
                  color: k === 'pending' ? C.blue : k === 'done' ? C.green : k === 'error' || k === 'dead' ? C.coral : C.sub,
                }}>{nf(v)}</span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 9, color: C.muted, marginTop: 6 }}>cron: hmid-nightly 02:00 UTC · repo: Ogungbadeshalom/hmid</div>
        </div>
      </div>
    </div>
  );
}
