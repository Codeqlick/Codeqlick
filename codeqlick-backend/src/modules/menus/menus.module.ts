import { Module } from '@nestjs/common';
import { MenuBillingController, MenuPlanOfferController } from './menu-billing.controller.js';
import { MenuBillingModule } from './menu-billing.module.js';
import { MenuPhotoStorage } from './menu-photo.storage.js';
import { MenusAdminService } from './menus-admin.service.js';
import { MenusMaintenanceService } from './menus-maintenance.service.js';
import {
  MenusAdminController,
  MenusController,
  MenusPublicController,
} from './menus.controller.js';
import { MenusRepository } from './menus.repository.js';
import { MenusService } from './menus.service.js';

/** QR menus and catalogues at menu.codeqlick.com (architecture 4.20). */
@Module({
  imports: [MenuBillingModule],
  // The plan's routes come first: `menus/plan` must not be read as `menus/:id`.
  controllers: [
    MenuPlanOfferController,
    MenuBillingController,
    MenusPublicController,
    MenusController,
    MenusAdminController,
  ],
  providers: [
    MenusService,
    MenusAdminService,
    MenusRepository,
    MenusMaintenanceService,
    MenuPhotoStorage,
  ],
})
export class MenusModule {}
