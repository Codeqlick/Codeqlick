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
vi.mock('../../../../actions', () => ({ billingAction: async () => undefined }));
vi.mock('@/components/ui/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: React.ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));

const limits = new Proxy({}, { get: () => 1 });

async function render(plan: 'FREE' | 'PRO', status: string | null, available = true) {
  api.billing.mockResolvedValue({
    available,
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
  return html;
}

/** What the page's button asks for: Stripe's portal or a new Checkout. */
const button = async (plan: 'FREE' | 'PRO', status: string | null, available = true) =>
  /name="kind" value="(\w+)"/.exec(await render(plan, status, available))?.[1];

describe('Cloud’s plan page button (architecture 4.13)', () => {
  it('opens Stripe’s portal while the subscription isn’t over', async () => {
    expect(await button('PRO', 'active')).toBe('portal');
    expect(await button('FREE', 'unpaid')).toBe('portal');
  });

  it('keeps the portal for who pays once PRO is off sale', async () => {
    expect(await button('PRO', 'active', false)).toBe('portal');
    expect(await button('FREE', null, false)).toBeUndefined();
  });

  it('links the plan’s terms only where it can be taken', async () => {
    const link = 'href="/cloud/terms-of-use#pro-plan"';
    expect(await render('FREE', null)).toContain(link);
    expect(await render('PRO', 'active')).not.toContain(link);
  });

  it('offers PRO when there is nothing left to manage', async () => {
    for (const status of [null, 'canceled', 'incomplete', 'incomplete_expired']) {
      expect(await button('FREE', status)).toBe('checkout');
    }
  });
});
