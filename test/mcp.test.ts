import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockPage, setupDatabaseResolution } from './fixtures/notion-data';

type Tool = { handler: (params: Record<string, unknown>) => Promise<string> };

describe('MCP server', () => {
  let tools: Record<string, Tool>;
  const mockClient = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('../src/client', () => ({ getClient: () => mockClient, initClient: vi.fn() }));
    vi.doMock('mcp-stdio', () => ({
      createMcpServer: vi.fn(async (config: { tools: Record<string, Tool> }) => { tools = config.tools; }),
    }));
    const { startMcpServer } = await import('../src/mcp');
    await startMcpServer();
  });

  it('page_create creates the page in the resolved data source', async () => {
    setupDatabaseResolution(mockClient);
    mockClient.post.mockResolvedValue(mockPage);

    await tools.page_create.handler({ parent_id: 'db-123', title: 'X' });

    expect(mockClient.post).toHaveBeenCalledWith('pages', expect.objectContaining({
      parent: { type: 'data_source_id', data_source_id: 'ds-456' },
    }));
  });
});
