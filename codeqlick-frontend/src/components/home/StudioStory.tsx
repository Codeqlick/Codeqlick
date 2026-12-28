import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { STACK } from '@/lib/site';
import home from '@/app/[locale]/(site)/page.module.css';

const STEPS = ['discovery', 'design', 'development', 'qa', 'launch', 'support'] as const;
const VALUES = ['endToEnd', 'quality', 'transparent', 'modern'] as const;

/** How the studio works, why to choose it and what it builds with, on the services page. */
export async function StudioStory({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'Home' });
  return (
    <>
      <section id="process" className={`wrap ${home.section}`} aria-labelledby="process-title">
        <div className={home.intro}>
          <p className="eyebrow">{t('process.eyebrow')}</p>
          <h2 id="process-title" className={home.title}>
            {t('process.title')}
          </h2>
          <p className={home.lead}>{t('process.lead')}</p>
        </div>
        <ol className={home.steps}>
          {STEPS.map((key, index) => (
            <li key={key} className={home.step}>
              <span className={home.stepNumber} aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              <h3 className={home.stepTitle}>{t(`process.steps.${key}.title`)}</h3>
              <p className={home.stepBody}>{t(`process.steps.${key}.body`)}</p>
            </li>
          ))}
        </ol>
      </section>

      <section id="why" className={home.dark} aria-labelledby="why-title">
        <div className={`wrap ${home.why}`}>
          <div className={home.whyIntro}>
            <p className={`eyebrow ${home.eyebrowOnDark}`}>{t('why.eyebrow')}</p>
            <h2 id="why-title" className={home.title}>
              {t('why.title')}
            </h2>
            <p className={home.leadOnDark}>{t('why.lead')}</p>
          </div>
          <ul className={home.values}>
            {VALUES.map((key) => (
              <li key={key} className={home.value}>
                <h3 className={home.valueTitle}>{t(`why.values.${key}.title`)}</h3>
                <p>{t(`why.values.${key}.body`)}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className={`wrap ${home.stack}`} aria-labelledby="stack-title">
        <h2 id="stack-title" className={home.stackLabel}>
          {t('stack.eyebrow')}
        </h2>
        <ul className={home.pills} aria-label={t('stack.label')}>
          {STACK.map((name) => (
            <li key={name} className={home.pill}>
              {name}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
