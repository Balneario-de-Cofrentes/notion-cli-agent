/** A status line on stderr, redrawn in place. Silent when stderr is not a terminal. */
export interface Progress {
  update(text: string): void;
  clear(): void;
}

export function createProgress(enabled = true): Progress {
  const write = (text: string): void => {
    if (enabled && process.stderr.isTTY) process.stderr.write(`\r\x1b[K${text}`);
  };
  return { update: write, clear: () => write('') };
}
