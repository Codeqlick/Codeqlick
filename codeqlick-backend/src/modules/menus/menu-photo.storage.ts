import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { AppConfigService } from '../../config/app-config.service.js';
import { detectImageType } from '../media/image-type.js';
import { PHOTO_FILE } from './menu-content.js';

/** A menu's id as the database writes it: the name of its photos' folder. */
export const MENU_FOLDER = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Longest side of a stored photo, in pixels. */
export const PHOTO_SIDE = 800;
/** Longest side of a stored logo, in pixels. */
export const LOGO_SIDE = 400;
/** Images larger than this many pixels are refused before decoding (decompression bombs). */
const MAX_INPUT_PIXELS = 50_000_000;

/**
 * A menu item's photo as stored: rotated as taken, at most 800 px on its longest side (never
 * enlarged, proportions kept) and saved as WebP, which drops every metadata field. Undefined for
 * anything that isn't a PNG, JPEG or WebP.
 */
export function processMenuPhoto(input: Buffer): Promise<Buffer | undefined> {
  return toWebp(input, PHOTO_SIDE, 80);
}

/**
 * A menu's logo as stored (3b): as a photo, but at most 400 px and at quality 90. Transparency is
 * kept.
 */
export function processMenuLogo(input: Buffer): Promise<Buffer | undefined> {
  return toWebp(input, LOGO_SIDE, 90);
}

async function toWebp(input: Buffer, side: number, quality: number): Promise<Buffer | undefined> {
  const type = detectImageType(input);
  if (type !== 'png' && type !== 'jpg' && type !== 'webp') return undefined;
  try {
    return await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
  } catch {
    return undefined;
  }
}

/**
 * The images of menus on disk (architecture 4.20), the items' photos (3a) and the logo (3b):
 * `UPLOADS_DIR/menus/<menuId>/<uuid>.webp`, apart from the media library. The folder says which menu owns a file, so there is no table.
 * Every path is built from a menu id and a file name that match their patterns, nothing else.
 */
@Injectable()
export class MenuPhotoStorage {
  /** The last write of each menu, so the folder's limit holds under concurrent uploads. */
  private readonly writes = new Map<string, Promise<unknown>>();

  constructor(private readonly config: AppConfigService) {}

  private get root(): string {
    return join(this.config.uploadsDir, 'menus');
  }

  /** The photo's path, or undefined when either part is not one of ours. */
  private path(menuId: string, file: string): string | undefined {
    if (!MENU_FOLDER.test(menuId) || !PHOTO_FILE.test(file)) return undefined;
    return join(this.root, menuId, file);
  }

  /**
   * Stores a processed photo under a new random name and returns the name; null when the menu's
   * folder already holds `max` files. One write at a time per menu (the API is a single instance).
   */
  async write(menuId: string, data: Buffer, max: number): Promise<string | null> {
    if (!MENU_FOLDER.test(menuId)) throw new Error('Not a menu id');
    const run = async (): Promise<string | null> => {
      if ((await this.list(menuId)).length >= max) return null;
      await mkdir(join(this.root, menuId), { recursive: true });
      const name = `${randomUUID()}.webp`;
      await writeFile(join(this.root, menuId, name), data, { flag: 'wx' });
      return name;
    };
    const next = (this.writes.get(menuId) ?? Promise.resolve()).then(run, run);
    this.writes.set(menuId, next);
    try {
      return await next;
    } finally {
      if (this.writes.get(menuId) === next) this.writes.delete(menuId);
    }
  }

  async size(menuId: string, file: string): Promise<number | undefined> {
    const path = this.path(menuId, file);
    if (!path) return undefined;
    try {
      const info = await stat(path);
      return info.isFile() ? info.size : undefined;
    } catch {
      return undefined;
    }
  }

  /** Call after `size` said the file is there. */
  read(menuId: string, file: string): ReadStream {
    const path = this.path(menuId, file);
    if (!path) throw new Error('Not a menu photo');
    return createReadStream(path);
  }

  async remove(menuId: string, file: string): Promise<void> {
    const path = this.path(menuId, file);
    if (path) await rm(path, { force: true });
  }

  /** The menu's stored photos with their age. */
  async list(menuId: string): Promise<{ name: string; modifiedAt: Date }[]> {
    if (!MENU_FOLDER.test(menuId)) return [];
    const names = await entries(join(this.root, menuId));
    const files = await Promise.all(
      names
        .filter((name) => PHOTO_FILE.test(name))
        .map(async (name) => {
          try {
            return { name, modifiedAt: (await stat(join(this.root, menuId, name))).mtime };
          } catch {
            return undefined;
          }
        }),
    );
    return files.filter((file) => file !== undefined);
  }

  /** The menus that have a folder, for the sweep. */
  async folders(): Promise<string[]> {
    return (await entries(this.root)).filter((name) => MENU_FOLDER.test(name));
  }

  /** The whole folder of a deleted menu. */
  async removeMenu(menuId: string): Promise<void> {
    if (MENU_FOLDER.test(menuId)) {
      await rm(join(this.root, menuId), { recursive: true, force: true });
    }
  }
}

/** A folder's entries; none when it does not exist. */
async function entries(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
