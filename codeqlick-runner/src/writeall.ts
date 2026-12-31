export interface Writable {
  write(buffer: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
}

/**
 * `FileHandle.write` may write less than it was given (a disk that fills up does it). Everything is
 * written or this throws: a write that makes no progress is a full disk, an error of the machine
 * and never a fault of the app whose files these are.
 */
export async function writeAll(handle: Writable, data: Uint8Array): Promise<void> {
  let done = 0;
  while (done < data.length) {
    const { bytesWritten } = await handle.write(data, done, data.length - done);
    if (bytesWritten <= 0) {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    }
    done += bytesWritten;
  }
}
