import { ConflictException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { toApiLocale, type ApiLocale } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { MenuSubscription } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { MailService } from '../mail/mail.service.js';
import { eventKind } from '../managed-sites/site-maintenance.js';
import {
  StripeClient,
  type StripeEvent,
  type StripeSubscription,
} from '../managed-sites/stripe.client.js';
import type { Payer } from '../managed-sites/plan-ended-emails.js';
import { cancelCustomer, cancelFailed, closeCheckouts } from '../managed-sites/stripe-end.js';
import {
  menuPlanOwnerEmail,
  menuPlanRefundEmail,
  menuPlanTeamEmail,
  type MenuPlanEmailKind,
} from './menu-billing-emails.js';
import {
  MENU_DELETION_COMMENT,
  MENU_PLAN_KIND,
  menuPlanOf,
  menuSubscriptionState,
  subscriptionEnded,
} from './menu-billing.js';
import { MenuBillingRepository } from './menu-billing.repository.js';
import { MENU_PLANS, type MenuPlan, type MenuPlanLimits } from './menu-limits.js';

export interface MenuPlanPrice {
  amountCents: number;
  currency: string;
  interval: string | null;
  vatPercent: number;
}

/** The caller's plan (the Menu app's plan page). */
export interface MenuPlanView {
  /** Stripe's keys and STRIPE_MENU_PRICE_ID set, price readable and active. */
  available: boolean;
  plan: MenuPlan;
  price: MenuPlanPrice | null;
  subscription: {
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  /** There is a Stripe customer and Stripe is on: the portal can be opened. */
  canManage: boolean;
  limits: Record<MenuPlan, MenuPlanLimits>;
}

/** The plan as anyone may see it. */
export type MenuPlanOffer = Pick<MenuPlanView, 'available' | 'price' | 'limits'>;

const PRICE_CACHE_MS = 3_600_000;
/** An inactive or unreadable price is asked for again sooner. */
const NO_PRICE_CACHE_MS = 300_000;
const STRIPE_ACTOR = { id: null, name: 'Stripe' };

/**
 * Menu's paid plan (architecture 4.20, 3e): one Stripe subscription per account, made through
 * Checkout and managed in Stripe's customer portal. The webhook sets the account's state from the
 * subscription Stripe says it has, read again on each event; deleting the account cancels it first.
 */
@Injectable()
export class MenuBillingService {
  private readonly logger = new Logger(MenuBillingService.name);
  private priceCache?: { until: number; value: MenuPlanPrice | null };

  constructor(
    private readonly repository: MenuBillingRepository,
    private readonly stripe: StripeClient,
    private readonly activity: ActivityService,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  private async price(): Promise<MenuPlanPrice | null> {
    const id = this.config.menuPriceId;
    if (!id) return null;
    if (this.priceCache && Date.now() < this.priceCache.until) return this.priceCache.value;
    let value: MenuPlanPrice | null = null;
    try {
      const price = await this.stripe.price(id);
      if (price.active) {
        value = {
          amountCents: price.amount,
          currency: price.currency,
          interval: price.interval,
          vatPercent: this.config.siteVatPercent,
        };
      }
    } catch (error) {
      this.logger.error(`The Menu plan's price couldn't be read from Stripe: ${String(error)}`);
    }
    this.priceCache = { until: Date.now() + (value ? PRICE_CACHE_MS : NO_PRICE_CACHE_MS), value };
    return value;
  }

  /** For the landing (`GET /menus/plan/offer`): nothing of anyone's. */
  async offer(): Promise<MenuPlanOffer> {
    const price = await this.price();
    return { available: price !== null, price, limits: MENU_PLANS };
  }

  async view(user: AuthUser): Promise<MenuPlanView> {
    const [row, price] = await Promise.all([this.repository.find(user.id), this.price()]);
    return {
      available: price !== null,
      plan: menuPlanOf(row?.status),
      price,
      subscription: row?.status
        ? {
            status: row.status,
            currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
            cancelAtPeriodEnd: row.cancelAtPeriodEnd,
          }
        : null,
      canManage: row !== null && this.stripe.enabled,
      limits: MENU_PLANS,
    };
  }

  async checkout(user: AuthUser, locale: ApiLocale): Promise<{ url: string }> {
    const priceId = this.config.menuPriceId;
    if (!priceId || !(await this.price())) {
      throw new ServiceUnavailableException('The paid plan is not available yet');
    }
    const row = await this.repository.find(user.id);
    if (menuPlanOf(row?.status) === 'PAID') throw planOn();
    const metadata = { kind: MENU_PLAN_KIND, userId: user.id };
    let customer = row?.stripeCustomerId;
    if (!customer) {
      const created = await this.stripe.createCustomer({
        email: user.email,
        name: user.name,
        metadata,
      });
      // Two requests at once: the one stored first is the account's.
      customer = (await this.repository.createIfMissing(user.id, created)).stripeCustomerId;
    }
    // An earlier page is closed, and one paid whose webhook hasn't arrived isn't paid twice.
    if ((await closeCheckouts(this.stripe, customer, this.logger)).length > 0) throw planOn();
    const vat = this.config.siteVatPercent;
    const taxRates = vat > 0 ? [await this.stripe.taxRate(vat)] : [];
    const back = this.planUrl(locale);
    const session = await this.stripe.createCheckout({
      mode: 'subscription',
      customer,
      client_reference_id: user.id,
      line_items: [
        { price: priceId, quantity: 1, ...(taxRates.length > 0 ? { tax_rates: taxRates } : {}) },
      ],
      metadata,
      subscription_data: { metadata },
      billing_address_collection: 'required',
      tax_id_collection: { enabled: true },
      customer_update: { address: 'auto', name: 'auto' },
      locale: locale === 'es' ? 'es' : 'en',
      success_url: `${back}?billing=done`,
      cancel_url: `${back}?billing=canceled`,
    });
    return { url: session.url };
  }

  /** Needs Stripe's keys only: a subscriber keeps the portal when sales are off. */
  async portal(user: AuthUser, locale: ApiLocale): Promise<{ url: string }> {
    if (!this.stripe.enabled) {
      throw new ServiceUnavailableException('The paid plan is not available yet');
    }
    const row = await this.repository.find(user.id);
    if (!row) throw new ConflictException('There is no paid plan to manage');
    return { url: await this.stripe.portal(row.stripeCustomerId, this.planUrl(locale)) };
  }

  // ── Account deletion ───────────────────────────────────────────────────────────────────────

  /**
   * Before an account is deleted: closes the open Checkout pages and cancels at once, without
   * refund or proration, every subscription not yet ended of every account the deletion removes.
   * Throws 503, so nothing is deleted, when that can't be done.
   */
  async cancelForDeletion(
    userId: string,
    onCancelled?: (payer: Payer, subscription: string) => void,
  ): Promise<void> {
    const rows = await this.repository.removedWith(userId);
    if (rows.length === 0) return;
    if (!this.stripe.enabled) {
      if (rows.every((row) => subscriptionEnded(row.status))) return;
      this.logger.error(`Account ${userId} has a Menu plan and Stripe is off: not deleted`);
      throw cancelFailed();
    }
    try {
      for (const row of rows) {
        await this.cancelAll(row, (subscription) => onCancelled?.(row.user, subscription));
      }
    } catch (error) {
      this.logger.error(`Account ${userId}: the Menu plan wasn't cancelled: ${String(error)}`);
      throw cancelFailed();
    }
  }

  private async cancelAll(
    row: MenuSubscription,
    onCancelled: (subscription: string) => void,
  ): Promise<void> {
    const cancelled = await cancelCustomer(
      this.stripe,
      row.stripeCustomerId,
      MENU_DELETION_COMMENT,
      this.logger,
      onCancelled,
    );
    if (!cancelled) return;
    await this.repository.change(row.userId, () => ({
      status: 'canceled',
      cancelAtPeriodEnd: false,
    }));
  }

  // ── Stripe's webhook ───────────────────────────────────────────────────────────────────────

  /** Whether an event is about Menu's plan, by its metadata. */
  handles(event: StripeEvent): boolean {
    const object = event.data.object as Parameters<typeof eventKind>[0];
    return eventKind(object) === MENU_PLAN_KIND;
  }

  async handle(event: StripeEvent): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const id =
          typeof session.subscription === 'string'
            ? session.subscription
            : session.subscription?.id;
        if (id) await this.sync(await this.stripe.subscription(id), true);
        return;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        // Read again: events can arrive out of order, Stripe's current state can't.
        await this.sync(await this.stripe.subscription(event.data.object.id), false);
        return;
      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        const userId = invoice.parent?.subscription_details?.metadata?.userId;
        const customer =
          typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;
        const row = await this.rowFor(userId, customer);
        // Once the plan is over, its "ended" email has said so.
        if (row && menuPlanOf(row.status) === 'PAID') await this.tell(row, 'failed');
        return;
      }
      default:
        return;
    }
  }

  private async sync(subscription: StripeSubscription, checkout: boolean): Promise<void> {
    const metadata = subscription.metadata ?? {};
    if (metadata.kind !== MENU_PLAN_KIND) return;
    const customer =
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id;
    let row = await this.rowFor(metadata.userId, customer);
    if (!row && metadata.userId && (await this.repository.account(metadata.userId))) {
      row = await this.repository.createIfMissing(metadata.userId, customer);
    }
    if (!row) {
      const unknown = `Menu plan subscription ${subscription.id} names no account`;
      // Expected after a deletion, which cancels before the account goes.
      if (subscriptionEnded(subscription.status)) this.logger.warn(unknown);
      // A Checkout page left open through the account's deletion: nobody must be charged.
      else if (checkout && metadata.userId) await this.refuse(subscription.id, customer);
      else this.logger.error(unknown);
      return;
    }

    const state = menuSubscriptionState(subscription);
    const isPaid = menuPlanOf(state.status) === 'PAID';
    const changed = await this.repository.change(row.userId, (current) => {
      const wasPaid = menuPlanOf(current.status) === 'PAID';
      // Another subscription's events don't touch the one that is paying.
      if (
        wasPaid &&
        current.stripeSubscriptionId &&
        current.stripeSubscriptionId !== subscription.id
      ) {
        if (isPaid) {
          this.logger.error(
            `Account ${current.userId} pays two Menu plans: cancel and refund ${subscription.id} (${current.stripeSubscriptionId} stays)`,
          );
        }
        return null;
      }
      return {
        ...state,
        stripeCustomerId: customer,
        ...(isPaid && !wasPaid ? { since: new Date() } : {}),
      };
    });
    if (!changed?.after) return;
    const from = menuPlanOf(changed.before.status);
    const to = menuPlanOf(changed.after.status);
    if (from === to) return;
    // Ended by an account deletion: nothing to tell, whether or not the row was written first.
    const deleted = subscription.cancellation_details?.comment === MENU_DELETION_COMMENT;
    if (deleted && to === 'FREE') return;
    const account = await this.repository.account(row.userId);
    await this.activity.record(STRIPE_ACTOR, {
      action: 'menu.plan_changed',
      targetId: row.userId,
      targetLabel: account?.email,
      details: { from, to },
    });
    await this.tell(changed.after, to === 'PAID' ? 'active' : 'ended');
  }

  /** Cancels a subscription paid for a deleted account and asks the team to refund it. */
  private async refuse(subscriptionId: string, customerId: string): Promise<void> {
    await this.stripe.cancelSubscription(subscriptionId, MENU_DELETION_COMMENT);
    this.logger.error(
      `Cancelled ${subscriptionId}: its account no longer exists; refund its first charge`,
    );
    try {
      await this.mail.send(
        menuPlanRefundEmail({
          to: this.config.leadsNotifyTo,
          subscriptionId,
          customerId,
          siteUrl: this.config.siteUrl,
        }),
      );
    } catch (error) {
      this.logger.error(
        `The refund email for ${subscriptionId} couldn't be sent: ${String(error)}`,
      );
    }
  }

  /** The account's row, by the account the metadata names, then by the Stripe customer. */
  private async rowFor(
    userId: string | undefined,
    customer: string | undefined,
  ): Promise<MenuSubscription | null> {
    return (
      (userId ? await this.repository.find(userId) : null) ??
      (customer ? await this.repository.findByCustomer(customer) : null)
    );
  }

  /** The account and the team inbox. Mail failures are only logged. */
  private async tell(row: MenuSubscription, kind: MenuPlanEmailKind): Promise<void> {
    const siteUrl = this.config.siteUrl;
    try {
      const account = await this.repository.account(row.userId);
      if (!account) return;
      const locale = toApiLocale(account.locale);
      await this.mail.send(
        menuPlanOwnerEmail({
          to: account.email,
          name: account.name,
          locale,
          kind,
          periodEnd: row.currentPeriodEnd,
          url: this.planUrl(locale),
          siteUrl,
        }),
      );
      await this.mail.send(
        menuPlanTeamEmail({
          to: this.config.leadsNotifyTo,
          kind,
          account,
          status: row.status ?? '—',
          periodEnd: row.currentPeriodEnd,
          adminUrl: `${siteUrl}/es/admin/menus`,
          siteUrl,
        }),
      );
    } catch (error) {
      this.logger.error(`Account ${row.userId}: the plan email couldn't be sent: ${String(error)}`);
    }
  }

  private planUrl(locale: ApiLocale): string {
    return `${this.config.webappUrl('menu')}/${locale}/plan`;
  }
}

function planOn(): ConflictException {
  return new ConflictException({
    message: 'You already have the paid plan',
    code: 'MENU_PLAN_ON',
  });
}
