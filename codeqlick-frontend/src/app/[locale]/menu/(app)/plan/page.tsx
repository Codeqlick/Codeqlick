import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { resolveLocale } from '@/i18n/locale';
import { menuPlanTermsHref } from '@/lib/app-menus';
import { getMenuPlan } from '@/lib/api/menus';
import { env, legalOwner } from '@/lib/env';
import { formatDate, formatMoney } from '@/lib/format';
import { withVat } from '@/lib/maintenance';
import { menuPlanButtons, menuPlanState } from '@/lib/menu-plan';
import { menuBillingAction } from '../../actions';
import appUi from '@/components/layout/AppPage.module.css';
import styles from '../menu.module.css';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ billing?: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Menu.plan' });
  return { title: { absolute: `${t('title')} — Codeqlick` }, robots: { index: false } };
}

/** The caller's Menu plan and its Stripe subscription (architecture 4.20, 3e). */
export default async function MenuPlanPage({ params, searchParams }: PageProps) {
  const locale = resolveLocale((await params).locale);
  setRequestLocale(locale);
  const { billing: notice } = await searchParams;
  const t = await getTranslations({ locale, namespace: 'Menu.plan' });
  const view = await getMenuPlan().catch(() => null);
  const header = { href: '/menu', label: t('back') };

  if (!view) {
    return (
      <div className={styles.stack}>
        <PageHeader back={header} title={t('title')} />
        <Alert tone="error">{t('loadError')}</Alert>
      </div>
    );
  }

  const state = menuPlanState(view);
  const paid = view.plan === 'PAID';
  const justPaid = notice === 'done' && !paid;
  const alreadyOpen = notice === 'open' && !paid;
  const buttons = menuPlanButtons(view, { justPaid, alreadyOpen });
  const end = view.subscription?.currentPeriodEnd;
  const date = end ? formatDate(end, locale) : null;
  const { price, limits } = view;
  const currency = price?.currency.toUpperCase() ?? 'EUR';
  const money = (cents: number) => formatMoney(cents, currency, locale);
  const termsHref = legalOwner ? menuPlanTermsHref(env.SITE_URL, locale) : null;

  return (
    <div className={styles.stack}>
      <PageHeader
        back={header}
        title={
          <>
            {t('title')}{' '}
            <Badge tone={paid ? 'brand' : 'neutral'}>{t(paid ? 'paidPlan' : 'freePlan')}</Badge>
          </>
        }
        lead={t('lead', { menus: limits.PAID.menus, photos: limits.PAID.photos })}
      />

      {notice === 'done' ? <Alert tone="success">{t(paid ? 'doneActive' : 'done')}</Alert> : null}
      {justPaid ? (
        <div>
          <Button href="/menu/plan" variant="outline" size="sm">
            {t('reload')}
          </Button>
        </div>
      ) : null}
      {notice === 'canceled' ? <Alert tone="info">{t('canceled')}</Alert> : null}
      {notice === 'error' ? <Alert tone="error">{t('error')}</Alert> : null}
      {alreadyOpen ? <Alert tone="info">{t('alreadyOpen')}</Alert> : null}

      <section className={appUi.card} aria-labelledby="plan-state">
        <h2 id="plan-state" className={appUi.cardTitle}>
          {t('yours')}
        </h2>
        {state === 'pastDue' || state === 'failed' ? (
          <Alert tone="warning">{t(`states.${state}`)}</Alert>
        ) : (
          <p>
            {state === 'free'
              ? t('states.free')
              : date
                ? t(`states.${state}`, { date })
                : t(`states.${state}NoDate`)}
          </p>
        )}
        {/* Without a price to buy at, and nothing already paid. */}
        {!view.available && !paid ? <p className={styles.muted}>{t('unavailable')}</p> : null}
        {buttons.upgrade || buttons.manage ? (
          <div className={appUi.actions}>
            {buttons.upgrade ? (
              <form action={menuBillingAction}>
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="kind" value="checkout" />
                <SubmitButton pendingLabel={t('opening')}>{t('upgrade')}</SubmitButton>
              </form>
            ) : null}
            {buttons.manage ? (
              <form action={menuBillingAction}>
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="kind" value="portal" />
                <SubmitButton variant="outline" pendingLabel={t('opening')}>
                  {t('manage')}
                </SubmitButton>
              </form>
            ) : null}
          </div>
        ) : null}
        {buttons.upgrade ? (
          <p className={styles.muted}>
            {t.rich('terms', {
              link: (chunks) =>
                termsHref ? (
                  <a href={termsHref} target="_blank" rel="noopener">
                    {chunks}
                  </a>
                ) : (
                  chunks
                ),
            })}
          </p>
        ) : null}
        <p className={styles.muted}>
          {t('downgrade', { menus: limits.FREE.menus, photos: limits.FREE.photos })}
        </p>
      </section>

      <div className={styles.compareWrap}>
        <table className={styles.compare}>
          <caption>{t('compare')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('feature')}</th>
              <th scope="col">{t('freePlan')}</th>
              <th scope="col">{t('paidPlan')}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{t('menus')}</th>
              <td>{limits.FREE.menus}</td>
              <td>{limits.PAID.menus}</td>
            </tr>
            <tr>
              <th scope="row">{t('photos')}</th>
              <td>{limits.FREE.photos}</td>
              <td>{limits.PAID.photos}</td>
            </tr>
            <tr>
              <th scope="row">{t('badge')}</th>
              <td>{t(limits.FREE.showBadge ? 'yes' : 'no')}</td>
              <td>{t(limits.PAID.showBadge ? 'yes' : 'no')}</td>
            </tr>
            {price ? (
              <tr>
                <th scope="row">{t('price')}</th>
                <td>{money(0)}</td>
                <td>
                  {t('monthly', { price: money(price.amountCents) })}
                  <span className={styles.compareNote}>
                    {t('withVat', {
                      total: money(withVat(price.amountCents, price.vatPercent)),
                      vat: price.vatPercent,
                    })}
                  </span>
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
