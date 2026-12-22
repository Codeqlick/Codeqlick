import { Module } from '@nestjs/common';
import { StripeModule } from '../managed-sites/stripe.module.js';
import { MenuBillingRepository } from './menu-billing.repository.js';
import { MenuBillingService } from './menu-billing.service.js';

/**
 * Menu's paid plan, apart from the Menu module so that the webhook and account deletion can use
 * it without the rest.
 */
@Module({
  imports: [StripeModule],
  providers: [MenuBillingService, MenuBillingRepository],
  exports: [MenuBillingService],
})
export class MenuBillingModule {}
