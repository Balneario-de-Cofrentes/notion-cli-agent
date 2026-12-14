import { describe, it, expect } from 'vitest';
import { createLimiter } from '../../src/utils/concurrency';

const tick = () => new Promise(resolve => setImmediate(resolve));

describe('createLimiter()', () => {
  it('never runs more than `concurrency` tasks at once', async () => {
    const limit = createLimiter(2);
    let running = 0;
    let peak = 0;
    const release: Array<() => void> = [];

    const tasks = Array.from({ length: 5 }, (_, i) => limit(async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise<void>(resolve => release.push(resolve));
      running--;
      return i;
    }));

    await tick();
    expect(running).toBe(2);
    while (release.length) {
      release.shift()!();
      await tick();
    }
    await expect(Promise.all(tasks)).resolves.toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
  });

  it('frees the slot when a task rejects', async () => {
    const limit = createLimiter(1);
    await expect(limit(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(limit(async () => 'next')).resolves.toBe('next');
  });

  it('rejects a concurrency below 1', () => {
    expect(() => createLimiter(0)).toThrow('Concurrency must be a positive integer');
  });
});
