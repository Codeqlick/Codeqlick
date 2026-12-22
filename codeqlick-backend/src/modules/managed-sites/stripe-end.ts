import { ServiceUnavailableException, type Logger } from '@nestjs/common';
import type { StripeClient } from './stripe.client.js';

/**
 * Ending what Stripe charges for something that is being deleted (architecture 4.13 "Plans and
 * billing", decision 165): a Cloud team, a project with a maintenance plan or its website, or an
 * account. Each has a Stripe customer of its own, so everything that customer has ends.
 */

/** Why a subscription ended, kept on it at Stripe: what it paid for was deleted. */
export const ACCOUNT_DELETED = 'codeqlick:account-deleted';
export const TEAM_DELETED = 'codeqlick:team-deleted';
export const PROJECT_DELETED = 'codeqlick:project-deleted';
export const SITE_DELETED = 'codeqlick:site-deleted';

/** Whether a deletion of ours ended it: nobody is told it "ended". */
export function endedByDeletion(subscription: {
  cancellation_details?: { comment?: string | null } | null;
}): boolean {
  const comment = subscription.cancellation_details?.comment;
  return [ACCOUNT_DELETED, TEAM_DELETED, PROJECT_DELETED, SITE_DELETED].includes(comment ?? '');
}

/** A subscription that is over for good: there is nothing to cancel. */
export function subscriptionEnded(status: string | null): boolean {
  return status === 'canceled' || status === 'incomplete_expired';
}

/** The answer when Stripe can't cancel, so that nothing gets deleted. */
export function cancelFailed(): ServiceUnavailableException {
  return new ServiceUnavailableException("We couldn't cancel your paid plan. Try again later");
}

/**
 * Closes a customer's open Checkout pages, so none can be paid any more, and returns its
 * subscriptions not yet ended. Throws when Stripe fails.
 */
export async function closeCheckouts(
  stripe: StripeClient,
  customer: string,
  logger: Logger,
): Promise<Array<{ id: string; status: string }>> {
  // What Stripe lists for a stored customer; nothing when it no longer has that customer.
  const listed = async <T>(list: Promise<T[]>): Promise<T[]> => {
    try {
      return await list;
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'resource_missing') throw error;
      logger.warn(`Stripe has no customer ${customer}: nothing to cancel`);
      return [];
    }
  };
  // Pages first: one paid after the subscriptions were listed would charge for what is gone.
  for (const id of await listed(stripe.openCheckouts(customer))) await stripe.expireCheckout(id);
  return (await listed(stripe.subscriptions(customer))).filter(
    (subscription) => !subscriptionEnded(subscription.status),
  );
}

/**
 * Before a customer opens a new payment page: closes the earlier ones, so none is paid too, and
 * drops a first payment that failed (`incomplete`), so it can be tried again. True when a
 * subscription that can charge exists already: it is managed in the portal, not taken twice.
 */
export async function alreadySubscribed(
  stripe: StripeClient,
  customer: string,
  logger: Logger,
): Promise<boolean> {
  const open = await closeCheckouts(stripe, customer, logger);
  if (open.some(({ status }) => status !== 'incomplete')) return true;
  for (const { id } of open) await stripe.cancelSubscription(id, 'codeqlick:payment-restarted');
  return false;
}

/**
 * As `closeCheckouts`, and cancels at once, without refund or proration, what is not ended. True
 * when it cancelled any. `onCancelled` hears of each as it happens, so a later failure loses none.
 */
export async function cancelCustomer(
  stripe: StripeClient,
  customer: string,
  comment: string,
  logger: Logger,
  onCancelled?: (subscription: string) => void,
): Promise<boolean> {
  const open = await closeCheckouts(stripe, customer, logger);
  for (const subscription of open) {
    await stripe.cancelSubscription(subscription.id, comment);
    onCancelled?.(subscription.id);
  }
  return open.length > 0;
}

/**
 * Before the rows go: cancels what the customer pays, or throws 503 so that nothing is deleted.
 * `status` is the stored one, asked only when Stripe's keys are unset.
 */
export async function endBeforeDeletion(
  stripe: StripeClient,
  paid: { customer: string | null; status: string | null },
  comment: string,
  logger: Logger,
  onCancelled?: (subscription: string) => void,
): Promise<boolean> {
  const { customer, status } = paid;
  if (!customer) return false;
  if (!stripe.enabled) {
    if (status === null || subscriptionEnded(status)) return false;
    logger.error(`Customer ${customer} has a subscription and Stripe is off: nothing deleted`);
    throw cancelFailed();
  }
  try {
    return await cancelCustomer(stripe, customer, comment, logger, onCancelled);
  } catch (error) {
    logger.error(`Customer ${customer}: the subscription wasn't cancelled: ${String(error)}`);
    throw cancelFailed();
  }
}

/**
 * Once the rows are gone: looks again, for a Checkout page opened meanwhile. A failure can't undo
 * the deletion, so it is only logged.
 */
export async function endAfterDeletion(
  stripe: StripeClient,
  customer: string | null | undefined,
  comment: string,
  logger: Logger,
): Promise<void> {
  if (!customer || !stripe.enabled) return;
  try {
    await cancelCustomer(stripe, customer, comment, logger);
  } catch (error) {
    logger.error(
      `Customer ${customer} was deleted: check in Stripe that nothing charges it (${String(error)})`,
    );
  }
}
