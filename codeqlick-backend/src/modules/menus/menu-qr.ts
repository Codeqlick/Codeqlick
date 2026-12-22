import QRCode from 'qrcode';

/** What both formats draw: error correction M, a quiet zone of 4 modules, black on white. */
const QR_OPTIONS = {
  margin: 4,
  errorCorrectionLevel: 'M',
  color: { dark: '#000000', light: '#FFFFFF' },
} as const;
/** About 17 cm at 300 dpi. */
export const QR_PNG_SIZE = 2048;

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The QR of `url` as an SVG (architecture 4.20): error correction M, a quiet zone of 4 modules,
 * crisp edges, black on white, and a `<title>` for assistive technology.
 */
export async function menuQrSvg(url: string, title: string): Promise<string> {
  const svg = await QRCode.toString(url, { type: 'svg', ...QR_OPTIONS });
  return svg
    .replace(/^<\?xml[^>]*\?>\s*/, '')
    .replace(/<svg\b([^>]*)>/, (_match, attributes: string) => {
      const base = /shape-rendering=/.test(attributes)
        ? attributes
        : `${attributes} shape-rendering="crispEdges"`;
      return `<svg${base} role="img"><title>${escapeXml(title)}</title>`;
    });
}

/**
 * The same QR as a PNG, `QR_PNG_SIZE` pixels wide and high (`qrcode` may round one pixel down),
 * drawn by the package itself and not from the SVG (architecture 4.20, 3c).
 */
export function menuQrPng(url: string): Promise<Buffer> {
  return QRCode.toBuffer(url, { type: 'png', width: QR_PNG_SIZE, ...QR_OPTIONS });
}
