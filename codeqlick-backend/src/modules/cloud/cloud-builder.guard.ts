import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { CloudBuildsService } from './cloud-builds.service.js';

/**
 * The build agent's token. A guard, because it runs before the interceptor that writes an upload
 * to disk: checked in the handler, anyone could fill the disk with refused uploads.
 */
@Injectable()
export class CloudBuilderGuard implements CanActivate {
  constructor(private readonly builds: CloudBuildsService) {}

  canActivate(context: ExecutionContext): boolean {
    this.builds.checkBuilder(context.switchToHttp().getRequest<Request>().headers.authorization);
    return true;
  }
}
