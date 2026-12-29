import { PageHeader } from '@/components/ui/PageHeader';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { CLOUD_PRO_TERMS_ANCHOR } from '@/content/legal/anchors';
import { resolveLocale } from '@/i18n/locale';
import { Link } from '@/i18n/navigation';
import { getCloudBilling, getCloudTeam } from '@/lib/api/cloud';
import { isApiError } from '@/lib/api/errors';
import { formatWhen } from '@/lib/cloud';
import { billingAction } from '../../../../actions';
import { PlanTable } from '../../../../PlanTable';
import appUi from '@/components/layout/AppPage.module.css';
import styles from '../../../../cloud.module.css';

type PageProps = {
  params: Promise<{ locale: string; team: string }>;
  searchParams: Promise<{ billing?: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cloud.plan' });
  return { title: t('title') };
}

/** A team's plan and its PRO subscription (architecture 4.13 "Plans and billing"). */
export default async function CloudPlanPage({ params, searchParams }: PageProps) {
  const { locale: raw, team: slug } = await params;
  const locale = resolveLocale(raw);
  setRequestLocale(locale);
  const { billing: notice } = await searchParams;
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tPlan = await getTranslations({ locale, namespace: 'Cloud.plan' });
  let data;
  try {
    data = await Promise.all([getCloudTeam(slug), getCloudBilling(slug)]);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }
  const [team, billing] = data;
  const owner = team.role === 'OWNER';
  const price = billing.price
    ? new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: billing.price.currency.toUpperCase(),
      }).format(billing.price.amount / 100)
    : null;
  const sub = billing.subscription;
  // Also a team back on FREE with a subscription not over (unpaid): paid or cancelled in Stripe.
  const manage =
    billing.plan === 'PRO' ||
    (sub !== null && !['canceled', 'incomplete', 'incomplete_expired'].includes(sub.status));

  return (
    <div className={styles.landing}>
      <PageHeader
        back={{ href: `/cloud/console/${team.slug}`, label: team.name }}
        title={
          <>
            {t('plan.title')}{' '}
            <Badge tone={billing.plan === 'PRO' ? 'brand' : 'neutral'}>{billing.plan}</Badge>
          </>
        }
        lead={t('plan.lead')}
      />

      {notice === 'done' ? <Alert tone="success">{t('plan.done')}</Alert> : null}
      {notice === 'canceled' ? <Alert tone="info">{t('plan.canceled')}</Alert> : null}
      {notice === 'error' ? <Alert tone="error">{t('plan.error')}</Alert> : null}

      <section className={`${appUi.card} ${styles.narrow}`} aria-labelledby="sub-title">
        <h2 id="sub-title" className={appUi.cardTitle}>
          {billing.plan === 'PRO' ? t('plan.proTitle') : t('plan.freeTitle')}
        </h2>
        {price ? <p>{t('plan.price', { price, vat: billing.price!.vatPercent })}</p> : null}
        {sub ? (
          <p className={styles.small}>
            {t(
              `plan.status.${sub.status === 'active' || sub.status === 'trialing' || sub.status === 'past_due' || sub.status === 'canceled' ? sub.status : 'other'}`,
            )}
            {sub.currentPeriodEnd && sub.status !== 'canceled'
              ? ` · ${t(sub.cancelAtPeriodEnd ? 'plan.endsOn' : 'plan.renewsOn', {
                  date: formatWhen(sub.currentPeriodEnd, locale),
                })}`
              : ''}
          </p>
        ) : null}
        {!billing.available && !manage ? (
          <p className={styles.muted}>{t('plan.unavailable')}</p>
        ) : owner ? (
          <form action={billingAction} className={appUi.actions}>
            <input type="hidden" name="locale" value={locale} />
            <input type="hidden" name="team" value={team.slug} />
            {!manage ? (
              <>
                <input type="hidden" name="kind" value="checkout" />
                <SubmitButton pendingLabel={t('plan.opening')}>{t('plan.upgrade')}</SubmitButton>
              </>
            ) : (
              <>
                <input type="hidden" name="kind" value="portal" />
                <SubmitButton variant="outline" pendingLabel={t('plan.opening')}>
                  {t('plan.manage')}
                </SubmitButton>
              </>
            )}
          </form>
        ) : (
          <p className={styles.small}>{t('plan.ownersOnly')}</p>
        )}
        {billing.available && owner && !manage ? (
          <p className={styles.small}>
            {t.rich('plan.terms', {
              link: (chunks) => (
                <Link
                  href={`/cloud/terms-of-use#${CLOUD_PRO_TERMS_ANCHOR[locale === 'es' ? 'es' : 'en']}`}
                  target="_blank"
                >
                  {chunks}
                </Link>
              ),
            })}
          </p>
        ) : null}
        <p className={styles.small}>{t('plan.downgrade')}</p>
      </section>

      <PlanTable t={tPlan} limits={billing.limits} locale={locale} />
    </div>
  );
}
