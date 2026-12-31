import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { RunnerIdentity } from './cloud-runner-directory.js';
import { CloudRunnersService } from './cloud-runners.service.js';

export type RunnerRequest = Request & { runner?: RunnerIdentity };

/**
 * A runner's token, from its machine's address only (architecture 8.5, slice 2). A guard, so
 * that nothing of the route runs before it. The session guard, roles and teams' tokens don't
 * apply to these routes, and this token works on no other.
 */
@Injectable()
export class CloudRunnerGuard implements CanActivate {
  constructor(private readonly runners: CloudRunnersService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RunnerRequest>();
    request.runner = await this.runners.authenticate(request.headers.authorization, request.ip);
    return true;
  }
}
