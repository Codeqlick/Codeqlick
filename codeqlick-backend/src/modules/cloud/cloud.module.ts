import { Module } from '@nestjs/common';
import { API_TOKEN_RESOLVER } from '../../common/api-tokens.js';
import { EmailPreferencesModule } from '../auth/email-preferences.module.js';
import { StripeModule } from '../managed-sites/stripe.module.js';
import {
  CloudAnalyticsController,
  CloudAnalyticsExportController,
  CloudAnalyticsPublicController,
} from './cloud-analytics.controller.js';
import { CloudAnalyticsRepository } from './cloud-analytics.repository.js';
import { CloudAnalyticsService } from './cloud-analytics.service.js';
import { CloudKvController, CloudKvPublicController } from './cloud-kv.controller.js';
import { CloudKvRepository } from './cloud-kv.repository.js';
import { CloudKvService } from './cloud-kv.service.js';
import { CloudBillingController, CloudPlanOfferController } from './cloud-billing.controller.js';
import { CloudBillingRepository } from './cloud-billing.repository.js';
import { CloudBillingService } from './cloud-billing.service.js';
import { CloudDiskService } from './cloud-disk.service.js';
import { CloudPlanEndService } from './cloud-plan-end.service.js';
import { CloudDatabasesController } from './cloud-databases.controller.js';
import { CloudDatabasesRepository } from './cloud-databases.repository.js';
import { CloudDatabasesService } from './cloud-databases.service.js';
import { CloudPgClient } from './cloud-pg.client.js';
import {
  CloudEdgeController,
  CloudProtectionController,
  CloudProtectionPublicController,
} from './cloud-protection.controller.js';
import { CloudProtectionRepository } from './cloud-protection.repository.js';
import { CloudProtectionService } from './cloud-protection.service.js';
import { CloudRulesService } from './cloud-rules.service.js';
import {
  CloudCommentsController,
  CloudCommentsOverlayController,
  CloudCommentsScriptController,
  CloudCommentsSessionController,
} from './cloud-comments.controller.js';
import { CloudCommentsRepository } from './cloud-comments.repository.js';
import { CloudCommentsService } from './cloud-comments.service.js';
import { CloudStorageController } from './cloud-storage.controller.js';
import { CloudStorageRepository } from './cloud-storage.repository.js';
import { CloudStorageService } from './cloud-storage.service.js';
import { GarageClient } from './garage.client.js';
import {
  CloudDeployHooksController,
  CloudDeployHooksPublicController,
} from './cloud-deploy-hooks.controller.js';
import { CloudDeployHooksRepository } from './cloud-deploy-hooks.repository.js';
import { CloudDeployHooksService } from './cloud-deploy-hooks.service.js';
import { CloudAdminController } from './cloud-admin.controller.js';
import { CloudAuditsController } from './cloud-audits.controller.js';
import { CloudAuditsRepository } from './cloud-audits.repository.js';
import { CloudAuditsService } from './cloud-audits.service.js';
import { CloudProductionChecksService } from './cloud-production-checks.service.js';
import { CloudBuildsController, CloudBuildsPublicController } from './cloud-builds.controller.js';
import { CloudBuilderWatchService } from './cloud-builder-watch.service.js';
import { CloudRunnerController } from './cloud-runner.controller.js';
import { CloudRunnerDirectory } from './cloud-runner-directory.js';
import { CloudRunnerGuard } from './cloud-runner.guard.js';
import { CloudRunnerWatchService } from './cloud-runner-watch.service.js';
import { CloudRunnersAdminController } from './cloud-runners-admin.controller.js';
import { CloudRunnersAdminService } from './cloud-runners-admin.service.js';
import { CloudRunnersRepository } from './cloud-runners.repository.js';
import { CloudRunnersService } from './cloud-runners.service.js';
import { CloudBuildsRepository } from './cloud-builds.repository.js';
import { CloudBuildsService } from './cloud-builds.service.js';
import { GithubClient } from './github.client.js';
import { CloudFormsController, CloudFormsPublicController } from './cloud-forms.controller.js';
import { CloudFormsRepository } from './cloud-forms.repository.js';
import { CloudFormsService } from './cloud-forms.service.js';
import {
  CloudMonitorsController,
  CloudMonitorsPublicController,
} from './cloud-monitors.controller.js';
import { CloudMonitorsRepository } from './cloud-monitors.repository.js';
import { CloudMonitorsService } from './cloud-monitors.service.js';
import { CloudNotificationsController } from './cloud-notifications.controller.js';
import { CloudStatusNoticesController } from './cloud-status-notices.controller.js';
import { CloudStatusNoticesRepository } from './cloud-status-notices.repository.js';
import { CloudStatusNoticesService } from './cloud-status-notices.service.js';
import {
  CloudStatusSubscribersController,
  CloudStatusSubscribersPublicController,
} from './cloud-status-subscribers.controller.js';
import { CloudStatusSubscribersRepository } from './cloud-status-subscribers.repository.js';
import { CloudStatusSubscribersService } from './cloud-status-subscribers.service.js';
import { CloudNotificationsRepository } from './cloud-notifications.repository.js';
import { CloudNotificationsService } from './cloud-notifications.service.js';
import { CloudAdminService } from './cloud-admin.service.js';
import { CloudController, CloudPublicController } from './cloud.controller.js';
import { CloudDns, CloudDomainsService } from './cloud-domains.service.js';
import { CloudProjectsService } from './cloud-projects.service.js';
import { CloudSurfaceController } from './cloud-surface.controller.js';
import { CloudSurfaceRepository } from './cloud-surface.repository.js';
import { CloudSurfaceService } from './cloud-surface.service.js';
import { CloudRepository } from './cloud.repository.js';
import { CloudStorage } from './cloud.storage.js';
import { CloudTeamsService } from './cloud-teams.service.js';
import { CloudTokensRepository } from './cloud-tokens.repository.js';
import { CloudTokensService } from './cloud-tokens.service.js';
import { CloudUsageAlertsRepository } from './cloud-usage-alerts.repository.js';
import { CloudUsageAlertsService } from './cloud-usage-alerts.service.js';
import { CloudUsageService } from './cloud-usage.service.js';
import { CloudBadgesController } from './cloud-badges.controller.js';
import { CloudBadgesService } from './cloud-badges.service.js';
import { CloudTransferRepository } from './cloud-transfer.repository.js';
import { CloudTransferService } from './cloud-transfer.service.js';

