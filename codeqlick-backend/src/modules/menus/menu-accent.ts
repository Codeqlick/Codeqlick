/**
 * A menu's accent colour (architecture 4.20, 3b): `#rrggbb` that can be read on white, the
 * background of the page and of the poster. A colour is refused, never adjusted.
 */

export const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/;
/** WCAG AA for normal text. */
export const ACCENT_MIN_CONTRAST = 4.5;

/** The WCAG 2 contrast ratio of a `#rrggbb` colour against white, not rounded. */
export function contrastOnWhite(colour: string): number {
  const [red, green, blue] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(colour.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return 1.05 / (luminance + 0.05);
}

/** Why a colour can't be used, or undefined when it can. */
export function accentProblem(colour: string): string | undefined {
  if (!ACCENT_PATTERN.test(colour)) return 'Use a colour like #d9177e';
  if (contrastOnWhite(colour) < ACCENT_MIN_CONTRAST) {
    return 'Choose a darker colour: it must be readable on white';
  }
  return undefined;
}
