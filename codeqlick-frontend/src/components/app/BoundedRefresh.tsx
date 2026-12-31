'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Reads the page again every few seconds while something is due (a website build), for a bounded
 * time and never in a hidden tab. When the time is up it says it will take a little longer.
 */
export function BoundedRefresh({
  active,
  slowText,
  everyMs = 5_000,
  forMs = 3 * 60_000,
  restartKey,
  maxTotalMs,
}: {
  active: boolean;
  /** Said once the time is up and it is still not done. */
  slowText: string;
  everyMs?: number;
  forMs?: number;
  /** When it changes while still active, the wait starts again (a new thing is being waited for). */
  restartKey?: string;
  /** Never refresh for longer than this in all, however often the wait restarts. */
  maxTotalMs?: number;
}) {
  const router = useRouter();
  const [slow, setSlow] = useState(false);
  const visit = useRef<number | null>(null);
  useEffect(() => {
    // Whatever ends this wait (it settled, or a new one starts) also ends the slow note.
    if (!active) return () => setSlow(false);
    const started = Date.now();
    visit.current ??= started;
    const timer = setInterval(() => {
      if (
        Date.now() - started > forMs ||
        (maxTotalMs !== undefined && Date.now() - (visit.current ?? started) > maxTotalMs)
      ) {
        clearInterval(timer);
        setSlow(true);
      } else if (!document.hidden) {
        router.refresh();
      }
    }, everyMs);
    return () => {
      clearInterval(timer);
      setSlow(false);
    };
  }, [active, router, everyMs, forMs, restartKey, maxTotalMs]);
  return <output>{active && slow ? slowText : null}</output>;
}
