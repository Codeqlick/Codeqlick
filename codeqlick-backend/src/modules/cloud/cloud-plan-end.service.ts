import { Injectable, Logger } from '@nestjs/common';
import type { Payer } from '../managed-sites/plan-ended-emails.js';
import {
  ACCOUNT_DELETED,
  endAfterDeletion,
  endBeforeDeletion,
  TEAM_DELETED,
} from '../managed-sites/stripe-end.js';
import { StripeClient } from '../managed-sites/stripe.client.js';
import { CloudBillingRepository } from './cloud-billing.repository.js';

/** Hears of a team's PRO cancelled with an account: its name and the owners who paid. */
export type OnPlanCancelled = (team: string, owners: Payer[], subscription: string) => void;

/** A team's PRO ends with the team, or with its last owner (decision 165). */
@Injectable()
export class CloudPlanEndService {
  private readonly logger = new Logger(CloudPlanEndService.name);

  constructor(
    private readonly stripe: StripeClient,
    private readonly billing: CloudBillingRepository,
  ) {}

  /** Throws 503, so the team stays, when its PRO can't be cancelled. */
  async beforeTeamDeletion(teamId: string): Promise<void> {
    const team = await this.billing.team(teamId);
    if (!team) return;
    await endBeforeDeletion(
      this.stripe,
      { customer: team.stripeCustomerId, status: team.subscriptionStatus },
      TEAM_DELETED,
      this.logger,
    );
  }

  /** `customer` is the deleted row's. */
  async afterTeamDeletion(customer: string | null | undefined): Promise<void> {
    await endAfterDeletion(this.stripe, customer, TEAM_DELETED, this.logger);
  }

  /**
   * Before an account is deleted: ends the PRO of every team that would be left with no owner,
   * and puts it on FREE at once (a team deleted right after loses the row anyway). Returns the
   * teams whose PRO ended. Throws 503.
   */
  async beforeAccountDeletion(userId: string, onCancelled?: OnPlanCancelled): Promise<string[]> {
    const ended: string[] = [];
    for (const team of await this.billing.teamsLeftWithoutOwner(userId)) {
      const cancelled = await endBeforeDeletion(
        this.stripe,
        { customer: team.stripeCustomerId, status: team.subscriptionStatus },
        ACCOUNT_DELETED,
        this.logger,
        (subscription) =>
          onCancelled?.(
            team.name,
            team.members.map((member) => member.user),
            subscription,
          ),
      );
      if (!cancelled) continue;
      await this.billing.update(team.id, {
        plan: 'FREE',
        subscriptionStatus: 'canceled',
        cancelAtPeriodEnd: false,
        subscriptionAmountCents: null,
      });
      ended.push(team.id);
    }
    return ended;
  }
}
