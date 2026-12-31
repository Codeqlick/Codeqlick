import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { pipeline } from 'node:stream';
import { Public } from '../../common/decorators/public.decorator.js';
import { CloudRunnerGuard, type RunnerRequest } from './cloud-runner.guard.js';
import { CloudRunnersService, type RunnerSyncAnswer } from './cloud-runners.service.js';

/** The apps' runner: no session, its own token (architecture 8.5, slice 2). */
@ApiTags('cloud')
@Public()
@Controller('cloud/runner')
export class CloudRunnerController {
  constructor(private readonly runners: CloudRunnersService) {}

  /** State in, the whole list that should exist out. */
  @Post('sync')
  @UseGuards(CloudRunnerGuard)
  @SkipThrottle()
  @HttpCode(HttpStatus.OK)
  sync(@Req() request: RunnerRequest, @Body() body: unknown): Promise<RunnerSyncAnswer> {
    return this.runners.sync(request.runner!, body);
  }

  /** The archive of an instance of this machine's list, streamed. */
  @Get('instances/:id/artifact')
  @UseGuards(CloudRunnerGuard)
  @SkipThrottle()
  async artifact(
    @Req() request: RunnerRequest,
    @Param('id') id: string,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.runners.openArtifact(request.runner!, id);
    // The place is free when the connection ends, however it ends: here, when the download is
    // over or fails, when the connection closes, or when the time is up. Once is enough.
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      file.stream.destroy();
      file.release();
    };
    const timer = setTimeout(() => {
      response.destroy();
      finish();
    }, this.runners.downloadMaxMs);
    timer.unref();
    response.once('close', finish);
    // The client may have left while the instance was being looked up: no 'close' will come.
    if (response.destroyed || response.closed) {
      finish();
      return;
    }
    try {
      response.status(200).set({
        'Content-Type': 'application/gzip',
        'Content-Length': String(file.size),
        'Cache-Control': 'no-store',
        // Nginx must not write a slow reader's download to the server's disk.
        'X-Accel-Buffering': 'no',
      });
      pipeline(file.stream, response, finish);
    } catch (error) {
      finish();
      throw error;
    }
  }
}
