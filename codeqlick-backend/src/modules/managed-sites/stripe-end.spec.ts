import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelCustomer,
  endAfterDeletion,
  endBeforeDeletion,
  endedByDeletion,
  TEAM_DELETED,
} from './stripe-end.js';
import type { StripeClient } from './stripe.client.js';

/** What Stripe charges for something deleted ends first (decision 165). */
describe('ending subscriptions on deletion', () => {
  const calls: string[] = [];
  const stripe = {
    enabled: true,
    openCheckouts: vi.fn(async (_customer: string) => ['cs_1']),
    expireCheckout: vi.fn(async (id: string) => {
      calls.push(`expire ${id}`);
    }),
    subscriptions: vi.fn(async (_customer: string) => [
      { id: 'sub_old', status: 'canceled' },
      { id: 'sub_live', status: 'active' },
      { id: 'sub_unpaid', status: 'unpaid' },
    ]),
    cancelSubscription: vi.fn(async (id: string, comment: string) => {
      calls.push(`cancel ${id} ${comment}`);
    }),
  };
  const client = stripe as unknown as StripeClient;
  const logger = new Logger('test');
  const paid = { customer: 'cus_1', status: 'active' };

  beforeAll(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    calls.length = 0;
    stripe.enabled = true;
    vi.clearAllMocks();
  });

  it('closes the open pages first, then cancels what has not ended', async () => {
    await expect(endBeforeDeletion(client, paid, TEAM_DELETED, logger)).resolves.toBe(true);
    expect(calls).toEqual([
      'expire cs_1',
      `cancel sub_live ${TEAM_DELETED}`,
      `cancel sub_unpaid ${TEAM_DELETED}`,
    ]);
    expect(stripe.openCheckouts).toHaveBeenCalledWith('cus_1');
  });

  it('reports each cancellation as it happens, before a later one fails', async () => {
    const heard: string[] = [];
    stripe.cancelSubscription
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('down'));
    await expect(
      endBeforeDeletion(client, paid, TEAM_DELETED, logger, (id) => heard.push(id)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(heard).toEqual(['sub_live']);
  });

  it('says when there was nothing to cancel', async () => {
    stripe.subscriptions.mockResolvedValueOnce([{ id: 'sub_old', status: 'canceled' }]);
    await expect(cancelCustomer(client, 'cus_1', TEAM_DELETED, logger)).resolves.toBe(false);
    expect(stripe.cancelSubscription).not.toHaveBeenCalled();
  });

  it('calls nothing without a customer', async () => {
    const none = { customer: null, status: null };
    await expect(endBeforeDeletion(client, none, TEAM_DELETED, logger)).resolves.toBe(false);
    await endAfterDeletion(client, null, TEAM_DELETED, logger);
    expect(stripe.openCheckouts).not.toHaveBeenCalled();
  });

  it('goes on when Stripe no longer has the customer', async () => {
    const gone = Object.assign(new Error('gone'), { code: 'resource_missing' });
    stripe.openCheckouts.mockRejectedValueOnce(gone);
    stripe.subscriptions.mockRejectedValueOnce(gone);
    await expect(endBeforeDeletion(client, paid, TEAM_DELETED, logger)).resolves.toBe(false);
  });

  it('refuses the deletion when Stripe fails', async () => {
    stripe.cancelSubscription.mockRejectedValueOnce(new Error('down'));
    await expect(endBeforeDeletion(client, paid, TEAM_DELETED, logger)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('with Stripe off, refuses only while a subscription may be live', async () => {
    stripe.enabled = false;
    await expect(endBeforeDeletion(client, paid, TEAM_DELETED, logger)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    for (const status of [null, 'canceled', 'incomplete_expired']) {
      await expect(
        endBeforeDeletion(client, { customer: 'cus_1', status }, TEAM_DELETED, logger),
      ).resolves.toBe(false);
    }
    expect(stripe.openCheckouts).not.toHaveBeenCalled();
  });

  it('looks again after the deletion, and only logs a failure', async () => {
    await endAfterDeletion(client, 'cus_1', TEAM_DELETED, logger);
    expect(calls).toContain('expire cs_1');
    stripe.openCheckouts.mockRejectedValueOnce(new Error('down'));
    await expect(endAfterDeletion(client, 'cus_1', TEAM_DELETED, logger)).resolves.toBeUndefined();
    expect(Logger.prototype.error).toHaveBeenCalledOnce();
  });

  it('knows its own cancellations', () => {
    const by = (comment: string | null) => ({ cancellation_details: { comment } });
    expect(endedByDeletion(by(TEAM_DELETED))).toBe(true);
    expect(endedByDeletion(by('codeqlick:project-deleted'))).toBe(true);
    expect(endedByDeletion(by('codeqlick:account-deleted'))).toBe(true);
    expect(endedByDeletion(by('codeqlick:site-deleted'))).toBe(true);
    expect(endedByDeletion(by('too expensive'))).toBe(false);
    expect(endedByDeletion({})).toBe(false);
  });
});
