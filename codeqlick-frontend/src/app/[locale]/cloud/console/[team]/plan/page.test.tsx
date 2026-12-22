import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import type { CloudBilling } from '@/lib/api/cloud';
import CloudPlanPage from './page';

const api = vi.hoisted(() => ({ billing: vi.fn() }));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    createTranslator({ locale: 'en', messages: en as never, namespace: namespace as never }),
  setRequestLocale: () => undefined,
}));
vi.mock('@/lib/api/cloud', () => ({
  getCloudTeam: async () => ({ slug: 't', name: 'T', role: 'OWNER' }),
  getCloudBilling: api.billing,
}));
vi.mock('../../../actions', () => ({ billingAction: async () => undefined }));
vi.mock('@/components/ui/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: React.ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));

const limits = new Proxy({}, { get: () => 1 });

/** What the page's button asks for: Stripe's portal or a new Checkout. */
async function button(plan: 'FREE' | 'PRO', status: string | null) {
  api.billing.mockResolvedValue({
    available: true,
    plan,
    price: { amount: 900, currency: 'eur', interval: 'month', vatPercent: 21 },
    subscription: status ? { status, currentPeriodEnd: null, cancelAtPeriodEnd: false } : null,
    limits: { FREE: limits, PRO: limits },
  } as unknown as CloudBilling);
  const html = renderToStaticMarkup(
    await CloudPlanPage({
      params: Promise.resolve({ locale: 'en', team: 't' }),
      searchParams: Promise.resolve({}),
    }),
  );
  return /name="kind" value="(\w+)"/.exec(html)?.[1];
}

describe('Cloud’s plan page button (architecture 4.13)', () => {
  it('opens Stripe’s portal while the subscription isn’t over', async () => {
    expect(await button('PRO', 'active')).toBe('portal');
    expect(await button('FREE', 'unpaid')).toBe('portal');
  });

  it('offers PRO when there is nothing left to manage', async () => {
    for (const status of [null, 'canceled', 'incomplete', 'incomplete_expired']) {
      expect(await button('FREE', status)).toBe('checkout');
    }
  });
});
