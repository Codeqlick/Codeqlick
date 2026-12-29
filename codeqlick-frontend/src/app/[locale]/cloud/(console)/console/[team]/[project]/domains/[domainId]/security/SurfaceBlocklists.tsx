import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/Badge';
import type { SurfaceBlocklists, SurfacePage } from '@/lib/api/cloud';
import { signaturePhrase } from '@/lib/surface';
import appUi from '@/components/layout/AppPage.module.css';
import styles from '@/app/[locale]/cloud/cloud.module.css';
import list from './SurfaceBlocklists.module.css';

const RESOLVERS = ['cloudflare', 'quad9'] as const;

/** The change line of new external script hosts, with the hint to check them. */
export function ScriptsChange({ added, more }: { added: string[]; more: number }) {
  const t = useTranslations('Cloud.surface');
  return (
    <>
      <p className={styles.rowTitle}>
        {t('changes.scripts')} <span className={styles.mono}>{added.join(' · ')}</span>
      </p>
      {more > 0 ? <p className={styles.small}>{t('more', { count: more })}</p> : null}
      <p className={styles.small}>{t('changes.scriptsHint')}</p>
    </>
  );
}

/** The change line of defacement phrases, each in the language's quotes. */
export function DefacementChange({ phrases }: { phrases: string[] }) {
  const t = useTranslations('Cloud.surface.changes');
  return (
    <p className={styles.rowTitle}>
      {t('defacement', { phrases: phrases.map((text) => t('quoted', { text })).join(', ') })}
    </p>
  );
}

/** What the threat-filtering resolvers said about the domain. `blocklists` is absent in old scans. */
export function SurfaceBlocklistsSection({
  blocklists,
}: {
  blocklists: SurfaceBlocklists | undefined;
}) {
  const t = useTranslations('Cloud.surface.blocklists');
  return (
    <section className={appUi.card} aria-labelledby="surface-blocklists">
      <h2 id="surface-blocklists" className={appUi.cardTitle}>
        {t('title')}
      </h2>
      <p className={styles.small}>{t('intro')}</p>
      {blocklists ? (
        <ul className={list.items} aria-label={t('listLabel')}>
          {RESOLVERS.map((resolver) => {
            const state = blocklists[resolver];
            return (
              <li key={resolver} className={list.item}>
                <span className={styles.mono}>{t(resolver)}</span>
                {state === 'listed' ? (
                  <Badge tone="danger">{t('listed')}</Badge>
                ) : state === 'clear' ? (
                  <Badge tone="success">{t('clear')}</Badge>
                ) : (
                  <Badge tone="neutral">{t('unknown')}</Badge>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.muted}>{t('notRead')}</p>
      )}
    </section>
  );
}

/** The homepage the scan read: title, scripts from other domains and defacement phrases. */
export function SurfaceHomepageSection({
  page,
  added,
}: {
  page: SurfacePage | null | undefined;
  /** Script hosts the scan reported as new (at most the first 10). */
  added: string[];
}) {
  const t = useTranslations('Cloud.surface.homepage');
  const fresh = new Set(added);
  return (
    <section className={appUi.card} aria-labelledby="surface-homepage">
      <h2 id="surface-homepage" className={appUi.cardTitle}>
        {t('title')}
      </h2>
      <p className={styles.small}>{t('intro')}</p>
      {page ? (
        <dl className={list.facts}>
          <div>
            <dt>{t('pageTitle')}</dt>
            <dd>{page.title ?? <span className={styles.muted}>{t('noTitle')}</span>}</dd>
          </div>
          <div>
            <dt>{t('scriptsTitle')}</dt>
            <dd>
              {page.scripts.length === 0 ? (
                <span className={styles.muted}>{t('noScripts')}</span>
              ) : (
                <ul className={list.items} aria-label={t('scriptsLabel')}>
                  {page.scripts.map((host) => (
                    <li key={host} className={list.item}>
                      <span className={styles.mono}>{host}</span>
                      {fresh.has(host) ? <Badge tone="warning">{t('new')}</Badge> : null}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
          <div>
            <dt>{t('signsTitle')}</dt>
            <dd>
              {page.signatures.length === 0 ? (
                <span className={styles.muted}>{t('noSigns')}</span>
              ) : (
                <ul className={list.items} aria-label={t('signsLabel')}>
                  {page.signatures.map((id) => (
                    <li key={id} className={list.item}>
                      <span className={styles.mono}>{signaturePhrase(id)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        </dl>
      ) : (
        <p className={styles.muted}>{t('notRead')}</p>
      )}
    </section>
  );
}
