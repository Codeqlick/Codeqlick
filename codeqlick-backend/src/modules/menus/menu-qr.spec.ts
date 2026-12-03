import { describe, expect, it } from 'vitest';
import { menuQrSvg } from './menu-qr.js';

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
