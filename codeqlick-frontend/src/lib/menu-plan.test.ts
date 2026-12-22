import { describe, expect, it } from 'vitest';
import type { MenuPlanView } from './menu';
import { menuPlanButtons, menuPlanState } from './menu-plan';

const limits = { categories: 20, itemsPerCategory: 60 };

const view = (extra: Partial<MenuPlanView> = {}): MenuPlanView => ({
  available: true,
  plan: 'FREE',
  price: { amountCents: 500, currency: 'eur', interval: 'month', vatPercent: 21 },
  subscription: null,
  canManage: false,
  limits: {
    FREE: { ...limits, menus: 1, photos: 20, showBadge: true },
    PAID: { ...limits, menus: 5, photos: 60, showBadge: false },
  },
  ...extra,
});

const sub = (status: string, cancelAtPeriodEnd = false) => ({
  status,
  currentPeriodEnd: '2027-01-22T10:00:00.000Z',
  cancelAtPeriodEnd,
});

describe('the state of Menu’s plan (architecture 4.20, 3e)', () => {
  it.each([
    ['free', view()],
    ['free', view({ subscription: sub('canceled') })],
    ['renewing', view({ plan: 'PAID', subscription: sub('active') })],
    ['renewing', view({ plan: 'PAID', subscription: sub('trialing') })],
    ['ending', view({ plan: 'PAID', subscription: sub('active', true) })],
    ['pastDue', view({ plan: 'PAID', subscription: sub('past_due') })],
    ['failed', view({ subscription: sub('unpaid') })],
    ['failed', view({ subscription: sub('incomplete') })],
    ['failed', view({ subscription: sub('paused') })],
  ] as const)('is %s', (state, plan) => {
    expect(menuPlanState(plan)).toBe(state);
  });

  it('offers the upgrade to a free account only while the plan can be bought', () => {
    expect(menuPlanButtons(view())).toEqual({ upgrade: true, manage: false });
    expect(menuPlanButtons(view({ available: false }))).toEqual({ upgrade: false, manage: false });
    // A customer who cancelled long ago subscribes again, with nothing to manage.
    expect(menuPlanButtons(view({ subscription: sub('canceled'), canManage: true }))).toEqual({
      upgrade: true,
      manage: false,
    });
  });

  it('offers to manage a paid plan, also while it cannot be bought', () => {
    const paid = view({
      plan: 'PAID',
      available: false,
      subscription: sub('active'),
      canManage: true,
    });
    expect(menuPlanButtons(paid)).toEqual({ upgrade: false, manage: true });
    expect(menuPlanButtons({ ...paid, canManage: false }).manage).toBe(false);
  });

  it.each(['unpaid', 'incomplete', 'paused'])(
    'sends an account with a %s subscription to manage it, not to a second one',
    (status) => {
      expect(menuPlanButtons(view({ subscription: sub(status), canManage: true }))).toEqual({
        upgrade: false,
        manage: true,
      });
    },
  );

  it('offers to manage, not to buy, when Stripe already had a subscription', () => {
    expect(menuPlanButtons(view({ canManage: true }), { alreadyOpen: true })).toEqual({
      upgrade: false,
      manage: true,
    });
  });

  it('does not offer a second subscription just after paying', () => {
    expect(menuPlanButtons(view(), { justPaid: true }).upgrade).toBe(false);
  });
});
