import { describe, it, expect, afterEach, vi } from 'vitest';
import { createProgress } from '../../src/utils/progress';

describe('createProgress()', () => {
  const originalIsTTY = process.stderr.isTTY;
  const draw = (isTTY: boolean, enabled?: boolean) => {
    process.stderr.isTTY = isTTY;
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const progress = createProgress(enabled);
    progress.update('10 pages');
    progress.clear();
    return write.mock.calls.map(([text]) => text);
  };

  afterEach(() => {
    process.stderr.isTTY = originalIsTTY;
    vi.restoreAllMocks();
  });

  it('redraws one line and clears it', () => {
    expect(draw(true)).toEqual(['\r\x1b[K10 pages', '\r\x1b[K']);
  });

  it('is silent without a terminal or when disabled', () => {
    expect(draw(false)).toEqual([]);
    expect(draw(true, false)).toEqual([]);
  });
});
