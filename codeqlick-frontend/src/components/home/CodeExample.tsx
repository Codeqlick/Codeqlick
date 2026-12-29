import { getTranslations } from 'next-intl/server';
import { Markdown } from '@/components/markdown/Markdown';
import pictures from '@/components/products/pictures.module.css';
import { fillSnippet } from '@/content/products';
import type { AppLocale } from '@/i18n/routing';
import { env } from '@/lib/env';
import styles from './CodeExample.module.css';

/**
 * The home page's example: one `index.html` with a form and the analytics line, beside what
 * reaches the console, and the command that publishes it. A static page can't talk to a database,
 * so this is the part of the platform it really does reach.
 */
export async function CodeExample({ locale, domain }: { locale: AppLocale; domain: string }) {
  const [t, tm, tc, tp] = await Promise.all([
    getTranslations({ locale, namespace: 'Landing.example' }),
    getTranslations({ locale, namespace: 'Markdown' }),
    getTranslations({ locale, namespace: 'Cloud' }),
    getTranslations({ locale, namespace: 'Products' }),
  ]);
  const code = fillSnippet(t.raw('code') as string, { domain, api: env.PUBLIC_API_URL });
  return (
    <div className={styles.example}>
      <p className={styles.setup}>{t('setup')}</p>
      <div className={styles.code}>
        <p className={styles.file}>{t('file')}</p>
        <Markdown copyCode={{ copy: tm('copy'), copied: tm('copied'), failed: tm('copyFailed') }}>
          {`\`\`\`html\n${code}\n\`\`\``}
        </Markdown>
      </div>
      <div className={styles.side}>
        <div className={styles.arrives}>
          <p className={styles.arrivesTitle}>{t('arrives')}</p>
          <div className={`${pictures.card} ${styles.panel}`}>
            <p className={pictures.title}>
              <span>{t('messages')}</span>
              <span className={`${pictures.badge} ${pictures.ok}`}>{tp('pic.arrived')}</span>
            </p>
            <p className={pictures.small}>ada@example.com</p>
            <p className={styles.message}>{tp('pic.formAdaText')}</p>
            <p className={`${pictures.title} ${styles.second}`}>
              <span>{t('visits')}</span>
              <span className={`${pictures.badge} ${pictures.ok}`}>{tc('analytics.on')}</span>
            </p>
            <p className={pictures.small}>
              {tc('analytics.visitors')}: 1 · {tc('analytics.pageviews')}: 2
            </p>
          </div>
        </div>
        <div className={styles.terminal}>
          <p className={styles.publish}>{t('publish')}</p>
          <pre className={styles.pre}>
            <span className={styles.muted}>{t('once')}</span>
            {'\n'}
            <span className={styles.accent}>$ </span>npx @codeqlick/cli login{'\n'}
            <span className={styles.accent}>$ </span>npx @codeqlick/cli init{'\n\n'}
            <span className={styles.muted}>{t('every')}</span>
            {'\n'}
            <span className={styles.accent}>$ </span>npx @codeqlick/cli deploy dist --prod{'\n'}
            <span className={styles.accent}>✓ </span>https://my-site.{domain}
          </pre>
        </div>
      </div>
    </div>
  );
}
