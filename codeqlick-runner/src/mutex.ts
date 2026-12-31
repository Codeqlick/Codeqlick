/** One at a time, in the order they asked. Used for downloads and for creating containers. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  /** Waiting for a turn ends when `signal` aborts: the job is then never run. */
  run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.tail;
    let release: () => void = () => undefined;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tail = previous.then(() => mine);
    return (async () => {
      try {
        await waitFor(previous, signal);
        signal?.throwIfAborted();
        return await job();
      } finally {
        release();
      }
    })();
  }
}

function waitFor(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
    );
  });
}
