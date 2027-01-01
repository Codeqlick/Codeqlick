import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { backoffMs, CrashLog } from './backoff.ts';

describe('backoff', () => {
  it('goes 1, 2, 4... up to 60 seconds', () => {
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 100].map(backoffMs),
      [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000],
    );
  });

  it('is the first wait for nonsense', () => {
    assert.equal(backoffMs(-1), 1000);
    assert.equal(backoffMs(Number.NaN), 1000);
  });
});

describe('flapping', () => {
  it('is three crashes within ten minutes', () => {
    const log = new CrashLog();
    log.record(0);
    log.record(60_000);
    assert.equal(log.flapping(60_000), false);
    log.record(120_000);
    assert.equal(log.flapping(120_000), true);
  });

  it('forgets crashes older than ten minutes', () => {
    const log = new CrashLog();
    log.record(0);
    log.record(1000);
    log.record(2000);
    assert.equal(log.flapping(2000), true);
    assert.equal(log.flapping(10 * 60_000 + 2000), false);
    log.record(10 * 60_000 + 3000);
    assert.equal(log.flapping(10 * 60_000 + 3000), false);
  });
});
