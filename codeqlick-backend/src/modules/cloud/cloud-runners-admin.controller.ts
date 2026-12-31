import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  runnerCreateSchema,
  runnerUpdateSchema,
  type RunnerCreateInput,
  type RunnerUpdateInput,
} from './cloud.schemas.js';
import { CloudRunnersAdminService, type RunnerView } from './cloud-runners-admin.service.js';

/** Admin → Cloud → "Apps' machines" (architecture 8.5, slice 2). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/cloud/runners')
export class CloudRunnersAdminController {
  constructor(private readonly runners: CloudRunnersAdminService) {}

  @Get()
  list(): Promise<RunnerView[]> {
    return this.runners.list();
  }

  @Post()
  create(
    @CurrentUser() admin: AuthUser,
    @Body({ schema: runnerCreateSchema }) body: RunnerCreateInput,
  ): Promise<RunnerView> {
    return this.runners.create(admin, body);
  }

  @Patch(':id')
  update(
    @CurrentUser() admin: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: runnerUpdateSchema }) body: RunnerUpdateInput,
  ): Promise<RunnerView> {
    return this.runners.update(admin, params.id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser() admin: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.runners.remove(admin, params.id);
  }

  @Post(':id/test-app')
  startTestApp(
    @CurrentUser() admin: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<RunnerView> {
    return this.runners.startTestApp(admin, params.id);
  }

  @Delete(':id/test-app')
  @HttpCode(HttpStatus.NO_CONTENT)
  stopTestApp(
    @CurrentUser() admin: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.runners.stopTestApp(admin, params.id);
  }
}
