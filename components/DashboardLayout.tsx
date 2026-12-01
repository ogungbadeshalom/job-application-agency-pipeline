'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { signOut } from 'next-auth/react';
import { useEffect, useState } from 'react';
import { Logout, Menu, Close, Inbox, Sliders, History as HistoryIcon, FileText, Wand, Shield } from './Icon';
import OnboardingTour from './OnboardingTour';
import type { Role } from '@/lib/types';
import { APP_VERSION } from '@/lib/version';

interface NavItem {
  href: string;
  label: string;
  badge?: number;
}

// Maintenance / announcement banner. Rendered in normal flow at the very top of
// the page (above the sidebar/top-bar), so everything naturally flows below it
// with NO overlap and NO layout-shift offsets — it just pushes content down.
function MaintenanceBanner({ role }: { role: Role }) {
  const [msg, setMsg] = useState<{ enabled: boolean; message: string; target?: string } | null>(null);
  useEffect(() => {
    fetch('/api/config/maintenance')
      .then((r) => r.json().catch(() => null))
      .then((d) => d && setMsg(d))
      .catch(() => {});
  }, []);
  if (!msg || !msg.enabled || !msg.message.trim()) return null;
  // Role targeting: 'all' (default) shows to everyone; otherwise only the
  // matching role sees it. e.g. a "Clients only" notice is hidden from workers.
  const target = msg.target || 'all';
  if (target !== 'all' && target !== role) return null;
  return (
    <div className="w-full bg-amber-500/15 border-b border-amber-500/40 text-amber-100 px-4 py-2.5 text-sm text-center">
      <span className="font-semibold mr-2">Notice:</span>
      {msg.message}
    </div>
  );
}

