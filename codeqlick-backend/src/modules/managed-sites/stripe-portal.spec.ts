import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { StripeClient } from './stripe.client.js';

/** The customer portal with and without cancellation (architecture 4.13, decision 166). */
describe('Stripe’s customer portal', () => {
  let found: Array<Record<string, unknown>>;
  const api = {
    billingPortal: {
      sessions: { create: vi.fn() },
      configurations: { create: vi.fn(), list: vi.fn() },
    },
  };
  let stripe: StripeClient;

  const configuration = (id: string, cancel: boolean, metadata = 'portal-no-cancel') => ({
    id,
    metadata: { codeqlick: metadata },
    features: { subscription_cancel: { enabled: cancel } },
  });
  const sent = () => api.billingPortal.sessions.create.mock.lastCall?.[0] as object;

  beforeEach(() => {
    vi.resetAllMocks();
    found = [];
    api.billingPortal.sessions.create.mockResolvedValue({ url: 'https://portal/1' });
    api.billingPortal.configurations.create.mockResolvedValue({ id: 'bpc_new' });
    api.billingPortal.configurations.list.mockImplementation(() => ({
      async *[Symbol.asyncIterator]() {
        yield* found;
      },
    }));
    stripe = new StripeClient({} as AppConfigService);
    Object.assign(stripe, { client: api });
  });

  it('uses the account’s default portal when cancelling is allowed', async () => {
    expect(await stripe.portal('cus_1', 'https://back')).toBe('https://portal/1');
    expect(sent()).toEqual({ customer: 'cus_1', return_url: 'https://back' });
    expect(api.billingPortal.configurations.list).not.toHaveBeenCalled();
  });

  it('makes the configuration without cancellation once', async () => {
    await stripe.portal('cus_1', 'https://back', { cancellable: false });
    await stripe.portal('cus_2', 'https://back', { cancellable: false });
    expect(sent()).toMatchObject({ configuration: 'bpc_new' });
    expect(api.billingPortal.configurations.create).toHaveBeenCalledTimes(1);
    expect(api.billingPortal.configurations.create.mock.lastCall?.[0]).toMatchObject({
      features: {
        subscription_cancel: { enabled: false },
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
      },
      metadata: { codeqlick: 'portal-no-cancel' },
    });
  });

  it('reuses its own, never one that lets cancel', async () => {
    found = [
      configuration('bpc_default', true, 'other'),
      configuration('bpc_changed', true),
      configuration('bpc_ours', false),
    ];
    await stripe.portal('cus_1', 'https://back', { cancellable: false });
    expect(sent()).toMatchObject({ configuration: 'bpc_ours' });
    expect(api.billingPortal.configurations.create).not.toHaveBeenCalled();
  });

  it('looks the configuration up again after Stripe refuses it', async () => {
    api.billingPortal.sessions.create.mockRejectedValueOnce(new Error('inactive configuration'));
    await expect(stripe.portal('cus_1', 'https://back', { cancellable: false })).rejects.toThrow(
      'inactive configuration',
    );
    await stripe.portal('cus_1', 'https://back', { cancellable: false });
    expect(api.billingPortal.configurations.list).toHaveBeenCalledTimes(2);
  });

  it('opens no portal when it can’t be made, and tries again later', async () => {
    api.billingPortal.configurations.create.mockRejectedValueOnce(new Error('no permission'));
    await expect(stripe.portal('cus_1', 'https://back', { cancellable: false })).rejects.toThrow(
      'no permission',
    );
    expect(api.billingPortal.sessions.create).not.toHaveBeenCalled();
    await stripe.portal('cus_1', 'https://back', { cancellable: false });
    expect(sent()).toMatchObject({ configuration: 'bpc_new' });
  });
});
