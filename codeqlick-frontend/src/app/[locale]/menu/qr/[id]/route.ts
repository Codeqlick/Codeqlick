import { type NextRequest } from 'next/server';
import { isApiError } from '@/lib/api/errors';
import { fetchMenuQr, fetchMenuQrPng } from '@/lib/api/menus';

/**
 * The owner's QR code, drawn by the API and passed through here: the browser never calls the API.
 * An SVG, or with `?format=png` the PNG (architecture 4.20, 3c). `?download=1` saves it as a file.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const png = request.nextUrl.searchParams.get('format') === 'png';
  let file: string | ArrayBuffer | null;
  try {
    file = await (png ? fetchMenuQrPng(id) : fetchMenuQr(id));
  } catch (error) {
    const status = isApiError(error) && [401, 403].includes(error.status) ? error.status : 502;
    return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!file) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const headers: Record<string, string> = {
    'Content-Type': png ? 'image/png' : 'image/svg+xml; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened on its own runs no script.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  };
  if (request.nextUrl.searchParams.get('download') === '1') {
    headers['Content-Disposition'] = `attachment; filename="menu-qr.${png ? 'png' : 'svg'}"`;
  }
  return new Response(file, { headers });
}
