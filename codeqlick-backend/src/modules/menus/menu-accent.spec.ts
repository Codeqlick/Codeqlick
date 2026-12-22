import { describe, expect, it } from 'vitest';
import { accentProblem, contrastOnWhite } from './menu-accent.js';

const FORMAT = 'Use a colour like #d9177e';
const CONTRAST = 'Choose a darker colour: it must be readable on white';

describe('accent colour (architecture 4.20, 3b)', () => {
  it('computes the WCAG contrast against white', () => {
    expect(contrastOnWhite('#000000')).toBeCloseTo(21, 5);
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1, 5);
    expect(contrastOnWhite('#767676')).toBeCloseTo(4.54, 2);
    expect(contrastOnWhite('#777777')).toBeCloseTo(4.48, 2);
  });

  it('takes a colour that reaches 4.5:1, in either case', () => {
    for (const colour of ['#d9177e', '#D9177E', '#767676', '#000000']) {
      expect(accentProblem(colour)).toBeUndefined();
    }
  });

  it('refuses one below 4.5:1 instead of adjusting it', () => {
    for (const colour of ['#777777', '#ffffff', '#ff7dbe']) {
      expect(accentProblem(colour)).toBe(CONTRAST);
    }
  });

  it('refuses anything but # and six hexadecimal digits', () => {
    for (const colour of [
      '',
      'red',
      '#fff',
      '#000',
      '000000',
      '#00000000',
      '#00000g',
      '#000000;',
      ' #000000',
      '#000000\n',
      'rgb(0, 0, 0)',
      'url(https://evil.test/x)',
      '#000000 url(x)',
    ]) {
      expect([colour, accentProblem(colour)]).toEqual([colour, FORMAT]);
    }
  });
});
