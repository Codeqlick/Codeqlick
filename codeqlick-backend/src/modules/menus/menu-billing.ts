/**
 * Menu's paid plan as Stripe sees it (architecture 4.20, 3e). Pure, tested on its own.
 */
import { monthlyAmountCents, type BilledItem } from '../../common/monthly-amount.js';
import type { MenuPlan } from './menu-limits.js';

/** Metadata that marks a Checkout Session, a customer or a subscription as Menu's plan. */
export const MENU_PLAN_KIND = 'menu-plan';

/**
 * Left on a subscription cancelled because its account was deleted (Stripe's
 * `cancellation_details.comment`): the webhook sends nothing about its end.
 */
export const MENU_DELETION_COMMENT = 'codeqlick:account-deleted';

/** Stripe statuses that keep the account paid (`past_due`: Stripe is retrying the charge). */
export const MENU_PAID_STATUSES = ['active', 'trialing', 'past_due'];

/** The plan of an account from the stored status of its subscription; none is free. */
export function menuPlanOf(status: string | null | undefined): MenuPlan {
  return status && MENU_PAID_STATUSES.includes(status) ? 'PAID' : 'FREE';
}

/** A subscription that is over for good: there is nothing to cancel. */
export function subscriptionEnded(status: string | null): boolean {
  return status === 'canceled' || status === 'incomplete_expired';
}

/** The stored fields of an account's plan from Stripe's subscription. */
export function menuSubscriptionState(subscription: {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  items: { data: Array<{ current_period_end: number } & BilledItem> };
}): {
  status: string;
  stripeSubscriptionId: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  amountCents: number | null;
} {
  const ends = subscription.items.data.map((item) => item.current_period_end);
  return {
    status: subscription.status,
    stripeSubscriptionId: subscription.id,
    currentPeriodEnd: ends.length > 0 ? new Date(Math.max(...ends) * 1000) : null,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    amountCents: monthlyAmountCents(subscription.items.data),
  };
}
