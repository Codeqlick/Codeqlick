import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import { UserDetailService } from './user-detail.service.js';
import type { AdminUserDetail } from './user-detail.js';

@ApiTags('admin/users')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/users')
export class AdminUserDetailController {
  constructor(private readonly detail: UserDetailService) {}

  /** Everything the person has on the platform, at most 20 of each list (architecture 4.21). */
  @Get(':id/detail')
  get(@Param({ schema: idParamSchema }) params: IdParam): Promise<AdminUserDetail> {
    return this.detail.get(params.id);
  }
}
