import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Mutex } from './mutex.ts';

describe('the mutex', () => {
  it('runs one job at a time, in order, and goes on after a failed one', async () => {
    const mutex = new Mutex();
    const order: string[] = [];
    let open: () => void = () => undefined;
    const first = mutex.run(async () => {
      order.push('first');
      await new Promise<void>((resolve) => (open = resolve));
    });
    const second = mutex.run(async () => {
      order.push('second');
      throw new Error('boom');
    });
    const third = mutex.run(async () => void order.push('third'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(order, ['first']);
    open();
    await first;
    await assert.rejects(second);
    await third;
    assert.deepEqual(order, ['first', 'second', 'third']);
  });

  it('waiting for a turn ends at once when it is aborted, and the line goes on', async () => {
    const mutex = new Mutex();
    let open: () => void = () => undefined;
    const first = mutex.run(() => new Promise<void>((resolve) => (open = resolve)));
    const controller = new AbortController();
    let ran = false;
    const waiting = mutex.run(async () => void (ran = true), controller.signal);
    const later = mutex.run(async () => 'later');
    controller.abort(new Error('stopped'));
    await assert.rejects(waiting, /stopped/);
    open();
    await first;
    assert.equal(await later, 'later');
    assert.equal(ran, false);
  });
});
