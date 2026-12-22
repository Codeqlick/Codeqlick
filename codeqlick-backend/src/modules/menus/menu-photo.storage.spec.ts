import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PHOTO_FILE } from './menu-content.js';
import { MenuPhotoStorage, processMenuLogo, processMenuPhoto } from './menu-photo.storage.js';

const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 20, b: 100 } } });

describe('processMenuPhoto (architecture 4.20, 3a)', () => {
  it('re-encodes PNG, JPEG and WebP as WebP, at most 800 px on the longest side', async () => {
    for (const format of ['png', 'jpeg', 'webp'] as const) {
      const out = await processMenuPhoto(await image(2000, 1000).toFormat(format).toBuffer());
      const meta = await sharp(out!).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['webp', 800, 400]);
    }
    const tall = await processMenuPhoto(await image(900, 1800).png().toBuffer());
    expect(await sharp(tall!).metadata()).toMatchObject({ width: 400, height: 800 });
  });

  it('never enlarges a small photo', async () => {
    const out = await processMenuPhoto(await image(300, 200).png().toBuffer());
    expect(await sharp(out!).metadata()).toMatchObject({ width: 300, height: 200 });
  });

  it('rotates the photo as taken and drops every metadata field', async () => {
    const input = await image(600, 300)
      .jpeg()
      .withExif({ IFD0: { Copyright: 'secret-place' } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(input).metadata()).orientation).toBe(6);
    const out = (await processMenuPhoto(input))!;
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([300, 600]);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(out.includes('secret-place')).toBe(false);
  });

  it('refuses what is not a PNG, JPEG or WebP, whatever it claims to be', async () => {
    const gif = await image(10, 10).gif().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    // The right first bytes and nothing readable behind them.
    const broken = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    for (const input of [gif, svg, broken, Buffer.from('hello')]) {
      expect(await processMenuPhoto(input)).toBeUndefined();
    }
  });

  it('refuses more than 50 million pixels before decoding', async () => {
    const bomb = await image(8000, 7000).png({ compressionLevel: 9 }).toBuffer();
    expect(await processMenuPhoto(bomb)).toBeUndefined();
  }, 60_000);
});

describe('processMenuLogo (architecture 4.20, 3b)', () => {
  it('re-encodes PNG, JPEG and WebP as WebP, at most 400 px on the longest side', async () => {
    for (const format of ['png', 'jpeg', 'webp'] as const) {
      const out = await processMenuLogo(await image(2000, 1000).toFormat(format).toBuffer());
      const meta = await sharp(out!).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['webp', 400, 200]);
    }
    const tall = await processMenuLogo(await image(300, 900).png().toBuffer());
    expect(await sharp(tall!).metadata()).toMatchObject({ width: 133, height: 400 });
  });

  it('never enlarges a small logo', async () => {
    const out = await processMenuLogo(await image(120, 40).png().toBuffer());
    expect(await sharp(out!).metadata()).toMatchObject({ width: 120, height: 40 });
  });

  it('keeps transparency', async () => {
    const input = await sharp({
      create: { width: 800, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const out = (await processMenuLogo(input))!;
    expect((await sharp(out).metadata()).hasAlpha).toBe(true);
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
  });

  it('drops every metadata field', async () => {
    const input = await image(600, 300)
      .jpeg()
      .withExif({ IFD0: { Copyright: 'secret-place' } })
      .toBuffer();
    const out = (await processMenuLogo(input))!;
    const meta = await sharp(out).metadata();
    expect([meta.exif, meta.xmp, meta.icc]).toEqual([undefined, undefined, undefined]);
    expect(out.includes('secret-place')).toBe(false);
  });

  it('refuses SVG, GIF and what is not an image', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    const gif = await image(10, 10).gif().toBuffer();
    for (const input of [svg, gif, Buffer.from('hello')]) {
      expect(await processMenuLogo(input)).toBeUndefined();
    }
  });
});

describe('MenuPhotoStorage', () => {
  let dir: string;
  let storage: MenuPhotoStorage;
  const menuId = randomUUID();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cq-menu-photos-'));
    storage = new MenuPhotoStorage({ uploadsDir: dir } as never);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("stores under the menu's folder with a random name", async () => {
    const name = (await storage.write(menuId, Buffer.from('x'), 40))!;
    expect(name).toMatch(PHOTO_FILE);
    expect(await readdir(join(dir, 'menus', menuId))).toEqual([name]);
    expect(await storage.size(menuId, name)).toBe(1);
    expect(await storage.folders()).toEqual([menuId]);
    // Another menu does not have it.
    expect(await storage.size(randomUUID(), name)).toBeUndefined();
  });

  it('keeps the limit when uploads arrive at once', async () => {
    const id = randomUUID();
    const names = await Promise.all(
      Array.from({ length: 8 }, () => storage.write(id, Buffer.from('x'), 3)),
    );
    expect(names.filter((name) => name !== null)).toHaveLength(3);
    expect(await storage.list(id)).toHaveLength(3);
  });

  it('never leaves its folder', async () => {
    const outside = `${randomUUID()}.webp`;
    await writeFile(join(dir, outside), 'secret');
    const paths: Array<[string, string]> = [
      ['..', outside],
      [menuId, `../../${outside}`],
      [menuId, `..%2F..%2F${outside}`],
      [`${menuId}/..`, outside],
      [menuId, 'x.webp'],
      [menuId.toUpperCase(), outside],
    ];
    for (const [id, file] of paths) {
      expect(await storage.size(id, file)).toBeUndefined();
      expect(() => storage.read(id, file)).toThrow('Not a menu photo');
      await storage.remove(id, file);
    }
    await storage.removeMenu('..');
    await expect(storage.write('..', Buffer.from('x'), 40)).rejects.toThrow('Not a menu id');
    expect(await readdir(dir)).toContain(outside);
  });
});
