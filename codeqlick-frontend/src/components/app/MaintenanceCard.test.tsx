import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { MaintenanceView } from '@/lib/maintenance';
import { MaintenanceCard } from './MaintenanceCard';

const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: React.ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const view = (extra: Partial<MaintenanceView> = {}): MaintenanceView => ({
  available: true,
  status: 'ACTIVE',
  included: false,
  includedReason: null,
  on: true,
  canManage: true,
  periodEnd: '2027-01-22T10:00:00.000Z',
  since: null,
  cancelAtPeriodEnd: false,
  price: { amountCents: 1900, currency: 'eur', interval: 'month', vatPercent: 21 },
  allowance: { month: '2026-12', limit: 3, used: 0 },
  invoices: [],
  ...extra,
});

const render = async (plan: MaintenanceView, locale: 'en' | 'es' = 'es') =>
  renderToStaticMarkup(
    await MaintenanceCard({ locale, projectId: 'p1', plan, action: async () => undefined }),
  );

/** Stopping the plan (architecture 4.13, decision 166): the project is deleted, on request. */
describe('MaintenanceCard cancelling', () => {
  it.each(['ACTIVE', 'PAST_DUE'] as const)(
    'says how to stop a plan that is on and links the request (%s)',
    async (status) => {
      const html = await render(view({ status }));
      expect(html).toContain(es.Maintenance.cancelHow);
      expect(html).toContain(
        `href="/portal/support/new?project=p1&amp;type=QUESTION&amp;title=${encodeURIComponent(es.Maintenance.cancelSubject)}"`,
      );
    },
  );

  it.each([
    { cancelAtPeriodEnd: true },
    { status: 'NONE', on: false },
    { status: 'CANCELED', on: false },
    { included: true },
  ] as const)('offers no request when there is nothing to stop (%o)', async (extra) => {
    expect(await render(view(extra), 'en')).not.toContain(en.Maintenance.cancelAsk);
  });
});
