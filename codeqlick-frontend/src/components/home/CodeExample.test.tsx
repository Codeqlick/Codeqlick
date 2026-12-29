import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';

const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/lib/env', () => ({
  env: { PUBLIC_API_URL: 'https://api.codeqlick.com/v1', CLOUD_HOSTING_DOMAIN: 'codeqlick.app' },
}));

const { CodeExample } = await import('./CodeExample');

describe('the home page’s code example', () => {
  it('is a form and the analytics line, not a database a static page could not reach', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = renderToStaticMarkup(await CodeExample({ locale, domain: 'codeqlick.app' }));
      expect(html).toContain('https://api.codeqlick.com/v1/cloud/forms/cqf_…');
      expect(html).toContain('https://api.codeqlick.com/v1/cloud/analytics/script.js');
      expect(html).not.toMatch(/postgres|DATABASE_URL|psql/i);
      expect(html).not.toMatch(/%[A-Z]+%/);
      expect(html).toContain('npx @codeqlick/cli deploy dist --prod');
    }
  });
});
