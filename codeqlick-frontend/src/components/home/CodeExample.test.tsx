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

  it('starts with a doctype and a charset, so accented messages arrive whole', () => {
    for (const locale of ['en', 'es'] as const) {
      const code = catalogues[locale].Landing.example.code;
      expect(code, locale).toMatch(/^<!doctype html>\n<meta charset="utf-8">/);
    }
  });

  it('can be followed: the setup in the console, login and init once, a folder that holds the file', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = renderToStaticMarkup(await CodeExample({ locale, domain: 'codeqlick.app' }));
      const example = catalogues[locale].Landing.example;
      expect(html, locale).toContain(example.setup);
      expect(html, locale).toContain(example.file);
      expect(example.file, locale).toBe('dist/index.html');
      const login = html.indexOf('npx @codeqlick/cli login');
      const init = html.indexOf('npx @codeqlick/cli init');
      const deploy = html.indexOf('npx @codeqlick/cli deploy dist --prod');
      expect(login, locale).toBeGreaterThan(-1);
      expect(login, locale).toBeLessThan(init);
      expect(init, locale).toBeLessThan(deploy);
      expect(html, locale).toContain(example.once);
      // The analytics numbers are the console's own words and what the example produces.
      const cloud = catalogues[locale].Cloud.analytics;
      expect(html, locale).toContain(`${cloud.visitors}: 1 · ${cloud.pageviews}: 2`);
      // The file's name comes before the code in the page, and CSS places it.
      expect(html.indexOf(example.file), locale).toBeLessThan(html.indexOf('&lt;!doctype'));
    }
  });
});