/** Codeqlick (architecture 4.13). Its API tokens are resolved for JwtAuthGuard. */
@Module({
  imports: [StripeModule, EmailPreferencesModule],
  // The public controller first: its POST cli/device/token must win over cli/device/:userCode.
  controllers: [
    CloudPublicController,
    CloudFormsPublicController,
    CloudMonitorsPublicController,
    CloudStatusSubscribersPublicController,
    CloudBuildsPublicController,
    CloudRunnerController,
    CloudRunnersAdminController,
    CloudDeployHooksPublicController,
    CloudAnalyticsPublicController,
    CloudKvPublicController,
    CloudProtectionPublicController,
    CloudEdgeController,
    CloudBadgesController,
    CloudPlanOfferController,
    CloudController,
    CloudFormsController,
    CloudMonitorsController,
    CloudStatusNoticesController,
    CloudStatusSubscribersController,
    CloudAuditsController,
    CloudSurfaceController,
    CloudBuildsController,
    CloudDeployHooksController,
    CloudNotificationsController,
    CloudAnalyticsController,
    CloudAnalyticsExportController,
    CloudKvController,
    CloudBillingController,
    CloudDatabasesController,
    CloudStorageController,
    CloudCommentsController,
    CloudCommentsSessionController,
    CloudCommentsOverlayController,
    CloudCommentsScriptController,
    CloudProtectionController,
    CloudAdminController,
  ],
  providers: [
    CloudRepository,
    CloudTokensRepository,
    CloudStorage,
    CloudDns,
    CloudTokensService,
    CloudUsageService,
    CloudUsageAlertsRepository,
    CloudUsageAlertsService,
    CloudTeamsService,
    CloudProjectsService,
    CloudDomainsService,
    CloudAdminService,
    CloudFormsRepository,
    CloudFormsService,
    CloudMonitorsRepository,
    CloudMonitorsService,
    CloudStatusNoticesRepository,
    CloudStatusNoticesService,
    CloudStatusSubscribersRepository,
    CloudStatusSubscribersService,
    CloudAuditsRepository,
    CloudAuditsService,
    CloudProductionChecksService,
    CloudSurfaceRepository,
    CloudSurfaceService,
    CloudBuildsRepository,
    CloudBuildsService,
    CloudBuilderWatchService,
    CloudRunnersRepository,
    CloudRunnerDirectory,
    CloudRunnersService,
    CloudRunnerGuard,
    CloudRunnerWatchService,
    CloudRunnersAdminService,
    CloudDeployHooksRepository,
    CloudDeployHooksService,
    CloudNotificationsRepository,
    CloudNotificationsService,
    CloudAnalyticsRepository,
    CloudAnalyticsService,
    CloudKvRepository,
    CloudKvService,
    CloudBillingRepository,
    CloudBillingService,
    CloudPlanEndService,
    CloudDiskService,
    CloudPgClient,
    CloudDatabasesRepository,
    CloudDatabasesService,
    GarageClient,
    CloudStorageRepository,
    CloudCommentsRepository,
    CloudCommentsService,
    CloudStorageService,
    CloudProtectionRepository,
    CloudProtectionService,
    CloudRulesService,
    CloudBadgesService,
    GithubClient,
    CloudTransferRepository,
    CloudTransferService,
    { provide: API_TOKEN_RESOLVER, useExisting: CloudTokensService },
  ],
  exports: [API_TOKEN_RESOLVER, CloudRepository, CloudTeamsService, CloudBillingService],
})
export class CloudModule {}
