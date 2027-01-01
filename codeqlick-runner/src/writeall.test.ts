import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { writeAll } from './writeall.ts';

describe('writing everything', () => {
  it('goes on after a short write until all is written', async () => {
    const got: number[] = [];
    await writeAll(
      {
        write: async (_b, offset, length) => {
          const n = Math.min(3, length);
          for (let i = 0; i < n; i += 1) got.push(offset + i);
          return { bytesWritten: n };
        },
      },
      new Uint8Array(10),
    );
    assert.deepEqual(got, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('a write that makes no progress is a full disk, not the app', async () => {
    await assert.rejects(
      writeAll({ write: async () => ({ bytesWritten: 0 }) }, new Uint8Array(4)),
      (error: { code?: string }) => error.code === 'ENOSPC',
    );
  });
});
