import QRCode from 'qrcode';
import styles from './AppPictures.module.css';

const QUIET = 4;

/**
 * A real QR code of `text`, drawn as one SVG path in the brand's ink on white (error correction
 * M and a quiet zone of 4 modules, as Menu's own posters). The pictures only ever give it an
 * address of ours that exists, so a scan of the picture leads somewhere true. Decoration: the
 * picture around it is hidden from assistive technology.
 */
export function QrMark({ text }: { text: string }) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const size = modules.size;
  let path = '';
  for (let row = 0; row < size; row++) {
    let run = 0;
    for (let col = 0; col <= size; col++) {
      const dark = col < size && modules.get(row, col) === 1;
      if (dark) {
        run++;
      } else if (run > 0) {
        path += `M${col - run + QUIET} ${row + QUIET}h${run}v1h-${run}z`;
        run = 0;
      }
    }
  }
  const side = size + QUIET * 2;
  return (
    <svg
      className={styles.qr}
      viewBox={`0 0 ${side} ${side}`}
      shapeRendering="crispEdges"
      focusable="false"
      aria-hidden="true"
    >
      <rect className={styles.qrLight} width={side} height={side} />
      <path className={styles.qrDark} d={path} />
    </svg>
  );
}
