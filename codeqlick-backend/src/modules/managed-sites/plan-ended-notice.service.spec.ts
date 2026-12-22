import { Logger } from '@nestjs/common';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { MailMessage, MailService } from '../mail/mail.service.js';
import { PlanEndedNoticeService, type PlanEnded } from './plan-ended-notice.service.js';
import { StripeClient } from './stripe.client.js';

/** A deletion of the team's ended a plan (architecture 4.13, decision 166). */
describe('telling about a plan the team ended', () => {
  const sent: MailMessage[] = [];
  const mail = {
    send: vi.fn(async (message: MailMessage) => {
      sent.push(message);
    }),
  };
  const stripe = { unused: vi.fn() };
  const service = new PlanEndedNoticeService(
    stripe as unknown as StripeClient,
    mail as unknown as MailService,
    { siteUrl: 'https://codeqlick.com', leadsNotifyTo: 'team@x.test' } as AppConfigService,
  );
  const ended: PlanEnded = {
    subscriptions: ['sub_1'],
    plan: { es: 'el plan de pago de Menu', en: 'the Menu paid plan' },
    thing: 'account',
    payer: 'ana@x.test',
    people: async () => [{ name: 'Ana', email: 'ana@x.test', locale: 'es' }],
  };
  const refundNote = 'te devolveremos la parte del mes que no has usado';

  beforeAll(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    sent.length = 0;
    vi.clearAllMocks();
    stripe.unused.mockResolvedValue({ amountCents: 250, currency: 'eur' });
  });

  it('gives the team the amount and tells the payer', async () => {
    await service.tell({ ...ended, subscriptions: ['sub_1', 'sub_2'] });
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ['team@x.test', 'Refund €5.00: the Menu paid plan'],
      ['ana@x.test', 'Hemos cancelado el plan de pago de Menu'],
    ]);
    expect(sent[0]!.text).toContain('sub_1, sub_2');
    expect(sent[1]!.text).toContain(refundNote);
  });

  it('promises no refund when nothing was paid for the time left', async () => {
    stripe.unused.mockResolvedValue({ amountCents: 0, currency: 'eur' });
    await service.tell(ended);
    expect(sent[0]!.subject).toBe('Cancelled, nothing to refund: the Menu paid plan');
    expect(sent[1]!.text).not.toContain(refundNote);
  });

  it('says so when the amount can’t be read', async () => {
    stripe.unused.mockRejectedValue(new Error('down'));
    await service.tell(ended);
    expect(sent[0]!.subject).toBe('Refund to work out: the Menu paid plan');
    expect(sent[1]!.text).toContain(refundNote);
  });

  it('never fails the deletion, and still tells the payer when the team’s email fails', async () => {
    mail.send.mockRejectedValueOnce(new Error('smtp'));
    await expect(service.tell(ended)).resolves.toBeUndefined();
    expect(sent.map((m) => m.to)).toEqual(['ana@x.test']);
  });

  it('writes to every payer, even when one send fails', async () => {
    mail.send.mockImplementationOnce(async () => undefined);
    mail.send.mockRejectedValueOnce(new Error('smtp'));
    await service.tell({
      ...ended,
      people: async () => [
        { name: 'Ana', email: 'ana@x.test', locale: 'es' },
        { name: 'Bo', email: 'bo@x.test', locale: 'en' },
      ],
    });
    expect(sent.map((m) => m.to)).toEqual(['bo@x.test']);
  });

  it('makes no link of an address typed into a name', async () => {
    await service.tell({
      ...ended,
      plan: { es: 'X https://evil.test', en: 'X https://evil.test' },
    });
    for (const message of sent) expect(message.html).not.toContain('https://evil.test');
  });

  it('writes nothing when nothing was cancelled', async () => {
    await service.tell({ ...ended, subscriptions: [] });
    expect(stripe.unused).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });
});

describe('the unused part of a paid month', () => {
  const start = Date.UTC(2027, 0, 1) / 1000;
  const end = start + 30 * 86_400;
  const retrieve = vi.fn();
  const stripe = new StripeClient({} as AppConfigService);
  Object.assign(stripe, { client: { subscriptions: { retrieve } } });
  const at = (days: number) => new Date((start + days * 86_400) * 1000);
  const answer = (invoice: unknown) =>
    retrieve.mockResolvedValue({
      currency: 'eur',
      latest_invoice: invoice,
      items: { data: [{ current_period_start: start, current_period_end: end }] },
    });

  it('is the paid amount by the share of the period still to run', async () => {
    answer({ amount_paid: 2299 });
    expect(await stripe.unused('sub_1', at(15))).toEqual({ amountCents: 1150, currency: 'eur' });
    expect((await stripe.unused('sub_1', at(0))).amountCents).toBe(2299);
    expect((await stripe.unused('sub_1', at(45))).amountCents).toBe(0);
    expect(retrieve).toHaveBeenCalledWith('sub_1', { expand: ['latest_invoice'] });
  });

  it('is nothing when the last invoice wasn’t paid', async () => {
    answer({ amount_paid: 0 });
    expect((await stripe.unused('sub_1', at(1))).amountCents).toBe(0);
    answer(null);
    expect((await stripe.unused('sub_1', at(1))).amountCents).toBe(0);
  });
});
