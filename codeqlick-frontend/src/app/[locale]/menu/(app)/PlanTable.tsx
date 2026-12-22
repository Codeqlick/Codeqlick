import type { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format';
import { withVat } from '@/lib/maintenance';
import type { MenuPlanOffer } from '@/lib/menu';
import styles from './menu.module.css';

/** Both plans side by side, on the landing and on the plan page (architecture 4.20, 3e). */
export function PlanTable({
  t,
  price,
  limits,
  locale,
}: Pick<MenuPlanOffer, 'price' | 'limits'> & {
  /** Of `Menu.plan`. */
  t: Awaited<ReturnType<typeof getTranslations<'Menu.plan'>>>;
  locale: AppLocale;
}) {
  const currency = price?.currency.toUpperCase() ?? 'EUR';
  const money = (cents: number) => formatMoney(cents, currency, locale);

  return (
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
  );
}
