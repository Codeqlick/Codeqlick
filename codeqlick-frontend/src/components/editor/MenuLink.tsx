'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  getMenuStateAction,
  setMenuLinkAction,
  type MenuLinkResult,
} from '@/app/[locale]/portal/projects/[id]/site/editor/actions';
import type { AppLocale } from '@/i18n/routing';
import type { SiteMenu } from '@/lib/api/types';
import { siteMenuState } from '@/lib/site-menu';
import styles from './SiteEditor.module.css';

/** How often the state is read again while a build is due, and for how long at most. */
export const POLL_EVERY_MS = 5_000;
export const POLL_FOR_MS = 3 * 60_000;

/** A state read that failed is "unknown", but Next's own redirects (a session that ended) pass. */
function unreadable(error: unknown): null {
  unstable_rethrow(error);
  return null;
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
  onState,
}: {
  locale: AppLocale;
  projectId: string;
  menu: SiteMenu;
  /** The website has its English version (decision 106). */
  english: boolean;
  /** The Menu app's editor address, without a menu id (`…/editar`). */
  menuAppUrl: string;
  busy: boolean;
  /** The link or unlink worked: the editor takes the new state and rebuilds its preview. */
  onChanged: (menu: SiteMenu) => void;
  /** The preview is wanted again (the "reload" link). */
  onReload: () => void;
  /** The state was read again while a build was due. */
  onState: (menu: SiteMenu) => void;
}) {
  const t = useTranslations('SiteEditor.menuLink');
  const selectId = useId();
  const [chosen, setChosen] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [doing, setDoing] = useState<'link' | 'stop' | null>(null);
  const [slow, setSlow] = useState(false);
  const [pending, start] = useTransition();
  const root = useRef<HTMLDivElement>(null);
  const state = siteMenuState(menu);
  const link = menu.link;
  // What is chosen is always one of the menus on offer: after an unlink the list is new.
  const selected = menu.available.some((option) => option.id === chosen)
    ? chosen
    : (menu.available[0]?.id ?? '');

  // The block swaps between "linked" and "choose": keep the keyboard where the person was.
  // Only after the person's own change: a state read by the poll never takes their focus.
  const linkId = link?.id ?? null;
  const ownChange = useRef(false);
  useEffect(() => {
    if (!ownChange.current) return;
    ownChange.current = false;
    root.current?.focus();
  }, [linkId]);

  // While a build is due, read the state again every few seconds, for a bounded time, never in
  // a hidden tab.
  const updating = menu.updating;
  useEffect(() => {
    if (!updating) return;
    const started = Date.now();
    const run = { stopped: false, reading: false };
    const tick = async () => {
      if (run.stopped || document.hidden) return;
      if (Date.now() - started > POLL_FOR_MS) {
        run.stopped = true;
        setSlow(true);
        return;
      }
      // One read at a time: a slow answer is waited for, not stacked on.
      if (run.reading) return;
      setSlow(false);
      run.reading = true;
      const latest = await getMenuStateAction(locale, projectId)
        .catch(unreadable)
        .finally(() => (run.reading = false));
      if (!run.stopped && latest) onState(latest);
    };
    const timer = setInterval(() => void tick(), POLL_EVERY_MS);
    return () => {
      run.stopped = true;
      clearInterval(timer);
    };
  }, [updating, locale, projectId, onState]);

  const change = (menuId: string | null) => {
    setProblem(null);
    setDone(null);
    setDoing(menuId === null ? 'stop' : 'link');
    start(async () => {
      const result = await setMenuLinkAction(locale, projectId, menuId).catch(
        (error: unknown): MenuLinkResult => {
          unstable_rethrow(error);
          return { ok: false, reason: 'unsure' };
        },
      );
      setDoing(null);
      if (result.ok) {
        // Focus moves only when the block is about to swap (the link id changes).
        ownChange.current = (result.menu.link?.id ?? null) !== linkId;
        setDone(t(menuId === null ? 'done.stopped' : 'done.linked'));
        onChanged(result.menu);
      } else if (result.reason === 'unsure') {
        // The answer did not arrive: it may have worked. Look instead of saying it failed.
        const latest = await getMenuStateAction(locale, projectId).catch(unreadable);
        if (!latest) setProblem(t('errors.unchecked'));
        else if ((latest.link?.id ?? null) !== menuId) {
          setProblem(t('errors.failed'));
          onState(latest);
        } else {
          // It was made: take the state like a successful answer, so the preview rebuilds.
          ownChange.current = (latest.link?.id ?? null) !== linkId;
          setDone(t(menuId === null ? 'done.stopped' : 'done.linked'));
          onChanged(latest);
        }
      } else {
        setProblem(t(`errors.${result.reason}`));
      }
    });
  };

  const stop = () => {
    if (window.confirm(t('stopConfirm'))) change(null);
  };

  // One live region says what is happening and then how it stands. A failed or slow update wins
  // over the confirmation of the change, which only shows while the update is due.
  const message = pending
    ? t(doing === 'stop' ? 'stopping' : 'linking')
    : state === 'failed'
      ? t('state.failed')
      : !updating
        ? null
        : slow
          ? t('slow')
          : (done ?? t('updating'));

  return (
    <div className={styles.stack} ref={root} tabIndex={-1} data-testid="menu-link">
      <p className={styles.hint}>{t('hint')}</p>
      {link ? (
        <>
          <p>
            <strong>{link.businessName}</strong>{' '}
            <span className={styles.status} data-state={state}>
              {t(`state.${state ?? 'shown'}`)}
            </span>
          </p>
          {state === 'suspended' ? <p className={styles.warning}>{t('suspendedNote')}</p> : null}
          {state === 'empty' ? <p className={styles.warning}>{t('emptyNote')}</p> : null}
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
              {pending && doing === 'stop' ? t('stopping') : t('stop')}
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
                value={selected}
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
                onClick={() => change(selected)}
                disabled={pending || !selected}
              >
                {pending && doing === 'link' ? t('linking') : t('show')}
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
      {state === 'failed' ? <p className={styles.warning}>{t('failedNote')}</p> : null}
      <output className={styles.hint}>{message}</output>
      {problem ? (
        <p className={styles.error} role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
