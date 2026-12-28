import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { planFor, subscriptionState } from './cloud-billing.js';
import { CloudBillingService } from './cloud-billing.service.js';
import { CLOUD_PLANS } from './cloud-plans.js';

describe('CloudBillingService.offer', () => {
  const active = { active: true, amount: 900, currency: 'eur', interval: 'month' };
  const setup = (price: () => Promise<unknown>) => {
    const ask = vi.fn(price);
    const service = new CloudBillingService(
      { price: ask } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { cloudProPriceId: 'price_1', siteVatPercent: 21 } as never,
    );
    return { service, ask };
  };

  it('is the price and both plans’ limits, asking Stripe once', async () => {
    const { service, ask } = setup(() => Promise.resolve(active));
    const offer = {
      available: true,
      price: { amount: 900, currency: 'eur', interval: 'month', vatPercent: 21 },
      limits: CLOUD_PLANS,
    };
    expect(await service.offer()).toEqual(offer);
    expect(await service.offer()).toEqual(offer);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('is off sale with an archived or unreadable price, for five minutes', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      for (const price of [
        () => Promise.resolve({ ...active, active: false }),
        () => Promise.reject(new Error('Stripe is down')),
      ]) {
        const { service, ask } = setup(price);
        for (let i = 0; i < 3; i++) {
          expect(await service.offer()).toMatchObject({ available: false, price: null });
        }
        expect(ask).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(300_000);
        await service.offer();
        expect(ask).toHaveBeenCalledTimes(2);
      }
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('never asks Stripe without a price set', async () => {
    const ask = vi.fn();
    const service = new CloudBillingService(
      { price: ask } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expect(await service.offer()).toMatchObject({ available: false, price: null });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('Cloud billing', () => {
  it('keeps PRO while the subscription is paid or being retried', () => {
    expect(planFor('active')).toBe('PRO');
    expect(planFor('trialing')).toBe('PRO');
    expect(planFor('past_due')).toBe('PRO');
    expect(planFor('canceled')).toBe('FREE');
    expect(planFor('unpaid')).toBe('FREE');
    expect(planFor('incomplete')).toBe('FREE');
    expect(planFor('incomplete_expired')).toBe('FREE');
  });

  it('reads the period end from the subscription items', () => {
    expect(
      subscriptionState({
        id: 'sub_1',
        status: 'active',
        cancel_at_period_end: true,
        items: {
          data: [
            {
              current_period_end: 1_800_000_000,
              quantity: 1,
              price: { unit_amount: 12_000, recurring: { interval: 'year', interval_count: 1 } },
            },
          ],
        },
      }),
    ).toEqual({
      plan: 'PRO',
      stripeSubscriptionId: 'sub_1',
      subscriptionStatus: 'active',
      currentPeriodEnd: new Date(1_800_000_000_000),
      cancelAtPeriodEnd: true,
      subscriptionAmountCents: 1000,
    });
  });
});
