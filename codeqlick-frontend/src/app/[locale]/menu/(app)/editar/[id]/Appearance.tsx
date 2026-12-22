'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { Input } from '@/components/ui/Field';
import { accentProblem, MENU_ACCENT_CONTRAST, MENU_DEFAULT_ACCENT, menuAccent } from '@/lib/menu';
import { contrast } from '@/lib/contrast';
import type { PhotoState } from './ItemPhoto';
import styles from './editor.module.css';

type AppearanceProps = {
  /** Where the logo is shown from; null for a menu without one. */
  logoSrc: string | null;
  logoState: PhotoState | undefined;
  /** What the colour field holds: empty for the default colour. */
  colour: string;
  /** The menu is being saved. */
  saving: boolean;
  /** What the last save refused. */
  logoError?: string;
  colourError?: string;
  onPickLogo: (file: File) => void;
  onRemoveLogo: () => void;
  onColour: (value: string) => void;
};

/** Two decimals, never rounded up: 4.499 must not read as the 4.5 it misses. */
const shownRatio = (ratio: number, locale: string) =>
  (Math.floor(ratio * 100) / 100).toLocaleString(locale, { maximumFractionDigits: 2 });

/**
 * The editor's "Appearance" card (architecture 4.20, 3b): one logo and one accent colour. The logo
 * is sent as soon as it is picked and "Save" publishes it; a colour that is hard to read on white
 * says why, with its contrast ratio.
 */
export function Appearance({
  logoSrc,
  logoState,
  colour,
  saving,
  logoError,
  colourError,
  onPickLogo,
  onRemoveLogo,
  onColour,
}: AppearanceProps) {
  const t = useTranslations('Menu.editor.appearance');
  const tl = useTranslations('Menu.editor.logo');
  const ti = useTranslations('Menu.editor.issues');
  const locale = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const removed = useRef(false);
  // A half-typed colour is not a mistake yet: its format is said on leaving the field.
  const [left, setLeft] = useState(false);
  const busy = Boolean(logoState?.busy);
  const logoMessage = busy
    ? tl('uploading')
    : (logoState?.error ?? (logoState?.note ? tl(logoState.note) : undefined));

  const value = colour.trim();
  const problem = value ? accentProblem(value) : null;
  const ratio = value ? contrast(value, '#ffffff') : null;
  const typing = /^#[0-9a-f]{0,6}$/i.test(value) && !left;
  const fieldError =
    problem?.kind === 'contrast'
      ? ti('darkerColour')
      : problem?.kind === 'format' && !typing
        ? t('colourFormat')
        : colourError;

  // "Remove logo" goes away with the logo: the keyboard stays on the control.
  useEffect(() => {
    if (!logoSrc && removed.current) {
      removed.current = false;
      input.current?.focus();
    }
  }, [logoSrc]);

  return (
    <section className={styles.card} aria-labelledby="menu-appearance">
      <h2 id="menu-appearance" className={styles.cardTitle}>
        {t('title')}
      </h2>
      <p className={styles.muted}>{t('lead')}</p>

      <div className={styles.photoRow}>
        {logoSrc ? (
          // On white, as the page shows it: nothing for next/image to resize.
          // oxlint-disable-next-line nextjs/no-img-element
          <img src={logoSrc} alt={tl('alt')} width={160} height={64} className={styles.logoThumb} />
        ) : null}
        <div className={styles.photoBody}>
          <div className={styles.photoActions}>
            <input
              ref={input}
              id="menu-logo"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className={`visually-hidden ${styles.fileInput}`}
              disabled={saving}
              // Not `disabled` while it uploads: that would drop the keyboard's focus.
              aria-disabled={busy || undefined}
              aria-describedby={logoError ? 'menu-logo-hint menu-logo-error' : 'menu-logo-hint'}
              aria-invalid={logoError ? true : undefined}
              onClick={(event) => {
                if (busy) event.preventDefault();
              }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                // Emptied, so the same file can be picked again.
                event.target.value = '';
                if (file && !busy) onPickLogo(file);
              }}
            />
            <label
              htmlFor="menu-logo"
              className={buttonClassName({ variant: 'outline', size: 'sm' })}
              aria-disabled={saving || busy || undefined}
            >
              {logoSrc ? tl('change') : tl('add')}
            </label>
            {logoSrc ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={saving || busy}
                onClick={() => {
                  removed.current = true;
                  onRemoveLogo();
                }}
              >
                {tl('remove')}
              </Button>
            ) : null}
          </div>
          <p id="menu-logo-hint" className={styles.muted}>
            {tl('hint')}
          </p>
          {/* Always there, so what happens is announced. */}
          <output className={logoState?.error && !busy ? styles.fieldError : styles.muted}>
            {logoMessage}
          </output>
          {logoError ? (
            <p id="menu-logo-error" className={styles.fieldError}>
              {logoError}
            </p>
          ) : null}
        </div>
      </div>

      <div className={styles.colourRow}>
        <input
          type="color"
          className={styles.colourPicker}
          aria-label={t('picker')}
          value={menuAccent(value) ?? MENU_DEFAULT_ACCENT}
          onChange={(event) => onColour(event.target.value)}
        />
        <Input
          id="menu-accent"
          className={styles.grow}
          label={t('colour')}
          hint={t('colourHint')}
          value={colour}
          maxLength={7}
          mono
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          error={fieldError}
          onBlur={() => setLeft(true)}
          onChange={(event) => {
            setLeft(false);
            onColour(event.target.value);
          }}
        />
      </div>
      {/* Always there, so the ratio is announced as the colour changes. */}
      <output className={problem?.kind === 'contrast' ? styles.fieldError : styles.muted}>
        {ratio === null
          ? null
          : t(ratio < MENU_ACCENT_CONTRAST ? 'contrastLow' : 'contrastOk', {
              ratio: shownRatio(ratio, locale),
            })}
      </output>
      {colour ? (
        <div>
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => {
              onColour('');
              // This button goes away with the colour: the keyboard moves to the field.
              document.getElementById('menu-accent')?.focus();
            }}
          >
            {t('useDefault')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
