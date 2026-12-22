import { Injectable, Logger } from '@nestjs/common';
import type { ApiLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { MailService } from '../mail/mail.service.js';
import {
  planEndedClientEmail,
  planEndedTeamEmail,
  type DeletedThing,
  type PlanName,
  type Unused,
} from './plan-ended-emails.js';
import { StripeClient } from './stripe.client.js';

export interface PlanEnded {
  /** The subscriptions just cancelled; nothing is sent when there are none. */
  subscriptions: string[];
  plan: PlanName;
  thing: DeletedThing;
  /** Who paid, for the team: a client's name or an account's email. */
  payer: string;
  people: () => Promise<Array<{ name: string; email: string; locale: ApiLocale }>>;
}

/** Tells the payer and the team that a deletion of the team's ended a plan (decision 166). */
@Injectable()
export class PlanEndedNoticeService {
  private readonly logger = new Logger(PlanEndedNoticeService.name);

  constructor(
    private readonly stripe: StripeClient,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  /** Never throws: the plan is already cancelled, and the deletion goes on. */
  async tell(ended: PlanEnded, now = new Date()): Promise<void> {
    const { subscriptions, plan, thing } = ended;
    if (subscriptions.length === 0) return;
    const unused = await this.unused(subscriptions, now);
    const site = this.config.siteUrl;
    // The team first: it is the one that has to refund.
    await this.attempt(plan, async () => {
      await this.mail.send(
        planEndedTeamEmail(
          this.config.leadsNotifyTo,
          plan,
          thing,
          ended.payer,
          unused,
          subscriptions,
          site,
        ),
      );
    });
    // One by one: a failed send doesn't cost the others theirs.
    await this.attempt(plan, async () => {
      for (const person of await ended.people()) {
        await this.attempt(plan, () =>
          this.mail.send(planEndedClientEmail(person, plan, thing, unused, site)),
        );
      }
    });
  }

  private async unused(subscriptions: string[], now: Date): Promise<Unused> {
    try {
      let amountCents = 0;
      let currency = 'eur';
      for (const id of subscriptions) {
        const left = await this.stripe.unused(id, now);
        amountCents += left.amountCents;
        currency = left.currency;
      }
      return { amountCents, currency };
    } catch (error) {
      this.logger.error(
        `${subscriptions.join(', ')}: the unused part couldn't be read: ${String(error)}`,
      );
      return null;
    }
  }

  private async attempt(plan: PlanName, send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (error) {
      this.logger.error(`The email about ${plan.en} couldn't be sent: ${String(error)}`);
    }
  }
}
