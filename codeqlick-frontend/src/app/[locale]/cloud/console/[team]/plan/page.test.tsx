import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import type { CloudBilling } from '@/lib/api/cloud';
import CloudPlanPage from './page';

const api = vi.hoisted(() => ({ team: vi.fn(), billing: vi.fn() }));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    createTranslator({ locale: 'en', messages: en as never, namespace: namespace as never }),
  setRequestLocale: () => undefined,
}));
vi.mock('@/lib/api/cloud', () => ({ getCloudTeam: api.team, getCloudBilling: api.billing }));
vi.mock('../../../actions', () => ({ billingAction: async () => undefined }));
vi.mock('@/components/ui/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: React.ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));

const limits = new Proxy({}, { get: () => 1 });
const billing = (plan: 'FREE' | 'PRO', status: string | null, hasProjects: boolean, ends = false) =>
  ({
    available: true,
    plan,
    price: { amount: 900, currency: 'eur', interval: 'month', vatPercent: 21 },
    subscription: status ? { status, currentPeriodEnd: null, cancelAtPeriodEnd: ends } : null,
    hasProjects,
    limits: { FREE: limits, PRO: limits },
  }) as unknown as CloudBilling;

async function render(view: CloudBilling) {
  api.billing.mockResolvedValue(view);
  const html = renderToStaticMarkup(
    await CloudPlanPage({
      params: Promise.resolve({ locale: 'en', team: 't' }),
      searchParams: Promise.resolve({}),
    }),
  );
  return {
    note: html.includes(en.Cloud.plan.cancelNote),
    kind: /name="kind" value="(\w+)"/.exec(html)?.[1],
  };
}

beforeEach(() => api.team.mockResolvedValue({ slug: 't', name: 'T', role: 'OWNER' }));

/** Stopping PRO (architecture 4.13, decision 166): only once the team has no projects. */
describe('Cloud’s plan page', () => {
  it('says the projects go first while there are any', async () => {
    expect(await render(billing('PRO', 'active', true))).toEqual({ note: true, kind: 'portal' });
    expect(await render(billing('PRO', 'active', false))).toEqual({ note: false, kind: 'portal' });
    expect(await render(billing('PRO', 'active', true, true))).toEqual({
      note: false,
      kind: 'portal',
    });
  });

  it('keeps the portal while an unpaid subscription isn’t over', async () => {
    expect((await render(billing('FREE', 'unpaid', false))).kind).toBe('portal');
    for (const status of [null, 'canceled', 'incomplete', 'incomplete_expired']) {
      expect(await render(billing('FREE', status, true))).toEqual({
        note: false,
        kind: 'checkout',
      });
    }
  });
});
