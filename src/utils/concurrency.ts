/**
 * Bounded concurrency for API fan-out.
 *
 * `createLimiter(n)` returns a function that runs async tasks with at most `n`
 * in flight; extra tasks wait in FIFO order. Request *rate* is the client's
 * concern (see RateLimiter in client.ts); this only bounds parallelism so a
 * wide page does not open hundreds of sockets at once.
 */
export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

export function createLimiter(concurrency: number): Limiter {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error('Concurrency must be a positive integer');
  }

  let active = 0;
  const waiting: Array<() => void> = [];

  const release = () => {
    active--;
    waiting.shift()?.();
  };

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= concurrency) {
      await new Promise<void>(resolve => waiting.push(resolve));
    }
    active++;
    try {
      return await task();
    } finally {
      release();
    }
  };
}
