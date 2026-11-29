'use client';

import { useEffect, useState } from 'react';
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
}: {
  active: boolean;
  /** Said once the time is up and it is still not done. */
  slowText: string;
  everyMs?: number;
  forMs?: number;
}) {
  const router = useRouter();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > forMs) {
        clearInterval(timer);
        setSlow(true);
      } else if (!document.hidden) {
        router.refresh();
      }
    }, everyMs);
    return () => clearInterval(timer);
  }, [active, router, everyMs, forMs]);
  return <output>{active && slow ? slowText : null}</output>;
}
