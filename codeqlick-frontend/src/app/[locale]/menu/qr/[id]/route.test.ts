import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const api = vi.hoisted(() => ({ svg: vi.fn(), png: vi.fn() }));
vi.mock('@/lib/api/menus', () => ({ fetchMenuQr: api.svg, fetchMenuQrPng: api.png }));

const get = (query = '') =>
  GET(new NextRequest(`https://menu.example/es/menu/qr/m1${query}`), {
    params: Promise.resolve({ id: 'm1' }),
  });

describe('the QR route (architecture 4.20, 3c)', () => {
  it('passes the PNG through, saved as menu-qr.png', async () => {
    api.png.mockResolvedValue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer);
    const response = await get('?format=png&download=1');
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="menu-qr.png"');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(api.png).toHaveBeenCalledWith('m1');
  });

  it('stays the SVG without a format, and is a 404 when the API has no QR', async () => {
    api.svg.mockResolvedValue('<svg/>');
    const response = await get('?download=1');
    expect(response.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="menu-qr.svg"');
    api.png.mockResolvedValue(null);
    expect((await get('?format=png')).status).toBe(404);
  });
});
