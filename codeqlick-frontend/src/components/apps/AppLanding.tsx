import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { Faq, type Question } from '@/components/products/Faq';
import { JsonLd } from '@/components/seo/JsonLd';
import type { AppLocale } from '@/i18n/routing';
import styles from './AppLanding.module.css';

export type AppName = 'menu' | 'citas' | 'meetings';
type Point = { title: string; text: string };

/**
 * What a signed-out visitor reads under an app's header and picture (architecture 6.2, slice 3):
 * how it works in three steps, who uses it, what `children` adds (Menu's plans) and the
 * questions. The questions are one array: the same text is shown and written into the `FAQPage`
 * data. `paidNote` adds Menu's sentence about the paid plan to the first answer, only while the
 * offer says it can be bought.
 */
export async function AppLanding({
  app,
  locale,
  paidNote,
  children,
}: {
  app: AppName;
  locale: AppLocale;
  paidNote?: boolean;
  children?: ReactNode;
}) {
  const [t, tc] = await Promise.all([
    getTranslations({ locale, namespace: `AppPages.${app}` }),
    getTranslations({ locale, namespace: 'AppPages' }),
  ]);
  const steps = t.raw('steps') as Point[];
  const examples = t.raw('examples') as Point[];
  const faq = (t.raw('faq') as Question[]).map((item, index) =>
    index === 0 && paidNote
      ? { ...item, a: `${item.a} ${(t.raw('faqPaid') as string | undefined) ?? ''}`.trim() }
      : item,
  );

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: faq.map((item) => ({
            '@type': 'Question',
            name: item.q,
            acceptedAnswer: { '@type': 'Answer', text: item.a },
          })),
        }}
      />
      <section aria-labelledby="steps" className={styles.section}>
        <h2 id="steps" className={styles.title}>
          {tc('stepsTitle')}
        </h2>
        <ol className={styles.steps}>
          {steps.map((step, index) => (
            <li key={step.title} className={styles.step}>
              <span className={styles.num} aria-hidden="true">
                {index + 1}
              </span>
              <h3 className={styles.stepTitle}>{step.title}</h3>
              <p className={styles.text}>{step.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="examples" className={styles.section}>
        <h2 id="examples" className={styles.title}>
          {tc('examplesTitle')}
        </h2>
        <ul className={styles.examples}>
          {examples.map((example) => (
            <li key={example.title} className={styles.example}>
              <h3 className={styles.stepTitle}>{example.title}</h3>
              <p className={styles.text}>{example.text}</p>
            </li>
          ))}
        </ul>
      </section>

      {children}

      <section aria-labelledby="faq" className={styles.section}>
        <h2 id="faq" className={styles.title}>
          {tc('faqTitle')}
        </h2>
        <Faq items={faq} />
      </section>
    </>
  );
}
