import { ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { MenuSubscription } from '../../generated/prisma/client.js';
import { CloudBillingService } from '../cloud/cloud-billing.service.js';
import type { MailMessage } from '../mail/mail.service.js';
import { SiteMaintenanceService } from '../managed-sites/site-maintenance.service.js';
import type { SitePurchasesService } from '../managed-sites/site-purchases.service.js';
import { StripeWebhookController } from '../managed-sites/stripe-webhook.controller.js';
import type { StripeEvent, StripeSubscription } from '../managed-sites/stripe.client.js';
import { menuPlanOf } from './menu-billing.js';
import { MenuBillingService } from './menu-billing.service.js';
import { menuLimits } from './menu-limits.js';

const USER = '11111111-1111-4111-8111-111111111111';
const PERSON = '22222222-2222-4222-8222-222222222222';
const user: AuthUser = { id: USER, email: 'pepe@x.test', name: 'Pepe', role: 'CLIENT' };

function stored(over: Partial<MenuSubscription> = {}): MenuSubscription {
  return {
    userId: USER,
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: null,
    status: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    amountCents: null,
    since: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function subscription(
  status: string,
  id = 'sub_1',
  metadata: Record<string, string> = { kind: 'menu-plan', userId: USER },
): StripeSubscription {
  return {
    id,
    status,
    customer: 'cus_1',
    cancel_at_period_end: false,
    metadata,
    items: {
      data: [
        {
          current_period_end: 1_900_000_000,
          quantity: 1,
          price: { unit_amount: 500, recurring: { interval: 'month', interval_count: 1 } },
        },
      ],
    },
  } as unknown as StripeSubscription;
}

const event = (type: string, object: Record<string, unknown>) =>
  ({ id: 'evt_1', type, data: { object } }) as unknown as StripeEvent;

describe('plan and limits (architecture 4.20, 3e)', () => {
  it.each([
    ['active', 'PAID'],
    ['trialing', 'PAID'],
    ['past_due', 'PAID'],
    ['canceled', 'FREE'],
    ['unpaid', 'FREE'],
    ['incomplete', 'FREE'],
    ['incomplete_expired', 'FREE'],
    ['paused', 'FREE'],
    [null, 'FREE'],
    [undefined, 'FREE'],
  ])('status %s is %s', (status, plan) => {
    expect(menuPlanOf(status)).toBe(plan);
  });

  it('gives the paid plan 5 menus, 60 photos and no badge', () => {
    expect(menuLimits('PAID')).toEqual({
      menus: 5,
      categories: 20,
      itemsPerCategory: 60,
      photos: 60,
      showBadge: false,
    });
    expect(menuLimits('FREE')).toMatchObject({ menus: 1, photos: 20, showBadge: true });
  });
});

describe('MenuBillingService (architecture 4.20, 3e)', () => {
  let rows: Map<string, MenuSubscription>;
  let accounts: Set<string>;
  let priceId: string | undefined;
  let stripeOn: boolean;
  const sent: MailMessage[] = [];

  const repository = {
    find: vi.fn(async (userId: string) => rows.get(userId) ?? null),
    findByCustomer: vi.fn(
      async (customer: string) =>
        [...rows.values()].find((row) => row.stripeCustomerId === customer) ?? null,
    ),
    account: vi.fn(async (userId: string) =>
      accounts.has(userId)
        ? { id: userId, name: 'Pepe', email: 'pepe@x.test', locale: 'ES' as const }
        : null,
    ),
    createIfMissing: vi.fn(async (userId: string, stripeCustomerId: string) => {
      const row = rows.get(userId) ?? stored({ userId, stripeCustomerId });
      rows.set(userId, row);
      return row;
    }),
    change: vi.fn(async (userId: string, decide: (current: MenuSubscription) => object | null) => {
      const before = rows.get(userId);
      if (!before) return null;
      const data = decide(before);
      if (!data) return { before, after: null };
      const after = { ...before, ...data } as MenuSubscription;
      rows.set(userId, after);
      return { before, after };
    }),
    removedWith: vi.fn(async (userId: string) =>
      [...rows.values()].filter((row) => [userId, PERSON].includes(row.userId)),
    ),
  };
  const subscriptions = new Map<string, StripeSubscription>();
  const stripe = {
    get enabled() {
      return stripeOn;
    },
    price: vi.fn(async () => ({ amount: 500, currency: 'eur', interval: 'month', active: true })),
    createCustomer: vi.fn(async () => 'cus_new'),
    taxRate: vi.fn(async () => 'txr_iva21'),
    createCheckout: vi.fn(async () => ({ id: 'cs_1', url: 'https://checkout/1' })),
    portal: vi.fn(async () => 'https://portal/1'),
    subscription: vi.fn(async (id: string) => subscriptions.get(id)!),
    subscriptions: vi.fn(
      async (_customer: string): Promise<Array<{ id: string; status: string }>> => [],
    ),
    cancelSubscription: vi.fn(async (_id: string, _comment: string) => undefined),
    openCheckouts: vi.fn(async (_customer: string): Promise<string[]> => []),
    expireCheckout: vi.fn(async (_id: string) => undefined),
  };
  const activity = { record: vi.fn(async () => undefined) };
  const mail = {
    send: vi.fn(async (message: MailMessage) => {
      sent.push(message);
    }),
  };
  const config = {
    get menuPriceId() {
      return priceId;
    },
    siteVatPercent: 21,
    siteUrl: 'https://codeqlick.com',
    leadsNotifyTo: 'team@codeqlick.com',
    webappUrl: () => 'https://menu.codeqlick.com',
  };
  let service: MenuBillingService;
  const logged = { warn: vi.fn(), error: vi.fn() };

  const sync = async (status: string, id = 'sub_1', type = 'customer.subscription.updated') => {
    subscriptions.set(id, subscription(status, id));
    await service.handle(event(type, { id, metadata: { kind: 'menu-plan' } }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    rows = new Map();
    accounts = new Set([USER]);
    subscriptions.clear();
    sent.length = 0;
    priceId = 'price_menu';
    stripeOn = true;
    // A new one each time: the price is cached.
    service = new MenuBillingService(
      repository as never,
      stripe as never,
      activity as never,
      mail as never,
      config as never,
    );
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(logged.warn);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(logged.error);
  });

  describe('offer', () => {
    it('is the price and both plans’ limits, without an account', async () => {
      expect(await service.offer()).toEqual({
        available: true,
        price: { amountCents: 500, currency: 'eur', interval: 'month', vatPercent: 21 },
        limits: { FREE: menuLimits('FREE'), PAID: menuLimits('PAID') },
      });
      priceId = undefined;
      expect(await service.offer()).toMatchObject({ available: false, price: null });
    });
  });

  describe('view', () => {
    it('shows the free plan with the price, and nothing to manage', async () => {
      expect(await service.view(user)).toEqual({
        available: true,
        plan: 'FREE',
        price: { amountCents: 500, currency: 'eur', interval: 'month', vatPercent: 21 },
        subscription: null,
        canManage: false,
        limits: { FREE: menuLimits('FREE'), PAID: menuLimits('PAID') },
      });
    });

    it('stays paid when sales are off, and hides the price', async () => {
      priceId = undefined;
      rows.set(
        USER,
        stored({
          status: 'active',
          cancelAtPeriodEnd: true,
          currentPeriodEnd: new Date('2027-01-22T00:00:00Z'),
        }),
      );
      expect(await service.view(user)).toMatchObject({
        available: false,
        plan: 'PAID',
        price: null,
        subscription: {
          status: 'active',
          currentPeriodEnd: '2027-01-22T00:00:00.000Z',
          cancelAtPeriodEnd: true,
        },
        canManage: true,
      });
    });

    it.each([
      [
        'inactive',
        () =>
          stripe.price.mockResolvedValueOnce({
            amount: 500,
            currency: 'eur',
            interval: 'month',
            active: false,
          }),
      ],
      ['unreadable', () => stripe.price.mockRejectedValueOnce(new Error('down'))],
    ])('is unavailable while the price is %s, for 5 minutes', async (_case, arrange) => {
      vi.useFakeTimers();
      try {
        arrange();
        expect((await service.view(user)).available).toBe(false);
        vi.advanceTimersByTime(299_000);
        expect((await service.view(user)).available).toBe(false);
        expect(stripe.price).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(2_000);
        expect((await service.view(user)).available).toBe(true);
        // A good price is kept an hour.
        vi.advanceTimersByTime(3_599_000);
        await service.view(user);
        expect(stripe.price).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('checkout and portal', () => {
    it('answers 503 while the plan is off, without touching Stripe', async () => {
      priceId = undefined;
      await expect(service.checkout(user, 'es')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      stripeOn = false;
      await expect(service.portal(user, 'es')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(stripe.createCustomer).not.toHaveBeenCalled();
    });

    it('answers 409 MENU_PLAN_ON when already paid', async () => {
      rows.set(USER, stored({ status: 'past_due' }));
      const error = await service.checkout(user, 'es').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'MENU_PLAN_ON' });
      expect(stripe.createCheckout).not.toHaveBeenCalled();
    });

    it.each(['active', 'incomplete', 'unpaid', 'paused'])(
      'answers 409 when Stripe still has a subscription that is %s',
      async (status) => {
        rows.set(USER, stored({ status: null }));
        stripe.subscriptions.mockResolvedValueOnce([
          { id: 'sub_old', status: 'canceled' },
          { id: 'sub_1', status },
        ]);
        const error = await service.checkout(user, 'es').catch((e: unknown) => e);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'MENU_PLAN_ON' });
        expect(stripe.subscriptions).toHaveBeenCalledWith('cus_1');
        expect(stripe.createCheckout).not.toHaveBeenCalled();
      },
    );

    it('sells again once every subscription has ended', async () => {
      rows.set(USER, stored({ status: 'canceled' }));
      stripe.subscriptions.mockResolvedValueOnce([
        { id: 'sub_a', status: 'canceled' },
        { id: 'sub_b', status: 'incomplete_expired' },
      ]);
      await expect(service.checkout(user, 'es')).resolves.toEqual({ url: 'https://checkout/1' });
    });

    it('makes the customer once and a subscription Checkout with the metadata', async () => {
      expect(await service.checkout(user, 'es')).toEqual({ url: 'https://checkout/1' });
      const metadata = { kind: 'menu-plan', userId: USER };
      expect(stripe.createCustomer).toHaveBeenCalledWith({
        email: 'pepe@x.test',
        name: 'Pepe',
        metadata,
      });
      expect(stripe.createCheckout).toHaveBeenCalledWith({
        mode: 'subscription',
        customer: 'cus_new',
        client_reference_id: USER,
        line_items: [{ price: 'price_menu', quantity: 1, tax_rates: ['txr_iva21'] }],
        metadata,
        subscription_data: { metadata },
        billing_address_collection: 'required',
        tax_id_collection: { enabled: true },
        customer_update: { address: 'auto', name: 'auto' },
        locale: 'es',
        success_url: 'https://menu.codeqlick.com/es/plan?billing=done',
        cancel_url: 'https://menu.codeqlick.com/es/plan?billing=canceled',
      });

      await service.checkout(user, 'en');
      expect(stripe.createCustomer).toHaveBeenCalledTimes(1);
    });

    it('opens the portal for a customer, and answers 409 without one', async () => {
      await expect(service.portal(user, 'en')).rejects.toBeInstanceOf(ConflictException);
      rows.set(USER, stored({ status: 'canceled' }));
      priceId = undefined;
      expect(await service.portal(user, 'en')).toEqual({ url: 'https://portal/1' });
      expect(stripe.portal).toHaveBeenCalledWith('cus_1', 'https://menu.codeqlick.com/en/plan');
    });
  });

  describe('sync', () => {
    beforeEach(() => {
      rows.set(USER, stored());
    });

    it('turns the plan on once, with its emails and log, and nothing on a repeat', async () => {
      subscriptions.set('sub_1', subscription('active'));
      // A Checkout Session names its subscription.
      await service.handle(
        event('checkout.session.completed', {
          subscription: 'sub_1',
          metadata: { kind: 'menu-plan' },
        }),
      );
      expect(rows.get(USER)).toMatchObject({
        status: 'active',
        stripeSubscriptionId: 'sub_1',
        amountCents: 500,
        currentPeriodEnd: new Date(1_900_000_000_000),
      });
      expect(rows.get(USER)!.since).toBeInstanceOf(Date);
      expect(sent.map((m) => m.to)).toEqual(['pepe@x.test', 'team@codeqlick.com']);
      expect(sent[0]!.subject).toBe('Tu plan de pago de Menu está activo');
      expect(sent[0]!.text).toContain('https://menu.codeqlick.com/es/plan');
      expect(sent[0]!.html).toBeTruthy();
      expect(activity.record).toHaveBeenCalledTimes(1);
      expect(activity.record).toHaveBeenCalledWith(
        { id: null, name: 'Stripe' },
        {
          action: 'menu.plan_changed',
          targetId: USER,
          targetLabel: 'pepe@x.test',
          details: { from: 'FREE', to: 'PAID' },
        },
      );

      sent.length = 0;
      await sync('active');
      await sync('past_due');
      expect(sent).toEqual([]);
      expect(activity.record).toHaveBeenCalledTimes(1);
    });

    it('says it ended when the plan turns off', async () => {
      rows.set(USER, stored({ status: 'active', stripeSubscriptionId: 'sub_1' }));
      await sync('canceled', 'sub_1', 'customer.subscription.deleted');
      expect(sent[0]!.subject).toBe('Tu plan de pago de Menu ha terminado');
      expect(sent[0]!.text).toContain('Tus cartas siguen en línea');
      expect(activity.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ details: { from: 'PAID', to: 'FREE' } }),
      );
    });

    it("doesn't let an older subscription's end replace the paying one", async () => {
      rows.set(USER, stored({ status: 'active', stripeSubscriptionId: 'sub_new' }));
      await sync('canceled', 'sub_old');
      expect(rows.get(USER)).toMatchObject({
        status: 'active',
        stripeSubscriptionId: 'sub_new',
      });
      expect(sent).toEqual([]);
    });

    it('takes a new subscription once the old one is over', async () => {
      rows.set(USER, stored({ status: 'canceled', stripeSubscriptionId: 'sub_old' }));
      await sync('active', 'sub_new');
      expect(rows.get(USER)).toMatchObject({ status: 'active', stripeSubscriptionId: 'sub_new' });
    });

    it('keeps the first of two paying subscriptions, so ending the second changes nothing', async () => {
      rows.set(USER, stored({ status: 'active', stripeSubscriptionId: 'sub_1' }));
      await sync('active', 'sub_2');
      await sync('canceled', 'sub_2');
      expect(rows.get(USER)).toMatchObject({ status: 'active', stripeSubscriptionId: 'sub_1' });
      expect(sent).toEqual([]);
    });

    it('finds the account by the customer', async () => {
      subscriptions.set('sub_1', subscription('active', 'sub_1', { kind: 'menu-plan' }));
      await service.handle(
        event('customer.subscription.created', { id: 'sub_1', metadata: { kind: 'menu-plan' } }),
      );
      expect(rows.get(USER)!.status).toBe('active');
    });

    it('cancels a Checkout paid after the account was deleted; other events are only logged', async () => {
      rows.clear();
      accounts.clear();
      await sync('active');
      expect(stripe.cancelSubscription).not.toHaveBeenCalled();
      await service.handle(
        event('checkout.session.completed', {
          subscription: 'sub_1',
          metadata: { kind: 'menu-plan' },
        }),
      );
      expect(stripe.cancelSubscription).toHaveBeenCalledWith('sub_1', 'codeqlick:account-deleted');
      expect(repository.createIfMissing).not.toHaveBeenCalled();
      // The team is told the first charge needs a refund.
      expect(sent.map((m) => m.to)).toEqual(['team@codeqlick.com']);
      expect(sent[0]!.subject).toBe('[codeqlick] Refund a Menu paid plan charge: sub_1');
      expect(sent[0]!.text).toContain('cus_1');
      expect(sent[0]!.text).toContain('refund its first charge');
      expect(logged.error).toHaveBeenCalledWith(expect.stringContaining('refund its first charge'));
    });

    it('only warns about an ended subscription that names no account', async () => {
      rows.clear();
      accounts.clear();
      await sync('canceled', 'sub_1', 'customer.subscription.deleted');
      await service.handle(
        event('checkout.session.completed', {
          subscription: 'sub_1',
          metadata: { kind: 'menu-plan' },
        }),
      );
      expect(logged.warn).toHaveBeenCalledTimes(2);
      expect(logged.error).not.toHaveBeenCalled();
      expect(stripe.cancelSubscription).not.toHaveBeenCalled();
      expect(sent).toEqual([]);
    });

    it('says nothing about a deletion cancel, even before the row is written', async () => {
      rows.set(USER, stored({ status: 'active', stripeSubscriptionId: 'sub_1' }));
      subscriptions.set('sub_1', {
        ...subscription('canceled'),
        cancellation_details: { comment: 'codeqlick:account-deleted' },
      } as unknown as StripeSubscription);
      await service.handle(
        event('customer.subscription.deleted', { id: 'sub_1', metadata: { kind: 'menu-plan' } }),
      );
      expect(rows.get(USER)!.status).toBe('canceled');
      expect(sent).toEqual([]);
      expect(activity.record).not.toHaveBeenCalled();
    });

    it('emails about a failed charge, found by the invoice metadata', async () => {
      rows.set(USER, stored({ status: 'past_due' }));
      await service.handle(
        event('invoice.payment_failed', {
          customer: 'cus_1',
          parent: { subscription_details: { metadata: { kind: 'menu-plan', userId: USER } } },
        }),
      );
      expect(sent.map((m) => m.to)).toEqual(['pepe@x.test', 'team@codeqlick.com']);
      expect(sent[0]!.subject).toBe('No hemos podido cobrar tu plan de Menu');
    });

    it.each(['canceled', 'unpaid', 'incomplete'])(
      'sends no "payment failed" email once the account is %s',
      async (status) => {
        rows.set(USER, stored({ status }));
        await service.handle(
          event('invoice.payment_failed', {
            customer: 'cus_1',
            parent: { subscription_details: { metadata: { kind: 'menu-plan', userId: USER } } },
          }),
        );
        expect(sent).toEqual([]);
      },
    );

    it('only logs a mail failure', async () => {
      mail.send.mockRejectedValueOnce(new Error('smtp'));
      await expect(sync('active')).resolves.toBeUndefined();
      expect(rows.get(USER)!.status).toBe('active');
    });
  });

  describe('account deletion', () => {
    it('does nothing at Stripe for an account without a row', async () => {
      stripeOn = false;
      await service.cancelForDeletion(USER);
      expect(stripe.subscriptions).not.toHaveBeenCalled();
    });

    it("cancels every open subscription of the account and its company's people", async () => {
      rows.set(USER, stored({ status: 'active', stripeSubscriptionId: 'sub_1' }));
      rows.set(PERSON, stored({ userId: PERSON, stripeCustomerId: 'cus_2' }));
      stripe.subscriptions
        .mockResolvedValueOnce([
          { id: 'sub_1', status: 'active' },
          { id: 'sub_old', status: 'canceled' },
          { id: 'sub_extra', status: 'past_due' },
        ])
        .mockResolvedValueOnce([{ id: 'sub_2', status: 'incomplete' }]);
      await service.cancelForDeletion(USER);
      expect(stripe.cancelSubscription.mock.calls).toEqual(
        ['sub_1', 'sub_extra', 'sub_2'].map((id) => [id, 'codeqlick:account-deleted']),
      );
      expect([...rows.values()].map((row) => row.status)).toEqual(['canceled', 'canceled']);

      // The webhook that follows sees no change, so no "ended" email.
      await sync('canceled', 'sub_1', 'customer.subscription.deleted');
      expect(sent).toEqual([]);
      expect(activity.record).not.toHaveBeenCalled();
    });

    it('expires the open Checkout pages before looking for subscriptions', async () => {
      rows.set(USER, stored());
      stripe.openCheckouts.mockResolvedValueOnce(['cs_1', 'cs_2']);
      await service.cancelForDeletion(USER);
      expect(stripe.openCheckouts).toHaveBeenCalledWith('cus_1');
      expect(stripe.expireCheckout.mock.calls).toEqual([['cs_1'], ['cs_2']]);
      expect(stripe.expireCheckout.mock.invocationCallOrder[1]).toBeLessThan(
        stripe.subscriptions.mock.invocationCallOrder[0]!,
      );
    });

    it("answers 503 when a page can't be expired", async () => {
      rows.set(USER, stored());
      stripe.openCheckouts.mockResolvedValueOnce(['cs_1']);
      stripe.expireCheckout.mockRejectedValueOnce(new Error('down'));
      await expect(service.cancelForDeletion(USER)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('lets the account go when Stripe no longer has its customer', async () => {
      rows.set(USER, stored({ status: 'active' }));
      const missing = Object.assign(new Error('No such customer'), { code: 'resource_missing' });
      stripe.openCheckouts.mockRejectedValueOnce(missing);
      stripe.subscriptions.mockRejectedValueOnce(missing);
      await expect(service.cancelForDeletion(USER)).resolves.toBeUndefined();
      expect(stripe.cancelSubscription).not.toHaveBeenCalled();
    });

    it('answers 503 when Stripe fails, and leaves the row as it was', async () => {
      rows.set(USER, stored({ status: 'active' }));
      stripe.subscriptions.mockResolvedValueOnce([{ id: 'sub_1', status: 'active' }]);
      stripe.cancelSubscription.mockRejectedValueOnce(new Error('down'));
      await expect(service.cancelForDeletion(USER)).rejects.toThrow(
        "We couldn't cancel your paid plan. Try again later",
      );
      expect(rows.get(USER)!.status).toBe('active');
    });

    it.each([null, 'active', 'unpaid'])(
      'answers 503 with Stripe off and a row whose status is %s',
      async (status) => {
        stripeOn = false;
        rows.set(USER, stored({ status }));
        await expect(service.cancelForDeletion(USER)).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
      },
    );

    it.each(['canceled', 'incomplete_expired'])(
      'lets the account go with Stripe off when the subscription is %s',
      async (status) => {
        stripeOn = false;
        rows.set(USER, stored({ status }));
        await expect(service.cancelForDeletion(USER)).resolves.toBeUndefined();
      },
    );
  });

  describe('webhook order', () => {
    // Only `handles` runs here, which needs none of their dependencies.
    const none = {} as never;
    const maintenance = new SiteMaintenanceService(none, none, none, none, none, none);
    const cloud = new CloudBillingService(none, none, none, none, none, none);
    const metadata = { kind: 'menu-plan', userId: USER };
    const events: Array<[string, Record<string, unknown>]> = [
      [
        'checkout.session.completed',
        { object: 'checkout.session', mode: 'subscription', metadata },
      ],
      ['customer.subscription.created', { metadata }],
      ['customer.subscription.updated', { metadata }],
      ['customer.subscription.deleted', { metadata }],
      ['invoice.payment_failed', { parent: { subscription_details: { metadata } } }],
    ];

    it.each(events)('gives a menu-plan %s to Menu', async (type, object) => {
      const menu = vi.spyOn(service, 'handle').mockResolvedValue(undefined);
      const purchases = {
        enabled: true,
        verify: (payload: Buffer) => JSON.parse(payload.toString()) as StripeEvent,
        handle: vi.fn(),
      };
      const others = [
        vi.spyOn(maintenance, 'handle').mockResolvedValue(undefined),
        vi.spyOn(cloud, 'handle').mockResolvedValue(undefined),
        purchases.handle,
      ];
      const controller = new StripeWebhookController(
        purchases as unknown as SitePurchasesService,
        cloud,
        maintenance,
        service,
      );
      await controller.stripe(
        { rawBody: Buffer.from(JSON.stringify({ type, data: { object } })) } as never,
        'sig',
      );
      expect(menu).toHaveBeenCalledTimes(1);
      for (const other of others) expect(other).not.toHaveBeenCalled();
    });

    it("leaves Cloud's and maintenance's events alone", () => {
      for (const kind of ['cloud-pro', 'site-maintenance']) {
        expect(
          service.handles(event('customer.subscription.updated', { metadata: { kind } })),
        ).toBe(false);
      }
    });
  });
});
