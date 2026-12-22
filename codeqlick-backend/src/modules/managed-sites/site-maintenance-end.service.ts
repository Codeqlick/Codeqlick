import { Injectable, Logger } from '@nestjs/common';
import { AccountsService } from '../accounts/accounts.service.js';
import type { DeletedThing } from './plan-ended-emails.js';
import { PlanEndedNoticeService } from './plan-ended-notice.service.js';
import {
  SiteMaintenanceRepository,
  type MaintenanceProject,
} from './site-maintenance.repository.js';
import {
  endAfterDeletion,
  endBeforeDeletion,
  PROJECT_DELETED,
  SITE_DELETED,
} from './stripe-end.js';
import { StripeClient } from './stripe.client.js';

/** A project's maintenance plan ends with the project or its website (decision 165). */
@Injectable()
export class SiteMaintenanceEndService {
  private readonly logger = new Logger(SiteMaintenanceEndService.name);

  constructor(
    private readonly repository: SiteMaintenanceRepository,
    private readonly stripe: StripeClient,
    private readonly notices: PlanEndedNoticeService,
    private readonly accounts: AccountsService,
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
      (subscription) => this.tell(project, subscription, 'project'),
    );
  }

  /**
   * Deleting only the website ends the plan too (decision 165): a project with invoices can't be
   * deleted. The project stays, so its row is set to canceled here. Returns the customer whose
   * plan was cancelled. Throws 503, so the website stays.
   */
  async beforeSiteDeletion(projectId: string): Promise<string | null> {
    const project = await this.repository.project(projectId);
    if (!project) return null;
    const { maintenanceCustomerId: customer, maintenanceSubscriptionStatus: status } = project;
    const cancelled = await endBeforeDeletion(
      this.stripe,
      { customer, status },
      SITE_DELETED,
      this.logger,
      (subscription) => this.tell(project, subscription, 'site'),
    );
    if (!cancelled) return null;
    await this.repository.update(projectId, {
      maintenanceStatus: 'CANCELED',
      maintenanceSubscriptionStatus: 'canceled',
      maintenanceCancelAtPeriodEnd: false,
    });
    return customer;
  }

  /** As `afterProjectDeletion`, once the website is gone. */
  async afterSiteDeletion(customer: string | null): Promise<void> {
    await endAfterDeletion(this.stripe, customer, SITE_DELETED, this.logger);
  }

  /** `customer` is the deleted row's. */
  async afterProjectDeletion(customer: string | null | undefined): Promise<void> {
    await endAfterDeletion(this.stripe, customer, PROJECT_DELETED, this.logger);
  }

  /** Not awaited: a slow mail server must not hold up the deletion. `tell` never throws. */
  private tell(project: MaintenanceProject, subscription: string, thing: DeletedThing): void {
    void this.notices.tell({
      subscriptions: [subscription],
      thing,
      plan: {
        es: `el plan de mantenimiento de ${project.name}`,
        en: `the maintenance plan of ${project.name}`,
      },
      payer: project.client.name,
      people: () => this.accounts.people(project.client.id),
    });
  }
}
