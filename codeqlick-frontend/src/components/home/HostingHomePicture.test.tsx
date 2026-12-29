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

const { HostingHomePicture } = await import('./HostingHomePicture');

describe('the picture of Hosting on the home page', () => {
  it('shows a preview with a teammate’s comment, as the Comments tab does, not the deployments again', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = renderToStaticMarkup(
        await HostingHomePicture({ locale, domain: 'codeqlick.app' }),
      );
      const text = html.replaceAll('&#x27;', "'");
      expect(text, locale).toContain(catalogues[locale].Landing.products.items.hosting.comment);
      expect(text, locale).toContain(catalogues[locale].Cloud.comments.openOnPreview);
      expect(text, locale).toContain('my-site--b-fix-footer.codeqlick.app');
      expect(text, locale).not.toContain('a1b2c3d4');
      expect(html).toContain('aria-hidden="true"');
    }
  });
});
