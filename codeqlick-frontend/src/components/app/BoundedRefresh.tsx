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
  /** Never spend longer than this refreshing in all, however often the wait restarts. */
  maxTotalMs?: number;
}) {
  const router = useRouter();
  const [slow, setSlow] = useState(false);
  /** Time spent refreshing in the waits before this one. */
  const spent = useRef(0);
  useEffect(() => {
    // Whatever ends this wait (it settled, or a new one starts) also ends the slow note.
    if (!active) return () => setSlow(false);
    const started = Date.now();
    let stopped: number | null = null;
    const timer = setInterval(() => {
      const waited = Date.now() - started;
      if (waited > forMs || (maxTotalMs !== undefined && spent.current + waited > maxTotalMs)) {
        stopped = Date.now();
        clearInterval(timer);
        setSlow(true);
      } else if (!document.hidden) {
        router.refresh();
      }
    }, everyMs);
    return () => {
      clearInterval(timer);
      spent.current += (stopped ?? Date.now()) - started;
      setSlow(false);
    };
  }, [active, router, everyMs, forMs, restartKey, maxTotalMs]);
  return <output>{active && slow ? slowText : null}</output>;
}
