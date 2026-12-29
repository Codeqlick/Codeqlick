import type { AppLocale } from '@/i18n/routing';

/** A dish of the example menu, as `AppPages.menu.pic.items` has it. */
export type ExampleItem = { name: string; price: string };

/**
 * The days of the example booking page. Only the weekday and the day number are ever shown (no
 * month, no year), so the picture never shows a date that has gone by.
 */
export const EXAMPLE_DAYS = [1, 2, 3, 4].map((day) => new Date(Date.UTC(2027, 2, day)));

const tag = (locale: AppLocale) => (locale === 'es' ? 'es-ES' : 'en-GB');

/** "lun 1" / "Mon 1". */
export const dayFormatter = (locale: AppLocale) =>
  new Intl.DateTimeFormat(tag(locale), { timeZone: 'UTC', weekday: 'short', day: 'numeric' });

/** "lunes" / "Monday": the weekday of the picked day, to which the picked time is added. */
export const weekdayFormatter = (locale: AppLocale) =>
  new Intl.DateTimeFormat(tag(locale), { timeZone: 'UTC', weekday: 'long' });
