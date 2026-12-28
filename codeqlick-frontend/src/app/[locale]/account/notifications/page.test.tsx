import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import AccountNotificationsPage from './page';

const api = vi.hoisted(() => ({ prefs: vi.fn(), apps: vi.fn() }));
vi.mock('../actions', () => ({ setEmailKindAction: () => undefined }));
vi.mock('@/lib/api/auth', () => ({ getPreferences: api.prefs, accountApps: api.apps }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ role: 'ADMIN' }) }));
vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const messages = { en, es };
  return {
    getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
      createTranslator({
        locale,
        messages: messages[locale],
        namespace: namespace as 'AccountSite',
      }),
  };
});

const emails = {
  weeklyDigest: true,
  monthlyReport: false,
  cloudUsage: true,
  cloudProductionChecks: true,
  cloudSurface: true,
  cloudMentions: true,
  cloudMonitors: false,
  cloudBuilds: true,
  cloudForms: true,
};

async function render(locale: 'en' | 'es' = 'en') {
  const page = await AccountNotificationsPage({ params: Promise.resolve({ locale }) });
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {page}
    </NextIntlClientProvider>,
  );
}

describe('the notifications page', () => {
  beforeEach(() => {
    api.prefs.mockReset().mockResolvedValue({ locale: 'en', emails });
    api.apps.mockReset();
  });

  it('shows only the groups of the apps the person uses, whatever their role', async () => {
    api.apps.mockResolvedValue({ items: [{ app: 'admin', count: 1 }] });
    const html = await render();
    expect(html).toContain('Client portal');
    expect(html).not.toContain('>Console<');
    expect(html).toContain('Weekly summary of my projects');
    expect(html).not.toContain('Usage alerts');
  });

  it('lists every Cloud switch with the saved state, and the always-sent list collapsed', async () => {
    api.apps.mockResolvedValue({ items: [{ app: 'cloud', count: 2 }] });
    const html = await render();
    for (const kind of ['cloudUsage', 'cloudMonitors', 'cloudForms']) {
      expect(html).toContain(`id="field-${kind}"`);
    }
    expect(html.match(/type="checkbox"/g)).toHaveLength(7);
    expect(html).toMatch(/<input[^>]*id="field-cloudMonitors"(?![^>]*checked)/);
    expect(html).toContain('<details');
    expect(html).not.toContain('<details open');
    expect(html).toContain('Always sent');
    expect(html).toContain('Team invitations, billing and plan');
  });

  it('says so when none of the apps sends email', async () => {
    api.apps.mockResolvedValue({ items: [{ app: 'meetings', count: 3 }] });
    expect(await render()).toContain('None of the apps you use sends optional emails.');
  });

  it('shows only the always-sent list for Citas', async () => {
    api.apps.mockResolvedValue({ items: [{ app: 'citas', count: 1 }] });
    const html = await render();
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain('Booking confirmations, changes and reminders.');
  });

  it('shows an error when the apps cannot be read', async () => {
    api.apps.mockRejectedValue(new Error('down'));
    expect(await render()).toContain('role="alert"');
  });

  it('speaks Spanish', async () => {
    api.apps.mockResolvedValue({ items: [{ app: 'portal', count: 1 }] });
    const html = await render('es');
    expect(html).toContain('Portal de cliente');
    expect(html).toContain('Siempre se envían');
  });

  it('shows the nine switches in four groups, with the saved states, for someone using every app', async () => {
    api.apps.mockResolvedValue({
      items: ['admin', 'cloud', 'citas', 'menu', 'meetings'].map((app) => ({ app, count: 1 })),
    });
    const html = await render();
    expect(html.match(/type="checkbox"/g)).toHaveLength(9);
    expect(html.match(/<details/g)).toHaveLength(4);
    for (const group of ['Client portal', 'Console', 'Citas', 'Menu'])
      expect(html).toContain(group);
    for (const kind of Object.keys(emails)) expect(html).toContain(`id="field-${kind}"`);
    expect(html).toMatch(/<input[^>]*id="field-monthlyReport"(?![^>]*checked)/);
    expect(html).toMatch(/<input[^>]*id="field-weeklyDigest"[^>]*checked/);
    // The always-sent emails are listed, not switchable.
    for (const text of [
      'Team invitations, billing and plan',
      'Project updates, briefs, invoices',
      'The suspension of a menu.',
    ]) {
      expect(html).toContain(text);
    }
  });

  it('lists every always-sent item in Spanish too', async () => {
    api.apps.mockResolvedValue({ items: [{ app: 'cloud', count: 1 }] });
    const html = await render('es');
    expect(html).toContain(es.AccountSite.notifications.always.cloud);
    expect(html.match(/type="checkbox"/g)).toHaveLength(7);
  });
});
