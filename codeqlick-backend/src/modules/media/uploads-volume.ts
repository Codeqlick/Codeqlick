import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AppConfigService } from '../../config/app-config.service.js';

/** The file that names the uploads volume; `deploy/backup/backup.sh` reads it. */
export const VOLUME_ID_FILE = '.volume-id';

/**
 * Gives the uploads volume an id the first time the API sees it. The backup compares it before it
 * expires anything from its copy: a new volume has another id, so files that are missing from it
 * were lost, not deleted.
 */
@Injectable()
export class UploadsVolume implements OnModuleInit {
  private readonly logger = new Logger(UploadsVolume.name);

  constructor(private readonly config: AppConfigService) {}

  async onModuleInit(): Promise<void> {
    try {
      await mkdir(this.config.uploadsDir, { recursive: true });
      // `wx`: the id is written once and never changed.
      await writeFile(join(this.config.uploadsDir, VOLUME_ID_FILE), `${randomUUID()}\n`, {
        flag: 'wx',
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
      // The API works without it; the backup just expires nothing.
      this.logger.warn(`The uploads volume has no id: ${String(error)}`);
    }
  }
}
