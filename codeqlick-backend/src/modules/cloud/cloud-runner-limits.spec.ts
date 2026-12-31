import { describe, expect, it } from 'vitest';
import { DownloadSlots, WindowCounter } from './cloud-runner-limits.js';

describe('WindowCounter', () => {
  it('lets the limit through each minute and starts again after it', () => {
    let now = 1_000_000;
    const counter = new WindowCounter(3, () => now);
    expect([1, 2, 3, 4, 5].map(() => counter.hit('a'))).toEqual([true, true, true, false, false]);
    expect(counter.hit('b')).toBe(true);
    now += 60_000;
    expect(counter.hit('a')).toBe(true);
  });

  it('stays small under a flood of addresses', () => {
    let now = 0;
    const counter = new WindowCounter(1, () => now);
    for (let i = 0; i < 25_000; i += 1) counter.hit(`10.${i}`);
    expect(
      (counter as unknown as { windows: Map<string, unknown> }).windows.size,
    ).toBeLessThanOrEqual(10_000);
    now += 61_000;
    expect(counter.hit('fresh')).toBe(true);
  });
});

describe('DownloadSlots', () => {
  it('gives one place per key until it is freed, and freeing twice frees once', () => {
    const slots = new DownloadSlots();
    const first = slots.acquire('m');
    expect(first).not.toBeNull();
    expect(slots.acquire('m')).toBeNull();
    expect(slots.acquire('other')).not.toBeNull();
    first?.();
    const second = slots.acquire('m');
    expect(second).not.toBeNull();
    first?.(); // a late, repeated free of the first must not free the second's place
    expect(slots.isHeld('m')).toBe(true);
    second?.();
    expect(slots.isHeld('m')).toBe(false);
  });
});
