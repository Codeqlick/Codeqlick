import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { EMAIL_KINDS, type EmailKind } from '@/lib/email-preferences';
import { ApiError } from '@/lib/api/errors';
import UnsubscribePage from './page';

// A plain stub instead of a spy: Vitest 5 fails tests whose spy returns a rejected promise even when
// the page catches it (same workaround as ./actions.test.ts).
const api = vi.hoisted(() => ({
  calls: 0,
  answer: (): Promise<unknown> => Promise.reject(new Error('not set')),
  get(): Promise<unknown> {
    api.calls += 1;
    return api.answer();
  },
}));
vi.mock('./actions', () => ({ setEmailSubscriptionAction: () => undefined }));
vi.mock('@/lib/api/email-preferences', () => ({ getEmailPreferences: () => api.get() }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const messages = { en, es };
  return {
    getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
      createTranslator({
        locale,
        messages: messages[locale],
        namespace: namespace as 'Unsubscribe',
      }),
  };
});

async function render(locale: 'en' | 'es', token: string | undefined = 'tok') {
  const page = await UnsubscribePage({
    params: Promise.resolve({ locale }),
    searchParams: Promise.resolve({ token }),
  });
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {page}
    </NextIntlClientProvider>,
  );
}

describe('the unsubscribe page, for every kind', () => {
  beforeEach(() => {
    api.calls = 0;
  });

  for (const locale of ['en', 'es'] as const) {
    for (const kind of EMAIL_KINDS) {
      it(`names ${kind} and offers the button, in ${locale}`, async () => {
        api.answer = () => Promise.resolve({ kind, subscribed: true, email: 'a***@x.com' });
        const html = await render(locale);
        const messages = locale === 'en' ? en : es;
        expect(html).toContain(messages.Unsubscribe.kinds[kind as EmailKind]);
        expect(html).toContain('a***@x.com');
        expect(html).toContain('name="token" value="tok"');
        expect(html).toContain('name="subscribed" value="false"');
        expect(html).toContain(messages.Unsubscribe.unsubscribe);
        // Opening the link changes nothing: no form is submitted on render.
        expect(api.calls).toBe(1);
      });
    }
  }

  it('offers to subscribe again when the kind is already off', async () => {
    api.answer = () =>
      Promise.resolve({ kind: 'cloud-forms', subscribed: false, email: 'a***@x.com' });
    const html = await render('en');
    expect(html).toContain('already unsubscribed');
    expect(html).toContain('name="subscribed" value="true"');
  });

  it('sends a missing or unknown token to sign in, without calling the API for a missing one', async () => {
    expect(await render('en', '')).toContain('Sign in and choose which emails');
    expect(api.calls).toBe(0);
    api.answer = () => Promise.reject(new ApiError(404));
    expect(await render('es')).toContain('Entra en tu cuenta');
  });

  for (const locale of ['en', 'es'] as const) {
    it(`shows the contact address, with no sign-in, for a dead lead link in ${locale}`, async () => {
      api.answer = () => Promise.reject(new ApiError(404));
      const leadToken = `${Buffer.from('lead-id:lead-follow-up').toString('base64url')}.sig`;
      const html = await render(locale, leadToken);
      expect(html).toContain('href="mailto:hello@codeqlick.com"');
      expect(html).toContain('hello@codeqlick.com</a>');
      const m = (locale === 'en' ? en : es).Unsubscribe;
      expect(html).not.toContain(m.signIn);
      expect(html).not.toContain(m.invalidLink);
    });

    it(`speaks of follow-up emails, with no account links, for a lead in ${locale}`, async () => {
      api.answer = () =>
        Promise.resolve({ kind: 'lead-follow-up', subscribed: true, email: 'a***@x.com' });
      const html = await render(locale);
      const m = (locale === 'en' ? en : es).Unsubscribe;
      expect(html).toContain(m.kinds['lead-follow-up']);
      expect(html).toContain('a***@x.com');
      expect(html).toContain('name="subscribed" value="false"');
      expect(html).toContain(m.unsubscribe);
      expect(html).toContain(
        locale === 'en' ? 'Emails about your order' : 'Los correos sobre tu pedido',
      );
      expect(html).not.toContain(m.account);
      expect(html).not.toContain('/notifications');
    });

    it(`says the lead is already unsubscribed, with the order-emails note, in ${locale}`, async () => {
      api.answer = () =>
        Promise.resolve({ kind: 'lead-follow-up', subscribed: false, email: 'a***@x.com' });
      const html = await render(locale);
      expect(html).toContain(
        locale === 'en' ? 'already unsubscribed from' : 'ya está dado de baja de',
      );
      expect(html).toContain(
        locale === 'en' ? 'Emails about your order' : 'Los correos sobre tu pedido',
      );
      expect(html).not.toContain('/notifications');
    });

    it(`offers Undo after a lead opted out, in ${locale}`, async () => {
      api.answer = () =>
        Promise.resolve({ kind: 'lead-follow-up', subscribed: false, email: 'a***@x.com' });
      const html = await render(locale);
      expect(html).toContain('name="subscribed" value="true"');
    });
  }
});
