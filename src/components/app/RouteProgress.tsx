'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

/** Fired by useNavigate() so programmatic navigation shows the bar too. */
export const NAV_START_EVENT = 'aarna:navigate';

/**
 * Thin top progress bar for screen changes. It starts on a click of an internal link (or a programmatic navigation),
 * creeps forward while the next screen loads and completes when the URL changes. Pure CSS transforms: no layout work.
 */
export function RouteProgress() {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? '';
  const [scale, setScale] = useState(0);
  const [visible, setVisible] = useState(false);
  const active = useRef(false);
  const timers = useRef<number[]>([]);
  const done = useRef<() => void>(() => undefined);

  const clear = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  useEffect(() => {
    const start = () => {
      if (active.current) return;
      active.current = true;
      clear();
      setVisible(true);
      setScale(0.08);
      let s = 0.08;
      const trickle = () => {
        s += (0.9 - s) * 0.18;
        setScale(s);
        timers.current.push(window.setTimeout(trickle, 260));
      };
      timers.current.push(window.setTimeout(trickle, 60));
      // Never leave the bar hanging (e.g. a link to the page already open).
      timers.current.push(window.setTimeout(finish, 12000));
    };
    const finish = () => {
      if (!active.current) return;
      active.current = false;
      clear();
      setScale(1);
      timers.current.push(window.setTimeout(() => setVisible(false), 220));
      timers.current.push(window.setTimeout(() => setScale(0), 640));
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      start();
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener(NAV_START_EVENT, start);
    done.current = finish;
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener(NAV_START_EVENT, start);
      clear();
    };
  }, []);

  // The URL changed: the new screen is rendering, so complete the bar.
  useEffect(() => {
    done.current();
  }, [pathname, search]);

  return <div className="route-progress" aria-hidden style={{ transform: `scaleX(${scale})`, opacity: visible ? 1 : 0, transition: scale === 0 ? 'none' : undefined }} />;
}
