import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const menu = '11111111-2222-4333-8444-555555555555';
const file = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';

const get = (params: { menu: string; file: string }) =>
  GET(new Request('https://menu.example/menu-photo/x/y'), { params: Promise.resolve(params) });

const upstream = vi.fn<typeof fetch>();
vi.stubGlobal('fetch', upstream);

afterEach(() => upstream.mockReset());

describe('/menu-photo/<menu>/<file> (architecture 4.20, 3a)', () => {
  it('passes the API’s photo on, cached for five minutes only', async () => {
    upstream.mockResolvedValue(new Response('bytes', { headers: { 'content-length': '5' } }));
    const response = await get({ menu, file });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('bytes');
    expect(response.headers.get('content-type')).toBe('image/webp');
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    expect(response.headers.get('content-length')).toBe('5');
    const [url, init] = upstream.mock.calls[0] ?? [];
    expect(String(url)).toMatch(new RegExp(`/menus/photos/${menu}/${file}$`));
    expect(init?.cache).toBe('no-store');
  });

  it('asks the API nothing for anything that is not a menu id and a photo name', async () => {
    for (const params of [
      { menu: '..', file },
      { menu: 'bar-alba', file },
      { menu, file: '../secret' },
      { menu, file: file.replace('.webp', '.png') },
      { menu, file: `x${file}` },
    ]) {
      expect((await get(params)).status).toBe(404);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('keeps the API’s 404 (unknown or suspended), with no cache', async () => {
    upstream.mockResolvedValue(new Response('no', { status: 404 }));
    const response = await get({ menu, file });
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBeNull();
  });

  it('answers 502 for another API error and 503 when the API is unreachable', async () => {
    upstream.mockResolvedValue(new Response('no', { status: 500 }));
    expect((await get({ menu, file })).status).toBe(502);
    upstream.mockRejectedValue(new Error('down'));
    expect((await get({ menu, file })).status).toBe(503);
  });
});
