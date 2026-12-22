import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { Stripe } from 'stripe';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import {
  StripeClient,
  type CheckoutParams,
  type StripeSubscription,
} from '../src/modules/managed-sites/stripe.client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const WEBHOOK_SECRET = vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_e2e';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_e2e_menu_plan';
  process.env.STRIPE_MENU_PRICE_ID = 'price_menu';
  return 'whsec_e2e_menu_plan';
});

const signer = new Stripe('sk_test_e2e');
const tag = randomUUID().slice(0, 8);
const password = 'menu-plan-password-2';
const email = `e2e-mpstripe-${tag}@codeqlick.test`;

function signed(type: string, object: Record<string, unknown>) {
  const payload = JSON.stringify({
    id: `evt_${randomUUID().replaceAll('-', '')}`,
    object: 'event',
    type,
    data: { object },
  });
  const signature = signer.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return { payload, signature };
}

// Architecture 4.20, 3e, with Stripe's client faked: buying the plan, following the webhook and
// cancelling it when the account is deleted.
describe("Menu's paid plan through Stripe (e2e)", () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let auth: { Authorization: string };
  let userId = '';
  let ip = 0;
  const sent: MailMessage[] = [];
  const checkouts: CheckoutParams[] = [];
  const subscriptions = new Map<string, StripeSubscription>();
  const cancelled: string[] = [];
  const expired: string[] = [];

  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.14.${tag.charCodeAt(0)}.${++ip}` });
  const post = (path: string, body: object) =>
    request(server()).post(`/v1/menus/plan${path}`).set(auth).set(from()).send(body);
  const webhook = async (type: string, object: Record<string, unknown>) => {
    const { payload, signature } = signed(type, object);
    await request(server())
      .post('/v1/payments/stripe')
      .set('stripe-signature', signature)
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(200);
  };
  const stripeSays = (status: string) =>
    subscriptions.set(`sub_${tag}`, {
      id: `sub_${tag}`,
      status,
      customer: `cus_${tag}`,
      cancel_at_period_end: false,
      metadata: { kind: 'menu-plan', userId },
      items: {
        data: [
          {
            current_period_end: 1_900_000_000,
            quantity: 1,
            price: { unit_amount: 500, recurring: { interval: 'month', interval_count: 1 } },
          },
        ],
      },
    } as unknown as StripeSubscription);
  const metadata = () => ({ kind: 'menu-plan', userId });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bufferLogs: true,
      rawBody: true,
    });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const stripe = app.get(StripeClient);
    vi.spyOn(stripe, 'taxRate').mockResolvedValue('txr_iva21');
    vi.spyOn(stripe, 'price').mockResolvedValue({
      amount: 500,
      currency: 'eur',
      interval: 'month',
      active: true,
    });
    vi.spyOn(stripe, 'createCustomer').mockResolvedValue(`cus_${tag}`);
    vi.spyOn(stripe, 'createCheckout').mockImplementation((params) => {
      checkouts.push(params);
      return Promise.resolve({ id: `cs_${tag}`, url: 'https://checkout.stripe.com/menu' });
    });
    vi.spyOn(stripe, 'portal').mockResolvedValue('https://billing.stripe.com/menu');
    vi.spyOn(stripe, 'subscription').mockImplementation((id) =>
      Promise.resolve(subscriptions.get(id)!),
    );
    vi.spyOn(stripe, 'subscriptions').mockImplementation(() =>
      Promise.resolve([...subscriptions.values()].map(({ id, status }) => ({ id, status }))),
    );
    vi.spyOn(stripe, 'cancelSubscription').mockImplementation((id, comment) => {
      cancelled.push(id);
      const found = subscriptions.get(id);
      if (found) {
        found.status = 'canceled';
        found.cancellation_details = { comment } as StripeSubscription['cancellation_details'];
      }
      return Promise.resolve();
    });
    vi.spyOn(stripe, 'openCheckouts').mockResolvedValue(['cs_left_open']);
    vi.spyOn(stripe, 'expireCheckout').mockImplementation((id) => {
      expired.push(id);
      return Promise.resolve();
    });
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message) => {
      sent.push(message);
      return Promise.resolve();
    });
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const user = await prisma.user.create({
      data: {
        email,
        name: 'Pepe',
        role: Role.CLIENT,
        passwordHash,
        locale: 'ES',
        registeredAt: new Date(),
      },
    });
    userId = user.id;
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: user.name, role: user.role });
    auth = { Authorization: `Bearer ${token}` };
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany({ where: { email } });
    await app?.close();
  });

  it('sells the plan, follows Stripe and cancels it with the account', async () => {
    const view = () => request(server()).get('/v1/menus/plan').set(auth).set(from()).expect(200);
    expect((await view()).body).toMatchObject({
      available: true,
      plan: 'FREE',
      price: { amountCents: 500, currency: 'eur', interval: 'month', vatPercent: 21 },
      canManage: false,
    });
    await post('/portal', { locale: 'es' }).expect(409);
    const checkout = await post('/checkout', { locale: 'es' }).expect(200);
    expect(checkout.body).toEqual({ url: 'https://checkout.stripe.com/menu' });
    expect(checkouts[0]).toMatchObject({
      mode: 'subscription',
      customer: `cus_${tag}`,
      metadata: metadata(),
      subscription_data: { metadata: metadata() },
    });

    stripeSays('active');
    await webhook('checkout.session.completed', {
      object: 'checkout.session',
      mode: 'subscription',
      subscription: `sub_${tag}`,
      metadata: metadata(),
    });
    await webhook('customer.subscription.updated', { id: `sub_${tag}`, metadata: metadata() });
    expect((await view()).body).toMatchObject({
      plan: 'PAID',
      subscription: {
        status: 'active',
        currentPeriodEnd: new Date(1_900_000_000_000).toISOString(),
        cancelAtPeriodEnd: false,
      },
      canManage: true,
    });
    expect(sent.map((m) => m.to)).toEqual([email, 'hello@codeqlick.com']);
    const log = await prisma.activityLog.findMany({
      where: { action: 'menu.plan_changed', targetId: userId },
    });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actorName: 'Stripe',
      targetType: 'menu',
      details: { from: 'FREE', to: 'PAID' },
    });

    expect((await post('/checkout', { locale: 'es' }).expect(409)).body.code).toBe('MENU_PLAN_ON');
    expect((await post('/portal', { locale: 'en' }).expect(200)).body).toEqual({
      url: 'https://billing.stripe.com/menu',
    });

    sent.length = 0;
    await webhook('invoice.payment_failed', {
      customer: `cus_${tag}`,
      parent: { subscription_details: { metadata: metadata() } },
    });
    expect(sent.map((m) => m.subject)[0]).toBe('No hemos podido cobrar tu plan de Menu');

    sent.length = 0;
    // Closed before paying; the deletion closes what is open then.
    expect(expired).toEqual(['cs_left_open']);
    expired.length = 0;
    await request(server())
      .delete('/v1/auth/me')
      .set(auth)
      .set(from())
      .send({ password })
      .expect(204);
    expect(expired).toEqual(['cs_left_open']);
    expect(cancelled).toEqual([`sub_${tag}`]);
    expect(await prisma.menuSubscription.count({ where: { userId } })).toBe(0);
    await webhook('customer.subscription.deleted', { id: `sub_${tag}`, metadata: metadata() });
    // The goodbye email only: nothing about the plan.
    expect(sent.filter((m) => m.subject.includes('Menu'))).toEqual([]);

    // A Checkout page left open through the deletion is paid: it is cancelled at once.
    sent.length = 0;
    stripeSays('active');
    await webhook('checkout.session.completed', {
      object: 'checkout.session',
      mode: 'subscription',
      subscription: `sub_${tag}`,
      metadata: metadata(),
    });
    expect(cancelled).toEqual([`sub_${tag}`, `sub_${tag}`]);
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ['hello@codeqlick.com', `[codeqlick] Refund a Menu paid plan charge: sub_${tag}`],
    ]);
  });
});
