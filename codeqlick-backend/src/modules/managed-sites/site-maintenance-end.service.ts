import { Injectable, Logger } from '@nestjs/common';
import { SiteMaintenanceRepository } from './site-maintenance.repository.js';
import { endAfterDeletion, endBeforeDeletion, PROJECT_DELETED } from './stripe-end.js';
import { StripeClient } from './stripe.client.js';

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

  /** `customer` is the deleted row's. */
  async afterProjectDeletion(customer: string | null | undefined): Promise<void> {
    await endAfterDeletion(this.stripe, customer, PROJECT_DELETED, this.logger);
  }
}
