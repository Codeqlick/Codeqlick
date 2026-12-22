import { env } from '@/lib/env';
import { MENU_ID, MENU_PHOTO_FILE } from '@/lib/menu';

/**
 * Serves a menu's item photos at /menu-photo/<menu>/<file> on every host (architecture 4.20, 3a).
 * The files live in the API; the browser never calls it (BFF), so this handler fetches them
 * server-side. Nothing is kept here: the API answers 404 for a suspended menu, and the short
 * cache lets a suspension or a removal reach the browsers within minutes.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ menu: string; file: string }> },
) {
  const { menu, file } = await params;
  if (!MENU_ID.test(menu) || !MENU_PHOTO_FILE.test(file)) {
    return new Response('Not found', { status: 404 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${env.API_URL}/menus/photos/${menu}/${file}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return new Response('Image temporarily unavailable', { status: 503 });
  }
  if (!upstream.ok || !upstream.body) {
    return new Response('Not found', { status: upstream.status === 404 ? 404 : 502 });
  }

  const headers = new Headers({
    'Content-Type': 'image/webp',
    // Not `immutable` as other uploads: a takedown must not be held by caches for a year.
    'Cache-Control': 'public, max-age=300',
  });
  const length = upstream.headers.get('content-length');
  if (length) headers.set('Content-Length', length);
  return new Response(upstream.body, { headers });
}
