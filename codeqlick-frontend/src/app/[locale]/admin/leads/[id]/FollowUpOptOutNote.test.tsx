import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { FollowUpOptOutNote } from './FollowUpOptOutNote';

vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const messages = { en, es };
  return {
    getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
      createTranslator({
        locale,
        messages: messages[locale],
        namespace: namespace as 'Admin.leads',
      }),
  };
});

describe('the lead page opt-out note', () => {
  it('says when the person opted out, in English and Spanish', async () => {
    const at = '2026-12-10T10:00:00.000Z';
    const inEn = renderToStaticMarkup(await FollowUpOptOutNote({ at, locale: 'en' }));
    expect(inEn).toContain('Opted out of follow-up emails on');
    expect(inEn).toContain('Dec');
    const inEs = renderToStaticMarkup(await FollowUpOptOutNote({ at, locale: 'es' }));
    expect(inEs).toContain('Se dio de baja de los correos de seguimiento el');
  });

  it('shows nothing when they did not', async () => {
    expect(await FollowUpOptOutNote({ at: null, locale: 'en' })).toBeNull();
  });
});
