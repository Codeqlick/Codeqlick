import { Module } from '@nestjs/common';
import { PlanEndedNoticeService } from './plan-ended-notice.service.js';
import { StripeClient } from './stripe.client.js';

/** Stripe, shared by buying a preview online and by the portal's invoices. */
@Module({
  providers: [StripeClient, PlanEndedNoticeService],
  exports: [StripeClient, PlanEndedNoticeService],
})
export class StripeModule {}
