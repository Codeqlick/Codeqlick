'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Alert } from '@/components/ui/Alert';
import styles from './MachineNotice.module.css';

/**
 * The result of a change, above the list. The form that made it may be gone, so the result is
 * announced here and focus comes here (otherwise it would fall back to the top of the page).
 */
export function MachineNotice({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <div ref={box} tabIndex={-1} className={styles.box}>
      <Alert tone="success">{children}</Alert>
    </div>
  );
}
