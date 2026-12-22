/** Pure helpers of Menu's plan page (architecture 4.20, 3e). */
import type { MenuPlanView } from './menu';

/**
 * What the plan page says about the account:
 * - `free`: the free plan;
 * - `renewing`: paid, with a next renewal;
 * - `ending`: paid and cancelled, on until the end date;
 * - `pastDue`: paid while Stripe retries a failed charge;
 * - `failed`: a payment didn't go through and the account is free.
 */
export type MenuPlanState = 'free' | 'renewing' | 'ending' | 'pastDue' | 'failed';

export function menuPlanState({ plan, subscription }: MenuPlanView): MenuPlanState {
  const status = subscription?.status;
  if (plan === 'PAID') {
    if (status === 'past_due') return 'pastDue';
    return subscription?.cancelAtPeriodEnd ? 'ending' : 'renewing';
  }
  return hasOpenSubscription(subscription) ? 'failed' : 'free';
}

/** A subscription Stripe hasn't ended: the API refuses to open a second one. */
function hasOpenSubscription(subscription: MenuPlanView['subscription']): boolean {
  return !!subscription && !['canceled', 'incomplete_expired'].includes(subscription.status);
}

/**
 * The buttons of the plan page. "Upgrade" for a free account while the plan can be bought;
 * "Manage the plan" for a paid one, or one with a payment to sort out (which gets no "Upgrade":
 * its subscription is still open). Just back from paying (`justPaid`), a still free account is not
 * offered a second subscription. The same when checkout was refused because Stripe already has one
 * (`alreadyOpen`), which can then be managed.
 */
export function menuPlanButtons(
  view: MenuPlanView,
  { justPaid = false, alreadyOpen = false }: { justPaid?: boolean; alreadyOpen?: boolean } = {},
): { upgrade: boolean; manage: boolean } {
  const state = menuPlanState(view);
  return {
    upgrade:
      view.plan === 'FREE' && view.available && !justPaid && !alreadyOpen && state === 'free',
    manage: view.canManage && (view.plan === 'PAID' || state === 'failed' || alreadyOpen),
  };
}
