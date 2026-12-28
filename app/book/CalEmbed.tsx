'use client';

import { useEffect, useRef } from 'react';

type CalFn = ((...args: unknown[]) => void) & {
  ns?: Record<string, unknown>;
  q?: unknown[];
  loaded?: boolean;
};

// Official Cal.com inline embed (docs.cal.com/embed), rest-parameter version.
// Loads app.cal.com's embed.js once, initializes a namespace, and mounts the
// month-view booking calendar into #cal-embed. Visitors book without leaving
// pitchr.com.ng.
export default function CalEmbed({ calLink }: { calLink: string }) {
  const mounted = useRef(false);

  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;

    const w = window as unknown as { Cal?: CalFn };

    if (!w.Cal) {
      const doc = window.document;
      const cal = ((...ar: unknown[]) => {
        const c = w.Cal as CalFn;
        if (!c.loaded) {
          c.ns = c.ns || {};
          c.q = c.q || [];
          doc.head.appendChild(doc.createElement('script')).src =
            'https://app.cal.com/embed/embed.js';
          c.loaded = true;
        }
        const push = (fn: { q?: unknown[] }, args: unknown[]) => fn.q?.push(args);
        push(c, ar);
      }) as CalFn;
      w.Cal = cal;
    }

    const ns = calLink.split('/').pop()?.replace(/[^a-zA-Z0-9_-]/g, '') || 'booking';
    const Cal = w.Cal;
    Cal('init', ns, { origin: 'https://cal.com' });
    Cal('inline', {
      elementOrSelector: '#cal-embed',
      config: { layout: 'month_view', theme: 'dark' },
    }, calLink);
  }, [calLink]);

  return (
    <div>
      <p style={{ color: '#5d6572', fontSize: 14, marginBottom: 18 }}>
        Pick a time below — it syncs straight to the operator&apos;s calendar and you&apos;ll
        get a confirmation with reminders.
      </p>
      <div
        id="cal-embed"
        style={{ minHeight: 620, borderRadius: 12, border: '1px solid #2a2f3a', background: '#12151f' }}
      />
    </div>
  );
}
