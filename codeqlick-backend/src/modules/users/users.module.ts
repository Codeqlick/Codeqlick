import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CloudModule } from '../cloud/cloud.module.js';
import { StripeModule } from '../managed-sites/stripe.module.js';
import { MenuBillingModule } from '../menus/menu-billing.module.js';
import { AdminUserDetailController } from './admin-user-detail.controller.js';
import { AdminUsersController } from './admin-users.controller.js';
import { UserDetailRepository } from './user-detail.repository.js';
import { UserDetailService } from './user-detail.service.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [AuthModule, CloudModule, MenuBillingModule, StripeModule],
  controllers: [AdminUsersController, AdminUserDetailController],
  providers: [UsersService, UsersRepository, UserDetailService, UserDetailRepository],
  exports: [UsersService],
})
export class UsersModule {}
