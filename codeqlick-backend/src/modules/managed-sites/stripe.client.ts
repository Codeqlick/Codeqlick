import { Injectable, NotFoundException } from '@nestjs/common';
import { Stripe } from 'stripe';
import { AppConfigService } from '../../config/app-config.service.js';

export type StripeEvent = Stripe.Event;
export type CheckoutSession = Stripe.Checkout.Session;
export type CheckoutParams = Stripe.Checkout.SessionCreateParams;
export type StripeSubscription = Stripe.Subscription;
export type StripeInvoice = Stripe.Invoice;

/** An invoice as the portal lists it. */
export interface CustomerInvoice {
  id: string;
  number: string | null;
  /** Unix seconds. */
  created: number;
  /** Cents, VAT included. */
  total: number;
  currency: string;
  status: string | null;
  hostedUrl: string | null;
}

/**
 * Stripe, for buying a preview online (architecture 8.2, decision 20): Checkout Sessions, the
 * webhook's signature and the invoices' PDFs. Off while STRIPE_SECRET_KEY or
 * STRIPE_WEBHOOK_SECRET is missing.
 */
@Injectable()
export class StripeClient {
  private client: Stripe | undefined;
  private readonly taxRates = new Map<number, Promise<string>>();

  constructor(private readonly config: AppConfigService) {}

  get enabled(): boolean {
    return this.config.stripe !== undefined;
  }

  /** The Checkout Session to pay on Stripe's page: its id and address. */
  async createCheckout(params: CheckoutParams): Promise<{ id: string; url: string }> {
    const session = await this.stripe().checkout.sessions.create(params);
    if (!session.url) throw new Error('Stripe returned a Checkout Session without its address');
    return { id: session.id, url: session.url };
  }

  /**
   * The id of the tax rate "IVA <percent> %" (added to the price, Spain), found among the
   * account's active rates or created once.
   */
  taxRate(percent: number): Promise<string> {
    let rate = this.taxRates.get(percent);
    if (!rate) {
      rate = this.findOrCreateTaxRate(percent);
      // A failure is retried on the next purchase.
      rate.catch(() => this.taxRates.delete(percent));
      this.taxRates.set(percent, rate);
    }
    return rate;
  }

  private async findOrCreateTaxRate(percent: number): Promise<string> {
    const stripe = this.stripe();
    for await (const rate of stripe.taxRates.list({ active: true, inclusive: false, limit: 100 })) {
      if (rate.display_name === 'IVA' && rate.percentage === percent && rate.country === 'ES') {
        return rate.id;
      }
    }
    const created = await stripe.taxRates.create({
      display_name: 'IVA',
      description: `IVA ${percent} % (España)`,
      percentage: percent,
      inclusive: false,
      country: 'ES',
      jurisdiction: 'ES',
      tax_type: 'vat',
    });
    return created.id;
  }

  /** The PDF of an invoice Stripe issued; `null` while it has none (a draft). */
  async invoicePdf(id: string): Promise<string | null> {
    const invoice = await this.stripe().invoices.retrieve(id);
    return invoice.invoice_pdf ?? null;
  }

  /** A price's amount, currency and interval (Cloud's PRO plan, decision 46). */
  async price(
    id: string,
  ): Promise<{ amount: number; currency: string; interval: string | null; active: boolean }> {
    const price = await this.stripe().prices.retrieve(id);
    return {
      amount: price.unit_amount ?? 0,
      currency: price.currency,
      interval: price.recurring?.interval ?? null,
      active: price.active,
    };
  }

  /** A new customer; its metadata names what it pays for. */
  async createCustomer(input: {
    email: string;
    name: string;
    metadata: Record<string, string>;
  }): Promise<string> {
    const customer = await this.stripe().customers.create(input);
    return customer.id;
  }

  /** Stripe's customer portal for one customer: its address. */
  async portal(customer: string, returnUrl: string): Promise<string> {
    const session = await this.stripe().billingPortal.sessions.create({
      customer,
      return_url: returnUrl,
    });
    return session.url;
  }

  /** A customer's latest invoices (the maintenance plan's card, decision 110). */
  async invoices(customer: string, limit = 12): Promise<CustomerInvoice[]> {
    const list = await this.stripe().invoices.list({ customer, limit });
    return list.data.map((invoice) => ({
      id: invoice.id ?? '',
      number: invoice.number ?? null,
      created: invoice.created,
      total: invoice.total,
      currency: invoice.currency,
      status: invoice.status ?? null,
      hostedUrl: invoice.hosted_invoice_url ?? null,
    }));
  }

  subscription(id: string): Promise<StripeSubscription> {
    return this.stripe().subscriptions.retrieve(id);
  }

  /**
   * What is left unused of the month a subscription paid last: its latest invoice's paid amount
   * (VAT included) by the share of the current period still to run.
   */
  async unused(id: string, now: Date): Promise<{ amountCents: number; currency: string }> {
    const subscription = await this.stripe().subscriptions.retrieve(id, {
      expand: ['latest_invoice'],
    });
    const invoice = subscription.latest_invoice;
    const period = subscription.items.data[0];
    if (!period) throw new Error(`Subscription ${id} has no period`);
    const paid = invoice && typeof invoice !== 'string' ? invoice.amount_paid : 0;
    const length = period.current_period_end - period.current_period_start;
    const left = length > 0 ? (period.current_period_end - now.getTime() / 1000) / length : 0;
    return {
      amountCents: Math.round(paid * Math.min(1, Math.max(0, left))),
      currency: subscription.currency,
    };
  }

  /** Every subscription of a customer, ended ones included (Menu's plan, on account deletion). */
  async subscriptions(customer: string): Promise<Array<{ id: string; status: string }>> {
    const found: Array<{ id: string; status: string }> = [];
    const list = this.stripe().subscriptions.list({ customer, status: 'all', limit: 100 });
    for await (const subscription of list) {
      found.push({ id: subscription.id, status: subscription.status });
    }
    return found;
  }

  /**
   * Ends a subscription at once, with no last invoice and no proration. `comment` stays on it
   * (`cancellation_details`), so whoever reads it later knows why it ended.
   */
  async cancelSubscription(id: string, comment: string): Promise<void> {
    await this.stripe().subscriptions.cancel(id, {
      invoice_now: false,
      prorate: false,
      cancellation_details: { comment },
    });
  }

  /** The ids of a customer's Checkout Sessions still open: each one could still be paid. */
  async openCheckouts(customer: string): Promise<string[]> {
    const found: string[] = [];
    const list = this.stripe().checkout.sessions.list({ customer, status: 'open', limit: 100 });
    for await (const session of list) found.push(session.id);
    return found;
  }

  /** Closes an open Checkout Session, so it can no longer be paid. */
  async expireCheckout(id: string): Promise<void> {
    await this.stripe().checkout.sessions.expire(id);
  }

  /** The webhook's event, once its signature is checked; throws when it doesn't match. */
  event(payload: Buffer, signature: string): StripeEvent {
    const { webhookSecret } = this.settings();
    return this.stripe().webhooks.constructEvent(payload, signature, webhookSecret);
  }

  private stripe(): Stripe {
    this.client ??= new Stripe(this.settings().secretKey);
    return this.client;
  }

  private settings(): { secretKey: string; webhookSecret: string } {
    const settings = this.config.stripe;
    if (!settings) throw new NotFoundException('Buying online is not available');
    return settings;
  }
}
