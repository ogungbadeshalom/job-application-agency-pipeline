// /admin/hmid — HMID dashboard. Single screen, no scroll. Dark theme with an
// emerald accent: green = trust/deliverability (the whole point of this data),
// coral = danger, gold = held-back. Real per-metric sparklines; coverage ring;
// horizontal accuracy flow; board yield bars.

import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { getHmidStats } from '@/lib/hmid-stats';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'HMID · Pitchr' };

const C = {
  page: '#0B100E', card: '#111814', card2: '#18211C', line: 'rgba(110,231,183,0.13)',
  text: '#EDF5F0', sub: '#A7C4B5', muted: '#6B8578',
  acc: '#34D399', mint: '#6EE7B7', gold: '#E8B33D', coral: '#E0605C', blue: '#4EA3DE',
};
const GLOW = '0 0 24px rgba(52,211,153,0.12)';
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
  background: C.card, borderRadius: 14, border: `1px solid ${C.line}`,
  padding: '12px 14px', minWidth: 0, minHeight: 0, overflow: 'hidden',
  display: 'flex', flexDirection: 'column',
};
const label: React.CSSProperties = {
  fontSize: 9.5, textTransform: 'uppercase', letterSpacing: 1, color: C.muted, fontWeight: 600,
};

function Ring({ pct, size = 92 }: { pct: number; size?: number }) {
  const r = (size - 12) / 2;
  const circ = 2 * Math.PI * r;
  const fill = (pct / 100) * circ;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={C.card2} strokeWidth="8" />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke={C.acc} strokeWidth="8"
        strokeLinecap="round" strokeDasharray={`${fill} ${circ - fill}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ filter: 'drop-shadow(0 0 6px rgba(52,211,153,0.45))' }}
      />
      <text x="50%" y="47%" textAnchor="middle" fill={C.text} fontSize={size * 0.2} fontWeight="700">{pct}%</text>
      <text x="50%" y="64%" textAnchor="middle" fill={C.muted} fontSize={size * 0.09}>coverage</text>
    </svg>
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
    return <div style={{ padding: 40, color: C.coral }}>HMID stats unavailable: {error}</div>;
  }
  const { totals, contactsByType, emailsByStatus, coverage, boardYield, queue, growth, series } = stats;

  const sendable = (emailsByStatus.attested || 0) + (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0);
  const rejected = emailsByStatus.rejected || 0;
  const patternGuess = emailsByStatus.pattern_guess || 0;
  const pending = queue.pending || 0;
  const errCount = (queue.error || 0) + (queue.dead || 0);
  const contactsVals = growth.map(g => g.contacts);
  const typeMax = Math.max(...Object.values(contactsByType), 1);
  const yieldMax = Math.max(...boardYield.map(b => b.reqs), 1);

  const flow = [
    { k: 'Collected', v: totals.emails, tone: C.blue, note: 'JD text + published sources' },
    { k: 'Attested', v: emailsByStatus.attested || 0, tone: C.gold, note: 'published by the company' },
    { k: 'Verified', v: (emailsByStatus.verified || 0) + (emailsByStatus.confirmed || 0), tone: C.acc, note: 'mailbox check passed' },
  ];
  const spark = (vals: number[], color = C.acc) => (
    <svg width="100%" height="18" viewBox="0 0 100 18" preserveAspectRatio="none" style={{ marginTop: 4, opacity: 0.9 }}>
      <path d={smoothPath(vals, 100, 18, 2)} fill="none" stroke={color} strokeWidth="1.5" />
    </svg>
  );

  return (
    <div style={{
      background: C.page, height: '100vh', overflow: 'hidden', display: 'flex', flexDirection: 'column',
      fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif", color: C.text, padding: '13px 16px', gap: 11,
      backgroundImage: 'radial-gradient(rgba(52,211,153,0.05) 1px, transparent 1px)', backgroundSize: '22px 22px',
    }}>
      {/* ── top bar ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 13, flexShrink: 0 }}>
        <div style={{
          width: 32, height: 32, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: `linear-gradient(135deg, #10B981, ${C.mint})`, boxShadow: GLOW, fontWeight: 800, fontSize: 14, color: '#06231a',
        }}>H</div>
        <div style={{ fontSize: 14.5, fontWeight: 700 }}>
          HMID <span style={{ color: C.muted, fontWeight: 500, fontSize: 11 }}>· hiring-manager intelligence</span>
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', gap: 5 }}>
          {[7, 14, 30].map(d => (
            <a key={d} href={`/admin/hmid?range=${d}`} style={{
              textDecoration: 'none', fontSize: 10.5, fontWeight: 600, padding: '4px 11px', borderRadius: 999,
              color: days === d ? '#06231a' : C.muted,
              background: days === d ? `linear-gradient(135deg, #10B981, ${C.mint})` : C.card,
              boxShadow: days === d ? GLOW : 'none',
            }}>{d}D</a>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, background: C.card, border: `1px solid ${C.line}`, borderRadius: 999, padding: '6px 13px', fontSize: 11, color: C.muted }}>
          <span style={{ width: 7, height: 7, borderRadius: 99, background: errCount > 50 ? C.coral : C.acc, display: 'inline-block' }} />
          {pending > 0 ? `${nf(pending)} queued` : 'queue drained'} · crawl 02:00 UTC
        </div>
      </div>

      {/* ── grid ── */}
      <div style={{
        flex: 1, minHeight: 0, display: 'grid', gap: 11,
        gridTemplateColumns: '1.15fr 1.5fr 1fr',
        gridTemplateRows: 'minmax(0,1.2fr) minmax(0,1fr) minmax(0,0.78fr)',
        gridTemplateAreas: `
          'hero chart chart'
          'flow ring mix'
          'boards boards queue'
        `,
      }}>
        {/* hero */}
        <div style={{ ...card, gridArea: 'hero', background: `linear-gradient(165deg, #12241d, ${C.card})`, boxShadow: GLOW, justifyContent: 'space-between' }}>
          <div style={label}>Total sendable emails</div>
          <div style={{ fontSize: 'clamp(28px, 5vh, 44px)', fontWeight: 800, letterSpacing: -1, fontVariantNumeric: 'tabular-nums', color: C.mint, textShadow: '0 0 22px rgba(52,211,153,0.35)' }}>{nf(sendable)}</div>
          <div style={{ fontSize: 10.5, color: C.muted }}>company-published or mailbox-verified · of {nf(totals.emails)} collected</div>
          <div style={{ display: 'flex', gap: 9 }}>
            <div style={{ flex: 1, background: C.card2, borderRadius: 10, padding: '7px 10px' }}>
              <div style={{ ...label, fontSize: 8.5 }}>Held back</div>
              <div style={{ fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: C.gold }}>{nf(patternGuess)}</div>
              <div style={{ fontSize: 8.5, color: C.muted }}>never sent until verified</div>
            </div>
            <div style={{ flex: 1, background: C.card2, borderRadius: 10, padding: '7px 10px' }}>
              <div style={{ ...label, fontSize: 8.5 }}>Dropped</div>
              <div style={{ fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: C.coral }}>{nf(rejected)}</div>
              <div style={{ fontSize: 8.5, color: C.muted }}>bounces · dead domains</div>
            </div>
          </div>
        </div>

        {/* trend chart */}
        <div style={{ ...card, gridArea: 'chart' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={label}>Contacts added</div>
            <div style={{ fontSize: 10, color: C.muted }}>last {days} days · UTC · total {nf(growth.reduce((a, g) => a + g.contacts, 0))}</div>
          </div>
          <svg viewBox="0 0 460 150" preserveAspectRatio="none" style={{ width: '100%', flex: 1, minHeight: 0, marginTop: 5 }}>
            <defs>
              <linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={C.acc} stopOpacity="0.30" />
                <stop offset="100%" stopColor={C.acc} stopOpacity="0" />
              </linearGradient>
              <linearGradient id="lineGrad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#10B981" />
                <stop offset="100%" stopColor={C.mint} />
              </linearGradient>
            </defs>
            {[0.25, 0.5, 0.75].map(g => (
              <line key={g} x1="8" x2="452" y1={150 * g} y2={150 * g} stroke={C.line} strokeWidth="1" />
            ))}
            <path d={`${smoothPath(contactsVals, 460, 150)} L 452,142 L 8,142 Z`} fill="url(#areaFill)" stroke="none" />
            <path d={smoothPath(contactsVals, 460, 150)} fill="none" stroke="url(#lineGrad)" strokeWidth="2.5" strokeLinecap="round" />
            {contactsVals.length > 1 && (() => {
              const max = Math.max(...contactsVals, 1);
              const step = (460 - 16) / (contactsVals.length - 1);
              const x = 8 + (contactsVals.length - 1) * step;
              const y = 142 - (contactsVals[contactsVals.length - 1] / max) * 126;
              return <circle cx={x} cy={y} r="4" fill="#fff" stroke={C.acc} strokeWidth="2.5" />;
            })()}
            <text x="8" y="146" fontSize="9" fill={C.muted}>{growth[0]?.day ?? ''}</text>
            <text x="445" y="146" fontSize="9" fill={C.muted} textAnchor="end">{growth[growth.length - 1]?.day ?? ''}</text>
          </svg>
        </div>

        {/* flow */}
        <div style={{ ...card, gridArea: 'flow' }}>
          <div style={label}>Accuracy flow</div>
          <div style={{ display: 'flex', alignItems: 'stretch', gap: 6, flex: 1, minHeight: 0 }}>
            {flow.map((s, i, arr) => (
              <div key={s.k} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ background: C.card2, borderRadius: 10, padding: '8px 10px', borderTop: `2.5px solid ${s.tone}`, flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                  <div style={{ fontSize: 10.5, color: C.sub, fontWeight: 600 }}>{s.k}</div>
                  <div style={{ fontSize: 19, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: s.tone }}>{nf(s.v)}</div>
                  <div style={{ fontSize: 8.5, color: C.muted }}>{s.note}</div>
                </div>
                {i < arr.length - 1 && (
                  <div style={{ fontSize: 9, color: C.muted, textAlign: 'center' }}>
                    {s.v ? `${Math.round(((arr[i + 1].v / s.v) * 100) || 0)}%` : '—'} ↓
                  </div>
                )}
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1b1210', borderRadius: 10, padding: '5px 11px', border: `1px solid ${C.coral}33`, marginTop: 6 }}>
            <span style={{ fontSize: 10.5, color: C.coral, fontWeight: 600 }}>Dropped — never sent</span>
            <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: C.coral }}>{nf(rejected)}</span>
          </div>
        </div>

        {/* coverage ring */}
        <div style={{ ...card, gridArea: 'ring', alignItems: 'center', justifyContent: 'center', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={label}>Contact coverage</div>
          <Ring pct={coverage.pct} />
          <div style={{ fontSize: 10, color: C.muted, textAlign: 'center' }}>
            {nf(coverage.withContact)} of {nf(coverage.crawledCompanies)} crawled orgs
          </div>
          <div style={{ fontSize: 9, color: C.muted, textAlign: 'center' }}>
            {nf(totals.people)} named people · {nf(totals.requisitions)} postings
          </div>
        </div>

        {/* mix */}
        <div style={{ ...card, gridArea: 'mix' }}>
          <div style={label}>Contact mix</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, justifyContent: 'space-evenly' }}>
            {Object.entries(contactsByType).map(([k, v]) => (
              <div key={k}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                  <span style={{ color: C.sub }}>{k.replace('_', ' ')}</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{nf(v)}</span>
                </div>
                <div style={{ background: C.card2, height: 5, borderRadius: 99, marginTop: 3 }}>
                  <div style={{
                    width: `${Math.max(2, (v / typeMax) * 100)}%`, height: 5, borderRadius: 99,
                    background: `linear-gradient(90deg, #10B981, ${C.mint})`,
                  }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* board yield */}
        <div style={{ ...card, gridArea: 'boards' }}>
          <div style={label}>Board yield — orgs crawled vs postings</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, justifyContent: 'space-evenly' }}>
            {boardYield.map(b => (
              <div key={b.ats_type} style={{ display: 'grid', gridTemplateColumns: '76px 1fr 130px', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600 }}>{b.ats_type}</span>
                <div style={{ background: C.card2, height: 6, borderRadius: 99 }}>
                  <div style={{ width: `${Math.max(2, (b.reqs / yieldMax) * 100)}%`, height: 6, borderRadius: 99, background: `linear-gradient(90deg, #10B981, ${C.mint})` }} />
                </div>
                <span style={{ fontSize: 10.5, color: C.muted, fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>
                  {nf(b.orgs)} orgs · {nf(b.reqs)} postings
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* queue */}
        <div style={{ ...card, gridArea: 'queue' }}>
          <div style={label}>Crawl queue</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, justifyContent: 'space-evenly' }}>
            {Object.entries(queue).map(([k, v]) => (
              <div key={k} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: C.card2, borderRadius: 10, padding: '6px 11px' }}>
                <span style={{ fontSize: 11.5, color: C.sub, fontWeight: 600, textTransform: 'capitalize' }}>{k}</span>
                <span style={{
                  fontVariantNumeric: 'tabular-nums', fontWeight: 700, fontSize: 13,
                  color: k === 'pending' ? C.blue : k === 'done' ? C.acc : k === 'error' || k === 'dead' ? C.coral : C.sub,
                }}>{nf(v)}</span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 9, color: C.muted, marginTop: 5 }}>cron: hmid-nightly 02:00 UTC · Ogungbadeshalom/hmid</div>
        </div>
      </div>
    </div>
  );
}
