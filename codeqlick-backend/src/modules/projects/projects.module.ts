import { ReviewsModule } from '../reviews/reviews.module.js';
import { AccountsModule } from '../accounts/accounts.module.js';
import { Module } from '@nestjs/common';
import { AdminProjectsController } from './admin-projects.controller.js';
import { PortalProjectsController } from './portal-projects.controller.js';
import { PortalTodoController } from './portal-todo.controller.js';
import { ProjectFilesStorage } from './project-files.storage.js';
import { DraftsController } from './drafts.controller.js';
import { ReleasesController } from './releases.controller.js';
import { SiteBuilderModule } from '../managed-sites/site-builder.module.js';
import { SiteMaintenanceEndService } from '../managed-sites/site-maintenance-end.service.js';
import { SiteMaintenanceRepository } from '../managed-sites/site-maintenance.repository.js';
import { StripeModule } from '../managed-sites/stripe.module.js';
import { ProjectsRepository } from './projects.repository.js';
import { WeeklyDigestService } from './weekly-digest.service.js';
import { ProjectsService } from './projects.service.js';

@Module({
  imports: [AccountsModule, ReviewsModule, SiteBuilderModule, StripeModule],
  controllers: [
    PortalProjectsController,
    PortalTodoController,
    AdminProjectsController,
    ReleasesController,
    DraftsController,
  ],
  providers: [
    ProjectsService,
    ProjectsRepository,
    ProjectFilesStorage,
    WeeklyDigestService,
    SiteMaintenanceEndService,
    SiteMaintenanceRepository,
  ],
  exports: [ProjectsService],
})
export class ProjectsModule {}
