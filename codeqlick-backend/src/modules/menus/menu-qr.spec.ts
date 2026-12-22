import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { menuQrPng, menuQrSvg } from './menu-qr.js';

describe('menuQrSvg', () => {
  it('draws an SVG with a title, crisp edges and no XML declaration', async () => {
    const svg = await menuQrSvg('https://menu.codeqlick.com/es/bar', 'Bar Luna');
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('role="img"><title>Bar Luna</title>');
    expect(svg).toContain('shape-rendering="crispEdges"');
  });

  // The website injects this SVG as HTML (the poster page): a name must stay text.
  it('escapes the title, so a name can never become markup', async () => {
    const svg = await menuQrSvg(
      'https://menu.codeqlick.com/es/x',
      '</title><script>alert(1)</script><img src=x onerror="alert(2)"> & co',
    );
    expect(svg).not.toMatch(/<script|<img|<\/title><script/);
    expect(svg).toContain(
      '<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=&quot;alert(2)&quot;&gt; &amp; co</title>',
    );
    expect(svg.match(/<title>/g)).toHaveLength(1);
  });

  it('never writes the URL as text', async () => {
    const svg = await menuQrSvg('https://evil.test/"><script>', 'Menu');
    expect(svg).not.toContain('evil.test');
    expect(svg).not.toContain('<script');
  });
});

describe('menuQrPng', () => {
  it('draws a PNG of 2048 px, black on white, with the quiet zone', async () => {
    const png = await menuQrPng('https://menu.codeqlick.com/es/bar');
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(info.height);
    expect([2047, 2048]).toContain(info.width);
    expect([...new Set(data)].toSorted((a, b) => a - b)).toEqual([0, 255]);
    // 4 modules of quiet zone around at most 57 modules (version 10): well over 100 px.
    expect(data.subarray(0, info.width * 100).every((value) => value === 255)).toBe(true);
  });
});
