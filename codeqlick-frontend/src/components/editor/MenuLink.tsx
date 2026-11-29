'use client';

import { useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { setMenuLinkAction } from '@/app/[locale]/portal/projects/[id]/site/editor/actions';
import type { AppLocale } from '@/i18n/routing';
import type { SiteMenu } from '@/lib/api/types';
import styles from './SiteEditor.module.css';

/** What the linked menu is doing, for the label next to its name. */
export function menuLinkState(
  menu: Pick<SiteMenu, 'link' | 'published' | 'updating'>,
): 'suspended' | 'paused' | 'updating' | 'shown' | null {
  const { link } = menu;
  if (!link) return null;
  if (link.suspended) return 'suspended';
  if (!link.enabled) return 'paused';
  return menu.updating || !menu.published ? 'updating' : 'shown';
}

/**
 * The "Carta" part of the website editor once the menu lives in the Menu app (architecture 4.20,
 * part 2b): the linked menu and its state with ways to edit it, stop showing it and reload the
 * preview; or the account's menus to choose from and a way to create one.
 */
export function MenuLinkBlock({
  locale,
  projectId,
  menu,
  english,
  menuAppUrl,
  busy,
  onChanged,
  onReload,
}: {
  locale: AppLocale;
  projectId: string;
  menu: SiteMenu;
  /** The website has its English version (decision 106). */
  english: boolean;
  /** The Menu app's editor address, without a menu id (`…/editar`). */
  menuAppUrl: string;
  busy: boolean;
  /** The link or unlink worked: the editor loads the site's new state and its preview. */
  onChanged: () => void;
  onReload: () => void;
}) {
  const t = useTranslations('SiteEditor.menuLink');
  const selectId = useId();
  const [chosen, setChosen] = useState(menu.available[0]?.id ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const state = menuLinkState(menu);
  const link = menu.link;

  const change = (menuId: string | null) => {
    setProblem(null);
    start(async () => {
      const result = await setMenuLinkAction(locale, projectId, menuId);
      if (result.ok) onChanged();
      else setProblem(t(`errors.${result.reason}`));
    });
  };

  const stop = () => {
    if (window.confirm(t('stopConfirm'))) change(null);
  };

  return (
    <div className={styles.stack}>
      <p className={styles.hint}>{t('hint')}</p>
      {link ? (
        <>
          <p>
            <strong>{link.businessName}</strong>{' '}
            <span className={styles.status} data-state={state}>
              {t(`state.${state ?? 'shown'}`)}
            </span>
          </p>
          {state === 'updating' ? <output className={styles.hint}>{t('updating')}</output> : null}
          {state === 'suspended' ? <p className={styles.warning}>{t('suspendedNote')}</p> : null}
          {english && !link.hasEnglish ? <p className={styles.hint}>{t('noEnglish')}</p> : null}
          <p className={styles.links}>
            <a
              className={styles.small}
              href={`${menuAppUrl}/${link.id}`}
              target="_blank"
              rel="noopener"
            >
              {t('edit')}
              <span className="visually-hidden"> {t('newTab')}</span>
            </a>
            <button type="button" className={styles.small} onClick={onReload} disabled={busy}>
              {t('reload')}
            </button>
            <button type="button" className={styles.small} onClick={stop} disabled={pending}>
              {t('stop')}
            </button>
          </p>
        </>
      ) : (
        <>
          {menu.available.length > 0 ? (
            <div className={styles.field}>
              <label className={styles.label} htmlFor={selectId}>
                {t('choose')}
              </label>
              <select
                id={selectId}
                className={styles.input}
                value={chosen}
                onChange={(event) => setChosen(event.target.value)}
              >
                {menu.available.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.businessName} ({option.slug})
                  </option>
                ))}
              </select>
              <p className={styles.hint}>{t('chooseHint')}</p>
              <button
                type="button"
                className={styles.small}
                onClick={() => change(chosen)}
                disabled={pending || !chosen}
              >
                {pending ? t('linking') : t('show')}
              </button>
            </div>
          ) : (
            <p className={styles.hint}>{t('none')}</p>
          )}
          <p className={styles.links}>
            <a className={styles.small} href={`${menuAppUrl}/nueva`} target="_blank" rel="noopener">
              {t('create')}
              <span className="visually-hidden"> {t('newTab')}</span>
            </a>
            <button type="button" className={styles.small} onClick={() => window.location.reload()}>
              {t('refresh')}
            </button>
          </p>
        </>
      )}
      {problem ? (
        <p className={styles.error} role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
