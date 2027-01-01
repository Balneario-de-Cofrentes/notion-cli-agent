import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Command } from 'commander';

describe('List Command', () => {
  let program: Command;

  const printed = () => vi.mocked(console.log).mock.calls.map(([line]) => String(line));

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('../../src/utils/workspace-resolver', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../../src/utils/workspace-resolver')>()),
      readWorkspace: () => ({
        version: 1,
        registry: [
          { id: 'db-1', dataSourceId: 'ds-1', title: 'Board (Tasks)' },
          { id: 'db-1', dataSourceId: 'ds-2', title: 'Board (Archive)' },
          { id: 'db-2', title: 'Other' },
        ],
      }),
    }));
    const { registerListCommand } = await import('../../src/commands/list');
    program = new Command();
    registerListCommand(program);
  });

  it('prints each database id once with --ids-only', async () => {
    await program.parseAsync(['node', 'test', 'list', '--ids-only']);
    expect(printed()).toEqual(['db-1', 'db-2']);
  });

  it('tells the sources of one database apart in the table', async () => {
    await program.parseAsync(['node', 'test', 'list']);
    const output = printed().join('\n');
    expect(output).toMatch(/Board \(Tasks\)\s+ds-1/);
    expect(output).toMatch(/Board \(Archive\)\s+ds-2/);
    expect(output).toMatch(/Other\s+db-2/);
  });
});
