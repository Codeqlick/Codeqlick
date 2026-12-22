import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  MenuBillingService,
  type MenuPlanOffer,
  type MenuPlanView,
} from './menu-billing.service.js';
import { planLinkSchema, type PlanLinkInput } from './menus.schemas.js';

/** The paid plan for the landing (architecture 4.20, 3e). */
@ApiTags('menus')
@Controller('menus/plan')
export class MenuPlanOfferController {
  constructor(private readonly billing: MenuBillingService) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('offer')
  offer(): Promise<MenuPlanOffer> {
    return this.billing.offer();
  }
}

/** The caller's Menu paid plan (architecture 4.20, 3e). */
@ApiTags('menus')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('menus/plan')
export class MenuBillingController {
  constructor(private readonly billing: MenuBillingService) {}

  @Get()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  view(@CurrentUser() user: AuthUser): Promise<MenuPlanView> {
    return this.billing.view(user);
  }

  @Post('checkout')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  checkout(
    @CurrentUser() user: AuthUser,
    @Body({ schema: planLinkSchema }) body: PlanLinkInput,
  ): Promise<{ url: string }> {
    return this.billing.checkout(user, body.locale);
  }

  @Post('portal')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  portal(
    @CurrentUser() user: AuthUser,
    @Body({ schema: planLinkSchema }) body: PlanLinkInput,
  ): Promise<{ url: string }> {
    return this.billing.portal(user, body.locale);
  }
}
