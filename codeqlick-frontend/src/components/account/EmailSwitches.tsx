'use client';

import { useState, useTransition } from 'react';
import { Checkbox } from '@/components/ui/Field';
import { Alert } from '@/components/ui/Alert';
import type { EmailSwitchResult } from '@/app/[locale]/account/actions';
import styles from '@/components/app/app.module.css';

export type EmailSwitch = { kind: string; label: string; hint: string; checked: boolean };

/**
 * The switches of one app on the notifications page: each saves at once through `save` (a Server
 * Action bound to the locale). While a save is pending the box is disabled; when it fails the box
 * goes back and the message appears in an alert region.
 */
export function EmailSwitches({
  switches,
  save,
  failed,
}: {
  switches: EmailSwitch[];
  /** Shown when the call itself broke (network), where the action sent no message. */
  failed: string;
  save: (kind: string, enabled: boolean) => Promise<EmailSwitchResult>;
}) {
  const [values, setValues] = useState(() =>
    Object.fromEntries(switches.map((item) => [item.kind, item.checked])),
  );
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function change(kind: string, enabled: boolean) {
    setMessage(null);
    setBusy((current) => new Set(current).add(kind));
    setValues((current) => ({ ...current, [kind]: enabled }));
    startTransition(async () => {
      let result: EmailSwitchResult;
      try {
        result = await save(kind, enabled);
      } catch {
        result = { ok: false, message: failed };
      }
      if (!result.ok) {
        setValues((current) => ({ ...current, [kind]: !enabled }));
        setMessage(result.message);
      }
      setBusy((current) => {
        const next = new Set(current);
        next.delete(kind);
        return next;
      });
    });
  }

  return (
    <div className={styles.form}>
      {switches.map((item) => (
        <Checkbox
          key={item.kind}
          name={item.kind}
          label={item.label}
          hint={item.hint}
          checked={values[item.kind] ?? item.checked}
          disabled={busy.has(item.kind)}
          onChange={(event) => change(item.kind, event.currentTarget.checked)}
        />
      ))}
      {message ? <Alert tone="error">{message}</Alert> : null}
    </div>
  );
}
