import { describe, expect, it } from 'vitest';
import { intervalsToText, textToIntervals } from './booking';

describe('textToIntervals', () => {
  it('reads the hours of a day', () => {
    expect(textToIntervals('9:00-13:00, 16:00 – 18:30')).toEqual([
      { start: '09:00', end: '13:00' },
      { start: '16:00', end: '18:30' },
    ]);
    expect(textToIntervals('')).toEqual([]);
    expect(textToIntervals('0930-1100')).toEqual([{ start: '09:30', end: '11:00' }]);
  });

  it('refuses what it cannot read or ends before it starts', () => {
    expect(textToIntervals('mañana')).toBeNull();
    expect(textToIntervals('13:00-09:00')).toBeNull();
  });

  it('writes them back', () => {
    expect(intervalsToText([{ start: '09:00', end: '13:00' }])).toBe('09:00-13:00');
  });
});

describe('textToIntervals with ranges past midnight (a menu’s opening hours)', () => {
  const read = (text: string) => textToIntervals(text, { overnight: true });

  it('takes an end earlier than the start, which Citas and bookings keep refusing', () => {
    expect(read('20:00-02:00')).toEqual([{ start: '20:00', end: '02:00' }]);
    expect(read('18:00-00:00')).toEqual([{ start: '18:00', end: '00:00' }]);
    expect(textToIntervals('20:00-02:00')).toBeNull();
    expect(textToIntervals('18:00-24:00')).toEqual([{ start: '18:00', end: '24:00' }]);
  });

  it('refuses equal times, 24:00 and times that do not exist', () => {
    for (const text of ['10:00-10:00', '18:00-24:00', '25:00-02:00', '10:75-11:00']) {
      expect(read(text), text).toBeNull();
    }
  });
});
