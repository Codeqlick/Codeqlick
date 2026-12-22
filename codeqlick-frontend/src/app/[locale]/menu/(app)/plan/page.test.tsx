import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { MenuPlanView } from '@/lib/menu';
import MenuPlanPage, { generateMetadata } from './page';

const catalogues = { en, es } as const;
const api = vi.hoisted(() => ({ plan: vi.fn() }));
const owner = vi.hoisted(() => ({ legal: { name: 'Owner' } as object | null }));

// The real catalogues and ICU engine: only the server-side lookup is swapped for the client one.
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
  setRequestLocale: () => undefined,
}));
vi.mock('@/lib/api/menus', () => ({ getMenuPlan: api.plan }));
vi.mock('@/lib/env', () => ({
  env: { SITE_URL: 'https://codeqlick.example' },
  get legalOwner() {
    return owner.legal;
  },
}));
vi.mock('../../actions', () => ({ menuBillingAction: async () => undefined }));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: React.ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const view = (extra: Partial<MenuPlanView> = {}): MenuPlanView => ({
  available: true,
  plan: 'FREE',
  price: { amountCents: 500, currency: 'eur', interval: 'month', vatPercent: 21 },
  subscription: null,
  canManage: false,
  limits: {
    FREE: { menus: 1, categories: 20, itemsPerCategory: 60, photos: 20, showBadge: true },
    PAID: { menus: 5, categories: 20, itemsPerCategory: 60, photos: 60, showBadge: false },
  },
  ...extra,
});

const paid = (extra: Partial<NonNullable<MenuPlanView['subscription']>> = {}) =>
  view({
    plan: 'PAID',
    canManage: true,
    subscription: {
      status: 'active',
      currentPeriodEnd: '2027-01-22T10:00:00.000Z',
      cancelAtPeriodEnd: false,
      ...extra,
    },
  });

async function render(plan: MenuPlanView, locale: 'en' | 'es' = 'en', billing?: string) {
  api.plan.mockResolvedValue(plan);
  const html = renderToStaticMarkup(
    await MenuPlanPage({
      params: Promise.resolve({ locale }),
      searchParams: Promise.resolve(billing ? { billing } : {}),
    }),
  );
  return {
    html,
    text: html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' '),
    /** The buttons' `kind` fields: what each form asks the API for. */
    forms: [...html.matchAll(/name="kind" value="(\w+)"/g)].map((match) => match[1]),
  };
}

beforeEach(() => {
  api.plan.mockReset();
  owner.legal = { name: 'Owner' };
});

describe('Menu’s plan page (architecture 4.20, 3e)', () => {
  it('is not indexed and has its own title', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({ locale: 'es' }),
      searchParams: Promise.resolve({}),
    });
    expect(metadata.robots).toEqual({ index: false });
    expect(metadata.title).toEqual({ absolute: 'Tu plan — Codeqlick' });
  });

  it('shows both plans side by side with the price before and with VAT', async () => {
    const { html, text } = await render(view());
    expect(html).toContain('<th scope="col">Free</th><th scope="col">Paid</th>');
    expect(text).toContain('Menus per account 1 5');
    expect(text).toContain('Photos per menu 20 60');
    expect(text).toContain('Yes No');
    expect(text).toContain('€5.00 a month + VAT');
    expect(text).toContain('€6.05 with VAT (21%)');
  });

  it('offers a free account the upgrade, with the terms that say it starts at once', async () => {
    const { html, text, forms } = await render(view());
    expect(text).toContain('You are on the free plan.');
    expect(forms).toEqual(['checkout']);
    expect(html).toContain('href="https://codeqlick.example/en/terms#menu-paid-plan"');
    expect(text).toContain('you ask us to start the plan at once');
    const spanish = await render(view(), 'es');
    expect(spanish.html).toContain(
      'href="https://codeqlick.example/es/terms#plan-de-pago-de-menu"',
    );
  });

  it('keeps the sentence without a link while the legal pages do not exist', async () => {
    owner.legal = null;
    const { html, text } = await render(view());
    expect(html).not.toContain('/terms#');
    expect(text).toContain('terms of the paid plan');
  });

  it('says when a paid plan renews, and offers to manage it', async () => {
    const { text, forms } = await render(paid());
    expect(text).toContain('It renews on 22 Jan 2027.');
    expect(forms).toEqual(['portal']);
    expect(text).not.toContain("isn't available");
  });

  it('says when a cancelled plan ends', async () => {
    const { text } = await render(paid({ cancelAtPeriodEnd: true }));
    expect(text).toContain('You have cancelled the paid plan. It stays on until 22 Jan 2027.');
  });

  it('says a payment failed, while it is retried and once the plan is gone', async () => {
    const retrying = await render(paid({ status: 'past_due' }));
    expect(retrying.text).toContain('Your last payment failed. We will try again');
    expect(retrying.forms).toEqual(['portal']);

    const gone = await render(
      view({
        canManage: true,
        subscription: { status: 'unpaid', currentPeriodEnd: null, cancelAtPeriodEnd: false },
      }),
    );
    expect(gone.text).toContain('so you are on the free plan');
    // Its subscription is still open at Stripe: manage it, not a second one.
    expect(gone.forms).toEqual(['portal']);
  });

  it('says it isn’t available yet, with no price and no button, without a subscription', async () => {
    const { text, forms } = await render(view({ available: false, price: null }));
    expect(text).toContain("The paid plan isn't available yet.");
    expect(text).not.toContain('€');
    expect(forms).toEqual([]);
  });

  it('keeps a subscriber’s state and button while sales are off', async () => {
    const { text, forms } = await render({ ...paid(), available: false, price: null });
    expect(text).not.toContain("isn't available");
    expect(forms).toEqual(['portal']);
  });

  it('back from paying, says it can take a few seconds and does not sell it twice', async () => {
    const { html, text, forms } = await render(view(), 'en', 'done');
    expect(text).toContain('can take a few seconds to show');
    expect(html).toContain('href="/menu/plan"');
    expect(forms).toEqual([]);

    const on = await render(paid(), 'en', 'done');
    expect(on.text).toContain('Your paid plan is on.');
    expect(on.text).not.toContain('few seconds');
  });

  it('says nothing was charged after leaving Checkout, and when Stripe did not open', async () => {
    const left = await render(view(), 'es', 'canceled');
    expect(left.text).toContain('no se ha cobrado nada');
    expect(left.forms).toEqual(['checkout']);
    expect((await render(view(), 'es', 'error')).text).toContain('No hemos podido abrir Stripe');
  });

  it('says so when the plan can’t be read', async () => {
    api.plan.mockRejectedValue(new Error('down'));
    const html = renderToStaticMarkup(
      await MenuPlanPage({
        params: Promise.resolve({ locale: 'es' }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html).toContain('No hemos podido cargar tu plan');
    expect(html).not.toContain('<table');
  });
});
