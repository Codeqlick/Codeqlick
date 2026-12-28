import { PageHeader } from '@/components/ui/PageHeader';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { CLOUD_PRO_TERMS_ANCHOR } from '@/content/legal/anchors';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getPublicCloudPlan } from '@/lib/api/cloud';
import { getCurrentUser } from '@/lib/auth/session';
import { cloudDocsUrl } from '@/lib/cloud-docs-url';
import { env } from '@/lib/env';
import appUi from '@/components/layout/AppPage.module.css';
import { PlanTable, type PlanRow } from './PlanTable';
import styles from './cloud.module.css';

type PageProps = { params: Promise<{ locale: string }> };

type Feature = { title: string; body: string };

/** The limits that decide a plan; the plan page and the documentation have them all. */
const ROWS: readonly PlanRow[] = [
  'projectsPerTeam',
  'storageBytesPerTeam',
  'membersPerTeam',
  'domainsPerProject',
  'buildsPerMonth',
  'databasesPerProject',
  'databaseBytes',
  'bucketsPerProject',
  'bucketBytes',
  'formSubmissionsPerMonth',
  'monitorsPerTeam',
  'analyticsEventsPerMonth',
];

/** cloud.codeqlick.com: what Codeqlick Cloud does, both plans and the way in. */
export default async function CloudLandingPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tPlan = await getTranslations({ locale, namespace: 'Cloud.plan' });
  const [user, offer] = await Promise.all([getCurrentUser(), getPublicCloudPlan()]);
  const plan = t.raw('landing.plan') as string[];
  const groups = [
    { id: 'publish', items: t.raw('landing.publish') as Feature[] },
    { id: 'services', items: t.raw('landing.services') as Feature[] },
  ] as const;

  return (
    <div className={styles.landing}>
      <section className={appUi.split}>
        <PageHeader
          variant="hero"
          eyebrow={t('landing.eyebrow')}
          title={t('landing.title')}
          lead={t('landing.lead')}
          actions={
            <>
              {user ? (
                <Button href="/cloud/console">{t('landing.start')}</Button>
              ) : (
                <Button href={`/register?next=/${locale}/cloud/console`}>
                  {t('landing.createAccount')}
                </Button>
              )}
              <Button href={cloudDocsUrl(locale)} variant="outline">
                {t('landing.docs')}
              </Button>
            </>
          }
        />
        <div className={appUi.card}>
          <h2 className={appUi.cardTitle}>{t('landing.planTitle')}</h2>
          <ul className={styles.checks}>
            {plan.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="how-title">
        <h2 id="how-title" className={appUi.sectionTitle}>
          {t('landing.howTitle')}
        </h2>
        <pre className={styles.terminal}>
          <span className={styles.prompt}>$ </span>npx @codeqlick/cli login{'\n'}
          <span className={styles.prompt}>$ </span>npx @codeqlick/cli init{'\n'}
          <span className={styles.prompt}>$ </span>npx @codeqlick/cli deploy dist --prod{'\n'}
          <span className={styles.comment}>✓ https://my-site.{env.CLOUD_HOSTING_DOMAIN}</span>
        </pre>
        <p className={`${styles.small} ${styles.spaced}`}>{t('landing.howGit')}</p>
      </section>

      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`${group.id}-title`}>
          <h2 id={`${group.id}-title`} className={appUi.sectionTitle}>
            {t(`landing.${group.id}Title`)}
          </h2>
          <ul className={styles.features}>
            {group.items.map((feature) => (
              <li key={feature.title} className={appUi.card}>
                <h3 className={appUi.cardTitle}>{feature.title}</h3>
                <p className={styles.muted}>{feature.body}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {offer ? (
        <section aria-labelledby="plans-title">
          <h2 id="plans-title" className={appUi.sectionTitle}>
            {t('landing.plansTitle')}
          </h2>
          <p className={styles.muted}>{t('landing.plansLead')}</p>
          <div className={styles.spaced}>
            <PlanTable
              t={tPlan}
              limits={offer.limits}
              price={offer.price}
              rows={ROWS}
              locale={locale}
            />
          </div>
          <p className={`${styles.small} ${styles.spaced}`}>
            <Link href={`/cloud/terms-of-use#${CLOUD_PRO_TERMS_ANCHOR[locale]}`}>
              {t('landing.plansTerms')}
            </Link>
          </p>
        </section>
      ) : null}
    </div>
  );
}
