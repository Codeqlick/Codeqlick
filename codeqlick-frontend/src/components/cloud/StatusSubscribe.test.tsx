import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { StatusSubscribe } from './StatusSubscribe';

// The action calls the API, which does not load under Vitest; only the notice under the form
// matters here.
vi.mock('./status-subscribe-actions', () => ({ subscribeToStatusAction: () => undefined }));

function render(locale: 'en' | 'es', platform?: boolean) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'es' ? es : en} timeZone="UTC">
      <StatusSubscribe
        team={platform ? null : 'acme'}
        teamName="Acme"
        platform={platform}
        privacyHref={`https://codeqlick.com/${locale}/privacy#${
          locale === 'es' ? 'suscriptores-de-paginas-de-estado' : 'status-page-subscribers'
        }`}
      />
    </NextIntlClientProvider>,
  );
}

describe('who holds a status page subscriber’s address', () => {
  it.each(['en', 'es'] as const)(
    'is the team, with Codeqlick as its processor, on a team’s page (%s)',
    (locale) => {
      const html = render(locale);
      expect(html).toContain(
        locale === 'es'
          ? 'Acme es responsable de tu dirección y Codeqlick la trata en su nombre'
          : 'Acme is responsible for your address and Codeqlick processes it on its behalf',
      );
    },
  );

  it.each(['en', 'es'] as const)(
    'is Codeqlick alone on the platform’s own page, said once (%s)',
    (locale) => {
      const html = render(locale, true);
      expect(html).toContain(
        locale === 'es'
          ? 'Codeqlick es responsable de tu dirección, como explica nuestra'
          : 'Codeqlick is responsible for your address, as our',
      );
      expect(html).not.toContain(locale === 'es' ? 'en su nombre' : 'on its behalf');
      expect(html).toContain(
        locale === 'es'
          ? 'href="https://codeqlick.com/es/privacy#suscriptores-de-paginas-de-estado"'
          : 'href="https://codeqlick.com/en/privacy#status-page-subscribers"',
      );
      expect(html).toContain(locale === 'es' ? 'darte de baja' : 'unsubscribe');
    },
  );
});
