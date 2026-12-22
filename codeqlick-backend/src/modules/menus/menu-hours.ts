import { z } from 'zod';
import { TIME_PATTERN, WEEKDAYS, type Interval, type Weekday } from '../bookings/booking-time.js';

/**
 * A menu's weekly opening hours (architecture 4.20, 3c): the weekly shape of Citas and bookings,
 * with up to 2 ranges a day. Unlike their free hours, a range whose end is earlier than its start
 * closes after midnight and belongs to the day it opens.
 */
export type OpeningHours = Record<Weekday, Interval[]>;

export const MAX_RANGES_PER_DAY = 2;
const DAY_MINUTES = 24 * 60;

// Lenient on purpose: a third range or a time that can't be read is the service's 422.
const range = z.object({ start: z.string().max(20), end: z.string().max(20) }).strict();
const ranges = z.array(range).max(20);

/** The shape alone: all seven days present and nothing else (anything else is a 400). */
export const openingHoursInput = z
  .object(
    Object.fromEntries(WEEKDAYS.map((day) => [day, ranges])) as {
      [K in Weekday]: typeof ranges;
    },
  )
  .strict();

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Why a day's ranges can't be used, or undefined when they can. */
function dayProblem(day: Interval[]): string | undefined {
  if (day.length > MAX_RANGES_PER_DAY) return `At most ${MAX_RANGES_PER_DAY} time ranges a day`;
  if (day.some(({ start, end }) => !TIME_PATTERN.test(start) || !TIME_PATTERN.test(end))) {
    return 'Write times as HH:MM, from 00:00 to 23:59';
  }
  if (day.some(({ start, end }) => start === end)) {
    return 'A time range cannot start and end at the same time';
  }
  // A range past midnight counts to its real end.
  const spans = day
    .map(({ start, end }) => {
      const from = minutes(start);
      const to = minutes(end);
      return { from, to: to < from ? to + DAY_MINUTES : to };
    })
    .toSorted((a, b) => a.from - b.from);
  if (spans.some((span, index) => index > 0 && span.from < spans[index - 1]!.to)) {
    return 'The time ranges of a day overlap';
  }
  return undefined;
}

/** One problem per day at most, with the path the save answers 422 with. */
export function openingHoursIssues(hours: OpeningHours): Array<{ path: string; message: string }> {
  return WEEKDAYS.flatMap((day) => {
    const message = dayProblem(hours[day]);
    return message ? [{ path: `openingHours.${day}`, message }] : [];
  });
}

/** The hours as stored and returned: the days in order, and null when all seven are closed. */
export function normalizeOpeningHours(hours: OpeningHours): OpeningHours | null {
  if (WEEKDAYS.every((day) => hours[day].length === 0)) return null;
  return Object.fromEntries(WEEKDAYS.map((day) => [day, hours[day]])) as OpeningHours;
}

/** The stored column, read as null when it is empty or no longer valid. */
export function readOpeningHours(value: unknown): OpeningHours | null {
  const parsed = openingHoursInput.safeParse(value);
  if (!parsed.success || openingHoursIssues(parsed.data).length > 0) return null;
  return normalizeOpeningHours(parsed.data);
}
