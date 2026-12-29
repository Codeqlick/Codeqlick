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

const { HeroPicture } = await import('./HeroPicture');

describe('the home page’s first picture', () => {
  it('is drawn in its finished state, with a text for screen readers and no inline style', async () => {
    for (const locale of ['en', 'es'] as const) {
      const html = renderToStaticMarkup(await HeroPicture({ locale, domain: 'codeqlick.app' }));
      const window = catalogues[locale].Landing.window;
      for (const label of [
        window.push,
        window.connect,
        window.connectState,
        window.publish,
        window.publishState,
      ]) {
        expect(html, `${locale}: ${label}`).toContain(label);
      }
      expect(html).toContain('my-site.codeqlick.app');
      // A push to main publishes with no preview stage: this picture has two stages (build,
      // production), no branch, and the older deployment is the one shown as a preview.
      expect(html).toContain('git push origin main');
      expect(html).not.toMatch(/new-pricing|git push origin (?!main)/);
      expect(Object.keys(window).filter((key) => /preview/i.test(key))).toEqual([]);
      expect(html.match(/<span class="[^"]*stepName/g)).toHaveLength(2);
      expect(window.publishState).toMatch(/^(Live|En línea)$/);
      const preview = catalogues[locale].Cloud.project.preview;
      expect(html).toContain(`>${preview}</span>`);
      expect(html.replaceAll('&#x27;', "'")).toContain(catalogues[locale].Landing.hero.picture);
      expect(html).toMatch(/<figcaption class="visually-hidden">/);
      expect(html).not.toMatch(/ style=/);
    }
  });
});
