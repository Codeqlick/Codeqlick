import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { UploadsVolume, VOLUME_ID_FILE } from './uploads-volume.js';

describe('the id of the uploads volume', () => {
  let root: string;
  const volume = (uploadsDir: string) =>
    new UploadsVolume({ uploadsDir } as unknown as AppConfigService);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'uploads-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('is written once, with the folder, and kept on later starts', async () => {
    const dir = join(root, 'uploads');
    await volume(dir).onModuleInit();
    const first = await readFile(join(dir, VOLUME_ID_FILE), 'utf8');
    await volume(dir).onModuleInit();
    expect(first).toMatch(/^[0-9a-f-]{36}\n$/);
    expect(await readFile(join(dir, VOLUME_ID_FILE), 'utf8')).toBe(first);
  });

  it('does not stop the API when it cannot be written', async () => {
    await volume(join(root, 'uploads')).onModuleInit();
    const file = join(root, 'uploads', VOLUME_ID_FILE);
    // A file where the folder should be.
    await expect(volume(file).onModuleInit()).resolves.toBeUndefined();
  });
});
