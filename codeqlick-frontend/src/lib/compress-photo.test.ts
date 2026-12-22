// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compressLogo, compressPhoto } from './compress-photo';

/** What was done to the canvas, in order. */
let calls: string[];
let sizes: string[];
const context = {
  fillStyle: '',
  fillRect: (...box: number[]) => calls.push(`fill ${context.fillStyle} ${box.join(' ')}`),
  drawImage: (..._args: unknown[]) => calls.push('draw'),
};
const close = vi.fn();
let bitmap = { width: 800, height: 400 };

beforeEach(() => {
  calls = [];
  sizes = [];
  context.fillStyle = '';
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ ...bitmap, close })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    done,
    type,
  ) {
    sizes.push(`${this.width}x${this.height}`);
    done(new Blob(['x'], { type }));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  close.mockClear();
  bitmap = { width: 800, height: 400 };
});

const png = new File(['x'], 'a.png', { type: 'image/png' });

describe('compressPhoto', () => {
  it('paints white under the picture, so what was transparent is not black in the JPEG', async () => {
    const photo = await compressPhoto(png);
    expect(calls).toEqual(['fill #ffffff 0 0 800 400', 'draw']);
    expect(photo.type).toBe('image/jpeg');
  });
});

describe('compressLogo (architecture 4.20, 3b)', () => {
  it('sends a PNG of at most 400 px, with nothing painted under it', async () => {
    const logo = await compressLogo(png);
    expect(logo.type).toBe('image/png');
    expect(logo.name).toBe('logo.png');
    expect(sizes).toEqual(['400x200']);
    expect(calls).toEqual(['draw']);
    expect(close).toHaveBeenCalled();
  });

  it('never enlarges', async () => {
    bitmap = { width: 120, height: 60 };
    await compressLogo(png);
    expect(sizes).toEqual(['120x60']);
  });

  it('refuses anything but PNG, JPEG or WebP, an SVG included', async () => {
    const svg = new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' });
    await expect(compressLogo(svg)).rejects.toThrow();
    expect(createImageBitmap).not.toHaveBeenCalled();
  });
});
