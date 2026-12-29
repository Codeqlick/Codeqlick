import { getTranslations } from 'next-intl/server';
import { ExampleFrame } from './ExampleFrame';
import styles from './pictures.module.css';
import { projectTabs } from './tabs';
import type { PictureProps } from './types';

/** The project's Forms tab: the HTML to paste, beside the submission that arrives. */
export async function FormsPicture({ locale, compact }: PictureProps) {
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const tp = await getTranslations({ locale, namespace: 'Products' });
  return (
    <ExampleFrame
      crumb={t('project.tabs.forms')}
      example={tp('pic.example')}
      tabs={projectTabs(t, 'forms')}
      compact={compact}
    >
      <div className={compact ? undefined : styles.split}>
        {compact ? null : (
          <div className={styles.card}>
            <p className={styles.title}>
              <span>Contact</span>
              <span className={`${styles.badge} ${styles.ok}`}>{t('forms.on')}</span>
            </p>
            <p className={styles.small}>{t('forms.snippet')}</p>
            <pre className={styles.code}>
              <span className={styles.tag}>&lt;form</span>{' '}
              <span className={styles.attr}>action</span>=
              <span className={styles.str}>&quot;…/forms/cqf_…&quot;</span>{' '}
              <span className={styles.attr}>method</span>=
              <span className={styles.str}>&quot;POST&quot;</span>
              <span className={styles.tag}>&gt;</span>
              {'\n  '}
              <span className={styles.tag}>&lt;input</span>{' '}
              <span className={styles.attr}>name</span>=
              <span className={styles.str}>&quot;email&quot;</span>{' '}
              <span className={styles.attr}>required</span>
              <span className={styles.tag}>&gt;</span>
              {'\n  '}
              <span className={styles.tag}>&lt;textarea</span>{' '}
              <span className={styles.attr}>name</span>=
              <span className={styles.str}>&quot;message&quot;</span>
              <span className={styles.tag}>&gt;&lt;/textarea&gt;</span>
              {'\n  '}
              <span className={styles.tag}>&lt;button&gt;</span>
              {'\n'}
              <span className={styles.tag}>&lt;/form&gt;</span>
            </pre>
          </div>
        )}
        <div className={styles.col}>
          <div className={`${styles.card} ${styles.pop}`}>
            <p className={styles.title}>
              <span>{tp('pic.formAda')}</span>
              <span className={`${styles.badge} ${styles.info}`}>{tp('pic.arrived')}</span>
            </p>
            <p className={styles.small}>ada@example.com</p>
            <p className={styles.muted}>{tp('pic.formAdaText')}</p>
          </div>
          {compact ? null : (
            <>
              <div className={styles.card}>
                <p className={styles.title}>
                  <span>{tp('pic.formSam')}</span>
                </p>
                <p className={styles.small}>sam@example.com</p>
                <p className={styles.muted}>{tp('pic.formSamText')}</p>
              </div>
              <div className={styles.actions}>
                <span className={styles.badge}>{t('forms.inbox')}</span>
                <span className={`${styles.badge} ${styles.warn}`}>
                  {t('forms.spamView', { count: 1 })}
                </span>
                <span className={styles.badge}>{t('forms.csv')}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </ExampleFrame>
  );
}