export default function DashboardLayout({
  user,
  nav,
  active,
  children,
  actions,
  subNav,
}: {
  user: { full_name: string; email: string; role: Role; accent: string; avatar_url?: string | null };
  nav: NavItem[];
  active: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
  subNav?: React.ReactNode;
}) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  // Green beacon hint on "How it works": visible until the tour is completed
  // (past sessions set localStorage 'jobbidder.onboarding.done'). Attracts new
  // users to the tour entry.
  const [showBeacon, setShowBeacon] = useState<boolean | null>(null);
  useEffect(() => {
    let done = true;
    try { done = localStorage.getItem('jobbidder.onboarding.done') === '1'; } catch { /* ignore */ }
    setShowBeacon(!done);
    const onDone = () => setShowBeacon(false);
    window.addEventListener('jobbidder:onboarding-done', onDone);
    return () => window.removeEventListener('jobbidder:onboarding-done', onDone);
  }, []);
  // Fixed-width compact sidebar (no expand/collapse — keeps it out of the way).
  async function logout() {
    await signOut({ redirect: false });
    router.push('/login');
    router.refresh();
  }

  const NavLinks = ({ onNavigate }: { onNavigate?: () => void }) => (
    <nav className="flex-1 space-y-1 overflow-y-auto" aria-label="Primary">
      {nav.map((n) => {
        const isActive = active === n.href;
        return (
          <Link
            key={n.href}
            href={n.href}
            onClick={onNavigate}
            aria-current={isActive ? 'page' : undefined}
            className={`flex flex-col items-start gap-0.5 px-3 py-2 rounded-md text-sm font-medium transition-colors border-l-2 w-full ${
                        isActive
                          ? 'bg-[var(--accent-soft)] text-white border-[var(--accent)]'
                          : 'border-transparent text-navy-300 hover:text-white hover:bg-[var(--accent-soft)]'
                      }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <NavIcon href={n.href} className="shrink-0" />
                          <span className="leading-snug">{n.label}</span>
                        </span>
                        {typeof n.badge === 'number' && n.badge > 0 && (
                          <span className="text-[10px] px-1.5 py-px rounded-full bg-navy-900/70 text-[var(--accent-strong)] leading-none">
                            {n.badge.toLocaleString()} applied
                          </span>
                        )}
                      </Link>
        );
      })}
      {/* Section switch (admin) — renders directly under the nav links so
          Profiles/Resumes/Issues/Settings cluster right beneath Dashboard. */}
      {subNav ? (
        <div className="pt-1">{subNav}</div>
      ) : null}
      <div className="pt-2 mt-2 border-t border-navy-800">
        <div className="relative group">
        <button
          onClick={() => window.dispatchEvent(new Event('jobbidder:open-onboarding'))}
          className="w-full flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium text-navy-100 hover:text-white hover:bg-[var(--accent-soft)] border-l-2 border-[var(--accent)]/60 text-left"
        >
          {/* Pulsing green beacon — tells the user to click here to start the tour.
              Visible until the tour has been completed. */}
          {showBeacon === true && (
                      <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                        <span className="absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-60 animate-ping" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--accent)]" />
                      </span>
                    )}
                    {showBeacon === false && (
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-navy-800 text-[10px] font-bold text-[var(--accent-strong)] ring-1 ring-navy-600">?</span>
                    )}
                    <span className="whitespace-nowrap leading-snug">How it works</span>
                  </button>
                  </div>
                  {/* Persistent attention hint — sits BELOW the button so the sidebar
                      overflow can't clip it. */}
                  {showBeacon === true && (
                    <p className="mt-0.5 px-3 text-[10px] font-semibold leading-tight text-[var(--accent-strong)]">
                      ① Click the green dot to take the tour
                    </p>
                  )}
                  {!subNav && (
                  <Link
                    href="/settings"
                    onClick={onNavigate}
                    aria-current={active === '/settings' ? 'page' : undefined}
                    className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors border-l-2 w-full ${
                      active === '/settings'
                        ? 'bg-[var(--accent-soft)] text-white border-[var(--accent)]'
                        : 'border-transparent text-navy-300 hover:text-white hover:bg-[var(--accent-soft)]'
                    }`}
                  >
          <span className="flex items-center gap-2 min-w-0">
            <Sliders size={15} className="shrink-0" />
            <span className="leading-snug">Settings</span>
          </span>
        </Link>
        )}
      </div>
    </nav>
  );

  const Logo = ({ onNavigate }: { onNavigate?: () => void }) => (
    <Link href={active} onClick={onNavigate} className="flex items-center gap-2 px-2 min-w-0">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/icon.png?v=2"
        alt="Pitchr"
        className="h-7 w-7 shrink-0 rounded-md object-contain ring-1 ring-white/10"
      />
      <span className="min-w-0 leading-tight">
        <span className="font-semibold tracking-tight block leading-snug">Pitchr</span>
        <span className="block text-[10px] font-mono text-[var(--accent-strong)]">v{APP_VERSION}</span>
      </span>
    </Link>
  );

  return (
    <div className="min-h-screen flex flex-col">
      {/* Full-width maintenance banner ABOVE everything — in normal flow, so it
          simply pushes the sidebar/header/content down (no overlap, no shift). */}
      <MaintenanceBanner role={user.role} />

      <div className="flex-1 lg:flex">
        {/* Compact desktop sidebar (fixed left, no expander) */}
        <aside className="hidden lg:flex flex-col fixed left-0 bottom-0 top-0 border-r border-white/[0.06] w-36 bg-[linear-gradient(180deg,#0e1320,#0b0f17)] backdrop-blur">
          <div className="px-2 py-3 border-b border-navy-700">
            <Logo onNavigate={() => setMenuOpen(false)} />
          </div>
          {actions && (
            <div className="px-2 py-2 border-b border-navy-700">{actions}</div>
          )}
          <div className="p-2 flex-1 flex flex-col overflow-y-auto">
            <NavLinks />
          </div>
          <div className="px-2 py-2 border-t border-navy-800">
            <div className="px-1 pb-1 truncate text-xs text-navy-300 flex items-center gap-2" title={user.full_name}>
              {user.avatar_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={user.avatar_url} alt="" className="h-6 w-6 shrink-0 rounded-full object-cover ring-1 ring-white/20" />
              ) : null}
              <span className="truncate">{user.full_name}</span>
            </div>
            <button
              onClick={logout}
              className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs text-navy-300 hover:text-white hover:bg-navy-800"
            >
              <Logout /> <span>Sign out</span>
            </button>
          </div>
        </aside>

      {/* Mobile top bar */}
      <header className="lg:hidden sticky top-0 z-40 border-b border-white/[0.06] bg-[linear-gradient(180deg,#0e1320,#0b0f17)]/95 backdrop-blur">
        <div className="px-4 h-14 flex items-center justify-between gap-2">
          <Logo onNavigate={() => setMenuOpen(false)} />
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => window.dispatchEvent(new Event('jobbidder:open-onboarding'))}
              title="How it works"
              aria-label="How it works"
              className="p-2 rounded-md text-navy-400 hover:text-navy-100 hover:bg-navy-800 relative"
            >
              {showBeacon === true ? (
                <span className="relative flex h-5 w-5 items-center justify-center">
                  <span className="absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-60 animate-ping" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
                </span>
              ) : (
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-navy-800 text-[11px] font-bold text-[var(--accent-strong)] ring-1 ring-navy-600">?</span>
              )}
            </button>
            <button
              onClick={logout}
              title="Sign out"
              aria-label="Sign out"
              className="p-2 rounded-md text-navy-400 hover:text-navy-100 hover:bg-navy-800 order-last"
            >
              <Logout />
            </button>
            {nav.length > 0 && (
              <button
                onClick={() => setMenuOpen((v) => !v)}
                title={menuOpen ? 'Close menu' : 'Menu'}
                aria-label={menuOpen ? 'Close menu' : 'Open menu'}
                aria-expanded={menuOpen}
                className="p-2 rounded-md text-navy-400 hover:text-navy-100 hover:bg-navy-800"
              >
                {menuOpen ? <Close /> : <Menu />}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile drawer */}
      {menuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="w-64 bg-[linear-gradient(180deg,#0e1320,#0b0f17)] border-r border-white/[0.06] flex flex-col">
            <div className="px-3 py-4 border-b border-white/[0.06] flex items-center justify-between">
              <Logo onNavigate={() => setMenuOpen(false)} />
              <button
                onClick={() => setMenuOpen(false)}
                aria-label="Close menu"
                className="p-1.5 rounded-md text-navy-400 hover:text-navy-100"
              >
                <Close />
              </button>
            </div>
            {actions && (
              <div className="p-3 border-b border-navy-700">{actions}</div>
            )}
            <NavLinks onNavigate={() => setMenuOpen(false)} />
            <div className="p-3 border-t border-navy-800">
              <div className="px-2 py-2 text-sm text-navy-400 truncate flex items-center gap-2">
                {user.avatar_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={user.avatar_url} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover ring-1 ring-white/20" />
                ) : null}
                <span className="truncate">{user.full_name}</span>
              </div>
              <button
                onClick={logout}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm text-navy-300 hover:text-white hover:bg-navy-800"
              >
                <Logout /> Sign out
              </button>
            </div>
          </div>
          <div className="flex-1 bg-black/50" onClick={() => setMenuOpen(false)} />
        </div>
      )}

      {/* Main content */}
      <main className="flex-1 min-w-0 lg:ml-36 max-w-[1400px] w-full px-4 sm:px-6 py-4 sm:py-6">
        {children}
      </main>
      </div>
      <OnboardingTour role={user.role} />
    </div>
  );
}
/** Sidebar nav icon by route — keeps the nav scannable at a glance. */
function NavIcon({ href, className }: { href: string; className?: string }) {
  const size = 15;
  const cls = className ?? '';
  if (href.startsWith('/client/jobs')) return <Inbox size={size} className={cls} />;
  if (href.startsWith('/client/resume-lab')) return <FileText size={size} className={cls} />;
  if (href.startsWith('/client/rules')) return <Sliders size={size} className={cls} />;
  if (href.startsWith('/history')) return <HistoryIcon size={size} className={cls} />;
  if (href.startsWith('/client/history')) return <HistoryIcon size={size} className={cls} />;
  if (href.startsWith('/worker/queue')) return <Inbox size={size} className={cls} />;
  if (href.startsWith('/worker/job')) return <Wand size={size} className={cls} />;
  if (href.startsWith('/worker/report')) return <Shield size={size} className={cls} />;
  if (href.startsWith('/settings')) return <Sliders size={size} className={cls} />;
  return <Inbox size={size} className={cls} />;
}
