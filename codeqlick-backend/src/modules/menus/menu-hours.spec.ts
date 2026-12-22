import { describe, expect, it } from 'vitest';
import type { Interval, Weekday } from '../bookings/booking-time.js';
import {
  normalizeOpeningHours,
  openingHoursInput,
  openingHoursIssues,
  readOpeningHours,
  type OpeningHours,
} from './menu-hours.js';

const closed: OpeningHours = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
const range = (text: string): Interval => {
  const [start, end] = text.split('-') as [string, string];
  return { start, end };
};
const week = (days: Partial<Record<Weekday, string[]>>): OpeningHours => ({
  ...closed,
  ...Object.fromEntries(Object.entries(days).map(([day, texts]) => [day, texts.map(range)])),
});
const problem = (...texts: string[]) => openingHoursIssues(week({ tue: texts }));

describe('opening hours (architecture 4.20, 3c)', () => {
  it('takes two ranges, adjacent ones and ranges that close after midnight', () => {
    for (const texts of [
      ['13:00-16:00', '20:00-23:30'],
      ['20:00-23:30', '13:00-16:00'],
      ['09:00-13:00', '13:00-18:00'],
      ['20:00-02:00'],
      ['20:00-00:00'],
      ['00:00-23:59'],
      // 01:00 is the early morning of the same day; the next day's ranges are not compared.
      ['01:00-03:00', '20:00-02:00'],
    ]) {
      expect([texts, problem(...texts)]).toEqual([texts, []]);
    }
    expect(openingHoursIssues(week({ mon: ['20:00-02:00'], tue: ['01:00-03:00'] }))).toEqual([]);
  });

  it('refuses times that are not HH:MM, 24:00 among them', () => {
    for (const text of ['13:00-24:00', '24:00-02:00', '9:00-13:00', '13:60-14:00', '-14:00']) {
      expect([text, problem(text)]).toEqual([
        text,
        [{ path: 'openingHours.tue', message: 'Write times as HH:MM, from 00:00 to 23:59' }],
      ]);
    }
  });

  it('refuses equal times, an overlap and a third range', () => {
    const message = (text: string) => [{ path: 'openingHours.tue', message: text }];
    for (const text of ['13:00-13:00', '00:00-00:00']) {
      expect(problem(text)).toEqual(message('A time range cannot start and end at the same time'));
    }
    for (const texts of [
      ['13:00-16:00', '15:00-18:00'],
      ['20:00-02:00', '23:00-23:30'],
      ['23:00-23:30', '20:00-02:00'],
      ['13:00-16:00', '13:00-16:00'],
    ]) {
      expect(problem(...texts)).toEqual(message('The time ranges of a day overlap'));
    }
    expect(problem('09:00-10:00', '11:00-12:00', '13:00-14:00')).toEqual(
      message('At most 2 time ranges a day'),
    );
  });

  it('names every day with a problem', () => {
    const hours = week({ mon: ['10:00-10:00'], sun: ['x-y'] });
    expect(openingHoursIssues(hours).map((issue) => issue.path)).toEqual([
      'openingHours.mon',
      'openingHours.sun',
    ]);
  });

  it('wants all seven days and nothing else', () => {
    const { sun: _sun, ...six } = closed;
    for (const value of [
      six,
      { ...closed, holiday: [] },
      { ...closed, mon: '13:00-16:00' },
      { ...closed, mon: [{ start: '13:00' }] },
      { ...closed, mon: [{ start: '13:00', end: '14:00', note: 'x' }] },
      [],
      'always',
    ]) {
      expect(openingHoursInput.safeParse(value).success).toBe(false);
    }
  });

  it('turns seven closed days into null and keeps the days in order', () => {
    expect(normalizeOpeningHours(closed)).toBeNull();
    const { sun, ...six } = week({ sat: ['13:00-16:00'] });
    const shuffled = { sun, ...six };
    expect(Object.keys(normalizeOpeningHours(shuffled)!)).toEqual([
      'mon',
      'tue',
      'wed',
      'thu',
      'fri',
      'sat',
      'sun',
    ]);
  });

  it('reads a stored value that no longer validates as null', () => {
    const hours = week({ fri: ['20:00-02:00'] });
    expect(readOpeningHours(hours)).toEqual(hours);
    for (const value of [null, undefined, {}, closed, week({ fri: ['20:00-20:00'] })]) {
      expect(readOpeningHours(value)).toBeNull();
    }
  });
});
