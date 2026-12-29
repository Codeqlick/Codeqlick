import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/Badge';
import type { SurfaceCt as Ct } from '@/lib/api/cloud';
import appUi from '@/components/layout/AppPage.module.css';
import styles from '@/app/[locale]/cloud/cloud.module.css';
import ct from './SurfaceCt.module.css';

/** Names shown before the rest fold into "Show the other n". */
const VISIBLE = 20;

/** The change line of new subdomains: the names, then how many were left out. */
export function SubdomainsChange({ added, more }: { added: string[]; more: number }) {
  const t = useTranslations('Cloud.surface');
  return (
    <>
      <p className={styles.rowTitle}>
        {t('changes.subdomains')} <span className={styles.mono}>{added.join(' · ')}</span>
      </p>
      {more > 0 ? <p className={styles.small}>{t('more', { count: more })}</p> : null}
    </>
  );
}

/** The scan's names from the certificate logs, or why there are none. `snapshotCt` is absent in old scans. */
export function SurfaceCtSection({
  domain,
  snapshotCt,
  added,
}: {
  domain: string;
  snapshotCt: Ct | undefined;
  /** Names the scan reported as new (at most the first 10). */
  added: string[];
}) {
  const t = useTranslations('Cloud.surface.ct');
  const names = snapshotCt?.error ? null : (snapshotCt?.names ?? null);
  const fresh = new Set(added);

  let body;
  if (!snapshotCt) body = <p className={styles.muted}>{t('notRead')}</p>;
  else if (snapshotCt.error === 'too_many') body = <p className={styles.muted}>{t('tooMany')}</p>;
  else if (snapshotCt.error === 'unavailable' || names === null) {
    body = <p className={styles.muted}>{t('unavailable')}</p>;
  } else if (names.length === 0) body = <p className={styles.muted}>{t('none')}</p>;
  else {
    const shown = names.slice(0, VISIBLE);
    const rest = names.slice(VISIBLE);
    const item = (name: string) => (
      <li key={name} className={ct.item}>
        <span className={styles.mono}>{name}</span>
        {fresh.has(name) ? <Badge tone="warning">{t('new')}</Badge> : null}
      </li>
    );
    body = (
      <>
        <p className={styles.small}>{t('count', { count: names.length })}</p>
        <ul className={ct.names} aria-label={t('listLabel')}>
          {shown.map(item)}
        </ul>
        {rest.length > 0 ? (
          <details className={ct.more}>
            <summary>{t('showRest', { count: rest.length })}</summary>
            <ul className={ct.names} aria-label={t('listLabel')}>
              {rest.map(item)}
            </ul>
          </details>
        ) : null}
      </>
    );
  }

  return (
    <section className={appUi.card} aria-labelledby="surface-ct">
      <h2 id="surface-ct" className={appUi.cardTitle}>
        {t('title')}
      </h2>
      <p className={styles.small}>{t('scope', { domain })}</p>
      {body}
    </section>
  );
}
