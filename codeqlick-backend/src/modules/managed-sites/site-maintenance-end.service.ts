import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { SiteMaintenanceRepository } from './site-maintenance.repository.js';
import {
  cancelFailed,
  closeCheckouts,
  endAfterDeletion,
  endBeforeDeletion,
  PROJECT_DELETED,
  subscriptionEnded,
} from './stripe-end.js';
import { StripeClient } from './stripe.client.js';

/** Stripe statuses under which the client is, or may be about to be, charged. */
const CHARGING = ['active', 'trialing', 'past_due', 'incomplete'];

/** A project's maintenance plan ends with the project (decision 165). */
@Injectable()
export class SiteMaintenanceEndService {
  private readonly logger = new Logger(SiteMaintenanceEndService.name);

  constructor(
    private readonly repository: SiteMaintenanceRepository,
    private readonly stripe: StripeClient,
  ) {}

  /** Throws 503, so the project stays, when the plan can't be cancelled. */
  async beforeProjectDeletion(projectId: string): Promise<void> {
    const project = await this.repository.project(projectId);
    if (!project) return;
    await endBeforeDeletion(
      this.stripe,
      { customer: project.maintenanceCustomerId, status: project.maintenanceSubscriptionStatus },
      PROJECT_DELETED,
      this.logger,
    );
  }

  /**
   * Deleting only the website doesn't cancel anything: it is refused (409) while the client pays
   * the plan, since without a site they couldn't manage it. Open payment pages are closed.
   */
  async beforeSiteDeletion(projectId: string): Promise<void> {
    const project = await this.repository.project(projectId);
    const customer = project?.maintenanceCustomerId;
    if (!project || !customer) return;
    if (!this.stripe.enabled) {
      const status = project.maintenanceSubscriptionStatus;
      if (status !== null && !subscriptionEnded(status)) throw paying();
      return;
    }
    let open: Array<{ status: string }>;
    try {
      open = await closeCheckouts(this.stripe, customer, this.logger);
    } catch (error) {
      this.logger.error(`Customer ${customer}: Stripe couldn't be asked: ${String(error)}`);
      throw cancelFailed();
    }
    if (open.some(({ status }) => CHARGING.includes(status))) throw paying();
  }

  /** `customer` is the deleted row's. */
  async afterProjectDeletion(customer: string | null | undefined): Promise<void> {
    await endAfterDeletion(this.stripe, customer, PROJECT_DELETED, this.logger);
  }
}

function paying(): ConflictException {
  return new ConflictException(
    'The client is paying the maintenance plan: cancel it in Stripe first',
  );
}
