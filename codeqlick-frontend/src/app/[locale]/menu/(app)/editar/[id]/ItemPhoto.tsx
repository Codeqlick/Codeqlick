'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { buttonClassName } from '@/components/ui/buttonStyles';
import styles from './editor.module.css';

/** What is happening to an item's photo, said in its status line. */
export type PhotoState = { busy?: boolean; note?: 'added' | 'removed'; error?: string };

type ItemPhotoProps = {
  id: string;
  /** The item's name (or "Item 3"): what tells one row's buttons from another's. */
  name: string;
  /** Where the photo is shown from; null for an item without one. */
  src: string | null;
  state: PhotoState | undefined;
  /** The menu is being saved. */
  saving: boolean;
  /** No more photos fit; only adding is refused (changing and removing still work). */
  atLimit: boolean;
  /** The element that says why, for a disabled "Add photo". */
  limitId: string;
  /** What the API refused about this photo when saving. */
  error?: string;
  onPick: (file: File) => void;
  onRemove: () => void;
};

/**
 * An item's photo in the editor (architecture 4.20, 3a): "Add photo", or the thumbnail with
 * "Change photo" and "Remove photo". The file input has no `capture`, so a phone offers both the
 * camera and the gallery.
 */
export function ItemPhoto({
  id,
  name,
  src,
  state,
  saving,
  atLimit,
  limitId,
  error,
  onPick,
  onRemove,
}: ItemPhotoProps) {
  const t = useTranslations('Menu.editor.photo');
  const input = useRef<HTMLInputElement>(null);
  const removed = useRef(false);
  const busy = Boolean(state?.busy);
  const full = !src && !busy && atLimit;
  const message = busy
    ? t('uploading')
    : (state?.error ?? (state?.note ? t(state.note) : undefined));
  const describedBy = [full ? limitId : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');

  // "Remove photo" goes away with the photo: the keyboard stays on the row.
  useEffect(() => {
    if (!src && removed.current) {
      removed.current = false;
      input.current?.focus();
    }
  }, [src]);

  return (
    <div className={styles.photoRow}>
      {src ? (
        // A thumbnail of the stored file: nothing for next/image to resize.
        // oxlint-disable-next-line nextjs/no-img-element
        <img src={src} alt={t('alt', { name })} width={64} height={64} className={styles.thumb} />
      ) : null}
      <div className={styles.photoBody}>
        <div className={styles.photoActions}>
          <input
            ref={input}
            id={id}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className={`visually-hidden ${styles.fileInput}`}
            disabled={saving || full}
            // Not `disabled` while it uploads: that would drop the keyboard's focus.
            aria-disabled={busy || undefined}
            aria-describedby={describedBy || undefined}
            aria-invalid={error ? true : undefined}
            onClick={(event) => {
              if (busy) event.preventDefault();
            }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Emptied, so the same file can be picked again.
              event.target.value = '';
              if (file && !busy) onPick(file);
            }}
          />
          <label
            htmlFor={id}
            className={buttonClassName({ variant: 'outline', size: 'sm' })}
            aria-disabled={saving || full || busy || undefined}
          >
            {src ? t('change') : t('add')}
            <span className="visually-hidden"> — {name}</span>
          </label>
          {src ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={saving || busy}
              onClick={() => {
                removed.current = true;
                onRemove();
              }}
            >
              {t('remove')}
              <span className="visually-hidden"> — {name}</span>
            </Button>
          ) : null}
        </div>
        {/* Always there, so what happens is announced. */}
        <output className={state?.error && !busy ? styles.fieldError : styles.muted}>
          {message}
        </output>
        {error ? (
          <p id={`${id}-error`} className={styles.fieldError}>
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
