import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from '@/components/products/ExampleFrame';
import pictures from '@/components/products/pictures.module.css';
import { initials } from '@/lib/avatar';
import type { AppLocale } from '@/i18n/routing';
import styles from './AppPictures.module.css';

/**
 * Meetings's picture (architecture 6.2, slice 3): a call as the room draws it, with its title, the
 * number of people and the waiting room, someone knocking, four tiles (the viewer, a muted person
 * and someone sharing their screen) and the dock's buttons. The words are the room's own
 * (`Meetings.room`).
 */
export async function MeetingsPicture({ locale, host }: { locale: AppLocale; host: string }) {
  const [t, tr, tpic] = await Promise.all([
    getTranslations({ locale, namespace: 'AppPages.meetings' }),
    getTranslations({ locale, namespace: 'Meetings.room' }),
    getTranslations({ locale, namespace: 'Products.pic' }),
  ]);
  const people = t.raw('pic.people') as string[];
  return (
    <figure className={styles.figure}>
      <div className={styles.stage}>
        <ExampleFrame scope={host} crumb={`${locale}/${t('pic.code')}`} example={tpic('example')}>
          <div className={styles.call}>
            <div className={styles.callBar}>
              <div>
                <p className={styles.callTitle}>{t('pic.room')}</p>
                <p className={pictures.small}>
                  {tr('people', { count: people.length })} · {tr('lobbyOn')}
                </p>
              </div>
              <span className={pictures.button}>{tr('copyLink')}</span>
            </div>
            <div className={styles.knock}>
              <span>{tr('knocking', { name: t('pic.knock') })}</span>
              <span className={styles.knockActions}>
                <span className={`${pictures.button} ${pictures.hot}`}>{tr('admit')}</span>
                <span className={pictures.button}>{tr('decline')}</span>
              </span>
            </div>
            <div className={styles.grid}>
              {people.map((name, index) => (
                <div key={name} className={styles.tile}>
                  {index === 3 ? (
                    <span className={styles.sharedScreen}>
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    <span className={styles.avatar}>{initials(name)}</span>
                  )}
                  <span className={styles.caption}>
                    <span>{index === 0 ? `${name} (${tr('you')})` : name}</span>
                    {index === 2 ? <span className={styles.mark}>{tr('muted')}</span> : null}
                    {index === 3 ? (
                      <span className={styles.mark}>{tr('sharingScreen')}</span>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
            <div className={styles.dock}>
              <span className={pictures.button}>{tr('mute')}</span>
              <span className={pictures.button}>{tr('cameraOff')}</span>
              <span className={pictures.button}>{tr('share')}</span>
              <span className={pictures.button}>{tr('chat')}</span>
              <span className={pictures.button}>{tr('peopleTitle')}</span>
              <span className={`${pictures.button} ${styles.leave}`}>{tr('leave')}</span>
            </div>
          </div>
        </ExampleFrame>
      </div>
      <figcaption className="visually-hidden">{t('picture')}</figcaption>
    </figure>
  );
}
