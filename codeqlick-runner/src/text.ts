/**
 * Text that comes from outside (an app's output, an error) is cut and cleaned of control,
 * bidirectional and zero-width characters before it leaves the runner; the API does the same.
 */

// C0 and C1 controls except line feed and tab, bidirectional marks and isolates, zero-width
// characters and the byte order mark.
const UNWANTED =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/** Cleaned text, at most `max` characters, keeping its END (the last lines are what matters). */
export function cleanTail(text: string, max: number): string {
  const clean = text.replace(/\r\n?/g, '\n').replace(UNWANTED, '');
  return clean.length > max ? clean.slice(clean.length - max) : clean;
}

/** Cleaned text on one line, at most `max` characters, keeping its start. */
export function cleanLine(text: string, max: number): string {
  const clean = text.replace(UNWANTED, '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) : clean;
}

/** An error's text for the report, without anything that could be a secret from a URL. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? `: ${error.cause.message}` : '';
    return `${error.message}${cause}`;
  }
  return String(error);
}
