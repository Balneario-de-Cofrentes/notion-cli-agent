import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Command } from 'commander';
import { mockPage, mockDatabase, mockBlockChildren, mockBlock, mockHeadingBlock, mockCodeBlock, setupDatabaseResolution, mockMultiDsDatabase, mockDataSource } from '../fixtures/notion-data';

// Schema variant used by the --attach tests: mockDatabase plus a files property
const dbWithFilesProperty = {
  ...mockDatabase,
  properties: {
    ...mockDatabase.properties,
    Attachments: { id: 'attach', type: 'files', files: {} },
  },
};

describe('Pages Command', () => {
  let program: Command;
  let mockClient: any;
  let mockFS: Map<string, string>;

  beforeEach(async () => {
    vi.resetModules();
    mockFS = new Map();

    // Create mock client
    mockClient = {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      postForm: vi.fn(),
    };

    // Mock the client module
    vi.doMock('../../src/client', () => ({
      getClient: () => mockClient,
      initClient: vi.fn(),
    }));

    // Mock fs module (needed for page write/edit commands and file uploads)
    vi.doMock('fs', () => ({
      readFileSync: vi.fn((path: string) => {
        if (mockFS.has(path)) {
          return mockFS.get(path);
        }
        throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      }),
      existsSync: vi.fn((path: string) => mockFS.has(path)),
      writeFileSync: vi.fn(),
      promises: {
        stat: vi.fn(async (path: string) => {
          if (!mockFS.has(path)) throw new Error('ENOENT');
          return { size: String(mockFS.get(path)).length };
        }),
        readFile: vi.fn(async (path: string) => Buffer.from(String(mockFS.get(path)))),
        open: vi.fn(),
      },
    }));

    // Import command and register it
    const { registerPagesCommand } = await import('../../src/commands/pages');
    program = new Command();
    registerPagesCommand(program);
  });

  describe('page get', () => {
    it('should get page by ID', async () => {
      mockClient.get.mockResolvedValue(mockPage);

      await program.parseAsync(['node', 'test', 'page', 'get', 'page-123']);

      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123');
      expect(console.log).toHaveBeenCalledWith('Test Page');
      expect(console.log).toHaveBeenCalledWith('ID:', 'page-123');
    });

    it('should get page with content', async () => {
      mockClient.get.mockResolvedValueOnce(mockPage).mockResolvedValueOnce(mockBlockChildren);

      await program.parseAsync(['node', 'test', 'page', 'get', 'page-123', '--content']);

      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123');
      expect(mockClient.get).toHaveBeenCalledWith('blocks/page-123/children');
      expect(console.log).toHaveBeenCalledWith('Page:', 'Test Page');
      expect(console.log).toHaveBeenCalledWith('ID:', 'page-123');
    });

    it('should output JSON when --json flag is used', async () => {
      mockClient.get.mockResolvedValue(mockPage);

      await program.parseAsync(['node', 'test', 'page', 'get', 'page-123', '--json']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "page"'));
    });

    it('should output JSON with content when both --json and --content are used', async () => {
      mockClient.get.mockResolvedValueOnce(mockPage).mockResolvedValueOnce(mockBlockChildren);

      await program.parseAsync(['node', 'test', 'page', 'get', 'page-123', '--content', '--json']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"page"'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"blocks"'));
    });
  });

  describe('page create', () => {
    it('should create page in database with title', async () => {
      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Page',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('pages', {
        parent: { database_id: 'db-123' },
        properties: {
          Name: {
            title: [{ text: { content: 'New Page' } }],
          },
        },
      });

      expect(console.log).toHaveBeenCalledWith('✅ Page created');
      expect(console.log).toHaveBeenCalledWith('ID:', 'new-page-123');
      expect(console.log).toHaveBeenCalledWith('URL:', 'https://notion.so/new-page-123');
    });

    it('should create page under parent page using "title" property key', async () => {
      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'page-456',
        '--parent-type', 'page',
        '--title', 'Subpage',
      ]);

      // Non-DB pages use 'title' as property key, not 'Name'
      expect(mockClient.post).toHaveBeenCalledWith('pages', {
        parent: { page_id: 'page-456' },
        properties: {
          title: {
            title: [{ text: { content: 'Subpage' } }],
          },
        },
      });
    });

    it('should auto-detect title property from database schema', async () => {
      const customDb = {
        ...mockDatabase,
        properties: {
          'Task Name': { id: 'task-name', type: 'title', title: {} },
          Status: { id: 'status', type: 'status', status: {} },
        },
      };
      setupDatabaseResolution(mockClient, customDb);

      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Task',
      ]);

      expect(mockClient.get).toHaveBeenCalledWith('databases/db-123');
      expect(mockClient.get).toHaveBeenCalledWith('data_sources/ds-456');
      expect(mockClient.post).toHaveBeenCalledWith('pages', {
        parent: { type: 'data_source_id', data_source_id: 'ds-456' },
        properties: {
          'Task Name': {
            title: [{ text: { content: 'New Task' } }],
          },
        },
      });
    });

    it('should use custom title property name', async () => {
      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Page',
        '--title-prop', 'Title',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('pages', {
        parent: { database_id: 'db-123' },
        properties: {
          Title: {
            title: [{ text: { content: 'New Page' } }],
          },
        },
      });
    });

    it('should create page with additional properties', async () => {
      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Page',
        '--prop', 'Status=Done',
        '--prop', 'Priority=High',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('pages', {
        parent: { database_id: 'db-123' },
        properties: {
          Name: {
            title: [{ text: { content: 'New Page' } }],
          },
          Status: {
            select: { name: 'Done' },
          },
          Priority: {
            select: { name: 'High' },
          },
        },
      });
    });

    it('should create the page in the data source when --parent is a data_source id', async () => {
      mockClient.get.mockImplementation(async (path: string) => {
        if (path === 'data_sources/ds-456') return mockDataSource;
        throw Object.assign(new Error('Notion API Error (404): not found'), { status: 404 });
      });
      mockClient.post.mockResolvedValue(mockPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create', '--parent', 'ds-456', '--title', 'X', '--title-prop', 'Name',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('pages', expect.objectContaining({
        parent: { type: 'data_source_id', data_source_id: 'ds-456' },
      }));
    });

    it('should create in the source given by --data-source-id, and fail if it does not exist', async () => {
      const { setGlobalDataSourceId } = await import('../../src/utils/database-resolver');
      const create = ['node', 'test', 'page', 'create', '--parent', 'db-123', '--title', 'X'];
      mockClient.post.mockResolvedValue(mockPage);

      setGlobalDataSourceId('ds-456');
      mockClient.get.mockResolvedValueOnce(mockDataSource);
      await program.parseAsync(create);
      expect(mockClient.post).toHaveBeenCalledWith('pages', expect.objectContaining({
        parent: { type: 'data_source_id', data_source_id: 'ds-456' },
      }));

      setGlobalDataSourceId('ds-typo');
      mockClient.get.mockRejectedValueOnce(new Error('Notion API Error (404): not found'));
      await expect(program.parseAsync(create)).rejects.toThrow('process.exit(1)');
      expect(mockClient.post).toHaveBeenCalledTimes(1);
    });

    it('should list the data sources instead of creating when the database has several', async () => {
      mockClient.get.mockResolvedValue({
        ...mockMultiDsDatabase,
        data_sources: [{ id: 'ds-1', name: 'One' }, { id: 'ds-2', name: 'Two' }],
      });

      await expect(program.parseAsync([
        'node', 'test', 'page', 'create', '--parent', 'db-123', '--title', 'X',
      ])).rejects.toThrow();

      expect(console.error).toHaveBeenCalledWith('Error:', expect.stringContaining('--data-source-id'));
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    it('should use database schema types for --prop when parent is database', async () => {
      // mockDatabase has Status as type 'status' and Priority as type 'select'
      setupDatabaseResolution(mockClient);
      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Task',
        '--prop', 'Status=In Progress',
        '--prop', 'Priority=High',
      ]);

      // Schema-aware: Status should use 'status' type (not 'select')
      // Priority stays 'select' because that's its actual schema type
      expect(mockClient.post).toHaveBeenCalledWith('pages', {
        parent: { type: 'data_source_id', data_source_id: 'ds-456' },
        properties: {
          Name: {
            title: [{ text: { content: 'New Task' } }],
          },
          Status: {
            status: { name: 'In Progress' },
          },
          Priority: {
            select: { name: 'High' },
          },
        },
      });
    });

    it('should create page with initial content', async () => {
      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Page',
        '--content', 'This is the initial content',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('pages', {
        parent: { database_id: 'db-123' },
        properties: {
          Name: {
            title: [{ text: { content: 'New Page' } }],
          },
        },
        markdown: 'This is the initial content',
      });
    });

    it('should output JSON when --json flag is used', async () => {
      const createdPage = { ...mockPage, id: 'new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Page',
        '--json',
      ]);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "page"'));
    });

    it('should create page with emoji icon', async () => {
      const createdPage = { ...mockPage, id: 'new-page-123', url: 'https://notion.so/new-page-123' };
      mockClient.post.mockResolvedValue(createdPage);

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--title', 'New Page',
        '--icon', '📝',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('pages', expect.objectContaining({
        icon: { type: 'emoji', emoji: '📝' },
      }));
    });

    it('should create page with an uploaded cover and files property', async () => {
      mockFS.set('cover.jpg', 'binary');
      mockFS.set('spec.pdf', 'binary');
      setupDatabaseResolution(mockClient, dbWithFilesProperty);
      // Properties are resolved before the cover, so spec.pdf uploads first
      mockClient.post
        .mockResolvedValueOnce({ id: 'up-s' })   // create upload (spec)
        .mockResolvedValueOnce({ id: 'up-c' })   // create upload (cover)
        .mockResolvedValueOnce({ ...mockPage, id: 'new-page-123' });
      mockClient.postForm
        .mockResolvedValueOnce({ id: 'up-s', status: 'uploaded', filename: 'spec.pdf' })
        .mockResolvedValueOnce({ id: 'up-c', status: 'uploaded', filename: 'cover.jpg' });

      await program.parseAsync([
        'node', 'test', 'page', 'create',
        '--parent', 'db-123',
        '--attach', 'Attachments=spec.pdf',
        '--cover', 'cover.jpg',
      ]);

      expect(mockClient.post).toHaveBeenLastCalledWith('pages', {
        parent: { type: 'data_source_id', data_source_id: 'ds-456' },
        properties: {
          Attachments: {
            files: [{ type: 'file_upload', file_upload: { id: 'up-s' }, name: 'spec.pdf' }],
          },
        },
        cover: { type: 'file_upload', file_upload: { id: 'up-c' } },
      });
    });
  });

  describe('page update', () => {
    it('should update page properties', async () => {
      const updatedPage = { ...mockPage, id: 'page-123' };
      mockClient.patch.mockResolvedValue(updatedPage);

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--prop', 'Status=Done',
        '--prop', 'Priority=High',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          Status: {
            select: { name: 'Done' },
          },
          Priority: {
            select: { name: 'High' },
          },
        },
      });

      expect(console.log).toHaveBeenCalledWith('✅ Page updated');
      expect(console.log).toHaveBeenCalledWith('ID:', 'page-123');
    });

    it('should archive page with --archive flag', async () => {
      const updatedPage = { ...mockPage, id: 'page-123', archived: true };
      mockClient.patch.mockResolvedValue(updatedPage);

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--archive',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        in_trash: true,
      });
    });

    it('should unarchive page with --unarchive flag', async () => {
      const updatedPage = { ...mockPage, id: 'page-123', in_trash: false };
      mockClient.patch.mockResolvedValue(updatedPage);

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--unarchive',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        in_trash: false,
      });
    });

    it('should update properties and archive together', async () => {
      const updatedPage = { ...mockPage, id: 'page-123', in_trash: true };
      mockClient.patch.mockResolvedValue(updatedPage);

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--prop', 'Status=Done',
        '--archive',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          Status: {
            select: { name: 'Done' },
          },
        },
        in_trash: true,
      });
    });

    it('should output JSON when --json flag is used', async () => {
      const updatedPage = { ...mockPage, id: 'page-123' };
      mockClient.patch.mockResolvedValue(updatedPage);

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--prop', 'Status=Done',
        '--json',
      ]);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "page"'));
    });

    it('should update page icon', async () => {
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--icon', '🚀',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        icon: { type: 'emoji', emoji: '🚀' },
      });
    });

    it('should upload a local file as the page icon', async () => {
      mockFS.set('logo.png', 'binary');
      mockClient.post.mockResolvedValue({ id: 'up-1' });
      mockClient.postForm.mockResolvedValue({ id: 'up-1', status: 'uploaded', filename: 'logo.png' });
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--icon', 'logo.png',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        icon: { type: 'file_upload', file_upload: { id: 'up-1' } },
      });
    });

    it('should set a page cover from a public URL', async () => {
      mockClient.post.mockResolvedValue({ id: 'up-2', status: 'uploaded', filename: 'hero.jpg' });
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--cover', 'https://example.com/hero.jpg',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        cover: { type: 'file_upload', file_upload: { id: 'up-2' } },
      });
    });

    it('should attach files to a files property', async () => {
      mockFS.set('a.pdf', 'binary');
      mockFS.set('b.png', 'binary');
      mockClient.get.mockResolvedValueOnce(mockPage);
      mockClient.get.mockResolvedValueOnce({ ...mockDataSource, properties: dbWithFilesProperty.properties });
      mockClient.post.mockResolvedValue({ id: 'up-x' });
      mockClient.postForm
        .mockResolvedValueOnce({ id: 'up-a', status: 'uploaded', filename: 'a.pdf' })
        .mockResolvedValueOnce({ id: 'up-b', status: 'uploaded', filename: 'b.png' });
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--attach', 'attachments=a.pdf,b.png',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          Attachments: {
            files: [
              { type: 'file_upload', file_upload: { id: 'up-a' }, name: 'a.pdf' },
              { type: 'file_upload', file_upload: { id: 'up-b' }, name: 'b.png' },
            ],
          },
        },
      });
    });

    it('should reject --attach on a non-files property', async () => {
      mockFS.set('a.pdf', 'binary');
      mockClient.get.mockResolvedValueOnce(mockPage);
      mockClient.get.mockResolvedValueOnce({ ...mockDataSource, properties: dbWithFilesProperty.properties });

      await expect(program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--attach', 'Status=a.pdf',
      ])).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith(
        'Error:',
        'Property "Status" is a status property — --attach requires a files property',
      );
      expect(mockClient.patch).not.toHaveBeenCalled();
    });

    it('should reject a malformed --attach value', async () => {
      mockClient.get.mockResolvedValueOnce(mockPage);
      setupDatabaseResolution(mockClient, dbWithFilesProperty);

      await expect(program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--attach', 'Attachments',
      ])).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith(
        'Error:',
        'Invalid --attach value "Attachments". Expected "PropertyName=path[,path...]"',
      );
    });

    it('should update icon together with properties', async () => {
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--prop', 'Status=Done',
        '--icon', '✅',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: { Status: { select: { name: 'Done' } } },
        icon: { type: 'emoji', emoji: '✅' },
      });
    });

    it('should rename title by auto-detecting title property from parent database', async () => {
      // The page names its data source: no discovery through databases/{id},
      // which fails when the database has several sources.
      const titleProp = { id: 'title', type: 'title', title: {} };
      mockClient.get
        .mockResolvedValueOnce(mockPage)
        .mockResolvedValueOnce({ ...mockDataSource, properties: { Tarea: titleProp } });
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--title', 'Renamed Page',
      ]);

      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123');
      expect(mockClient.get).not.toHaveBeenCalledWith('databases/db-123');
      expect(mockClient.get).toHaveBeenCalledWith('data_sources/ds-456');
      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          Tarea: { title: [{ text: { content: 'Renamed Page' } }] },
        },
      });
    });

    it('should rename title using "title" property key when page has non-DB parent', async () => {
      // Page whose parent is another page, not a database
      const nonDbPage = { ...mockPage, parent: { type: 'page_id', page_id: 'parent-page-456' } };
      mockClient.get.mockResolvedValueOnce(nonDbPage);
      mockClient.patch.mockResolvedValue({ ...nonDbPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--title', 'Renamed Subpage',
      ]);

      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123');
      // Should NOT fetch DB schema (no database_id to resolve)
      expect(mockClient.get).toHaveBeenCalledTimes(1);
      // Non-DB pages use 'title' as property key, not 'Name'
      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          title: { title: [{ text: { content: 'Renamed Subpage' } }] },
        },
      });
    });

    it('should fall back to "title" prop key when page fetch fails', async () => {
      // If get pages/{id} throws (network error, bad ID), we cannot detect parent type.
      // 'title' is Notion's universal built-in key — safer fallback than 'Name'.
      mockClient.get.mockRejectedValueOnce(new Error('Network error'));
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--title', 'Renamed Page',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          title: { title: [{ text: { content: 'Renamed Page' } }] },
        },
      });
    });

    it('should rename title using explicit --title-prop without fetching schema', async () => {
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--title', 'Renamed Page',
        '--title-prop', 'Task Name',
      ]);

      // Should NOT fetch page or DB when --title-prop is provided
      expect(mockClient.get).not.toHaveBeenCalled();
      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          'Task Name': { title: [{ text: { content: 'Renamed Page' } }] },
        },
      });
    });

    it('should rename title together with other properties', async () => {
      mockClient.get.mockResolvedValueOnce(mockPage);
      setupDatabaseResolution(mockClient);
      mockClient.patch.mockResolvedValue({ ...mockPage, id: 'page-123' });

      await program.parseAsync([
        'node', 'test', 'page', 'update', 'page-123',
        '--title', 'Renamed Page',
        '--prop', 'Status=Done',
      ]);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        properties: {
          Name: { title: [{ text: { content: 'Renamed Page' } }] },
          Status: { select: { name: 'Done' } },
        },
      });
    });
  });

  describe('page archive', () => {
    it('should archive page', async () => {
      mockClient.patch.mockResolvedValue({ ...mockPage, in_trash: true });

      await program.parseAsync(['node', 'test', 'page', 'archive', 'page-123']);

      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123', {
        in_trash: true,
      });

      expect(console.log).toHaveBeenCalledWith('✅ Page archived');
    });
  });

  describe('page property', () => {
    it('should get specific page property', async () => {
      const property = {
        object: 'property_item',
        id: 'prop-123',
        type: 'rollup',
        rollup: { type: 'array', array: [{ type: 'number', number: 42 }] },
      };

      mockClient.get.mockResolvedValue(property);

      await program.parseAsync(['node', 'test', 'page', 'property', 'page-123', 'prop-123']);

      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123/properties/prop-123');
      expect(console.log).toHaveBeenCalled();
    });

    it('should output JSON when --json flag is used', async () => {
      const property = { object: 'property_item', id: 'prop-123', type: 'title' };

      mockClient.get.mockResolvedValue(property);

      await program.parseAsync(['node', 'test', 'page', 'property', 'page-123', 'prop-123', '--json']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "property_item"'));
    });
  });

  describe('Error handling', () => {
    it('should handle get errors', async () => {
      mockClient.get.mockRejectedValue(new Error('Page not found'));

      await expect(
        program.parseAsync(['node', 'test', 'page', 'get', 'bad-db-000'])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Page not found');
    });

    it('should handle create errors', async () => {
      mockClient.post.mockRejectedValue(new Error('Invalid parent'));

      await expect(
        program.parseAsync([
          'node', 'test', 'page', 'create',
          '--parent', 'bad-db-000',
          '--title', 'New Page',
        ])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Invalid parent');
    });

    it('should handle update errors', async () => {
      mockClient.patch.mockRejectedValue(new Error('Permission denied'));

      await expect(
        program.parseAsync([
          'node', 'test', 'page', 'update', 'page-123',
          '--prop', 'Status=Done',
        ])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Permission denied');
    });

    it('should handle archive errors', async () => {
      mockClient.patch.mockRejectedValue(new Error('Already archived'));

      await expect(
        program.parseAsync(['node', 'test', 'page', 'archive', 'page-123'])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Already archived');
    });

    it('should handle property errors', async () => {
      mockClient.get.mockRejectedValue(new Error('Property not found'));

      await expect(
        program.parseAsync(['node', 'test', 'page', 'property', 'page-123', 'invalid-prop'])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Property not found');
    });
  });

  describe('page read', () => {
    it('keeps a list item whole when a mentioned page title contains a newline', async () => {
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      mockClient.get.mockResolvedValueOnce({
        object: 'page_markdown',
        markdown: '1. Uno\n2. Ver <mention-page url="https://app.notion.com/p/abc">Guía\n</mention-page> hoy\n3. Tres\n',
        truncated: false,
      });

      await program.parseAsync(['node', 'test', 'page', 'read', 'page-123', '--no-title']);

      const output = stdoutSpy.mock.calls.map(c => c[0]).join('');
      expect(output).toBe('1. Uno\n2. Ver <mention-page url="https://app.notion.com/p/abc">Guía</mention-page> hoy\n3. Tres\n');
      stdoutSpy.mockRestore();
    });

    it('puts a page title with newlines on a single heading line', async () => {
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      mockClient.get
        .mockResolvedValueOnce({ object: 'page_markdown', markdown: 'Cuerpo\n', truncated: false })
        .mockResolvedValueOnce({
          ...mockPage,
          properties: { Name: { id: 'title', type: 'title', title: [{ plain_text: '\nRetirar el guante\n' }] } },
        });

      await program.parseAsync(['node', 'test', 'page', 'read', 'page-123']);

      const output = stdoutSpy.mock.calls.map(c => c[0]).join('');
      expect(output).toBe('# Retirar el guante\n\nCuerpo\n');
      stdoutSpy.mockRestore();
    });

    it('should read page content as markdown to stdout', async () => {
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      // Call order: getPageMarkdown first, then page fetch for title
      mockClient.get
        .mockResolvedValueOnce({
          object: 'page_markdown',
          markdown: 'This is a test paragraph.\n\n# Test Heading\n',
          truncated: false,
        })
        .mockResolvedValueOnce(mockPage); // pages/{id} for title

      await program.parseAsync(['node', 'test', 'page', 'read', 'page-123']);

      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123/markdown');
      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123');

      const output = stdoutSpy.mock.calls.map(c => c[0]).join('');
      expect(output).toContain('# Test Page');
      expect(output).toContain('This is a test paragraph.');
      expect(output).toContain('# Test Heading');

      stdoutSpy.mockRestore();
    });

    it('should omit title with --no-title', async () => {
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      // With --no-title, only the markdown endpoint is called (no page fetch)
      mockClient.get.mockResolvedValueOnce({
        object: 'page_markdown',
        markdown: 'This is a test paragraph.\n',
        truncated: false,
      });

      await program.parseAsync(['node', 'test', 'page', 'read', 'page-123', '--no-title']);

      expect(mockClient.get).not.toHaveBeenCalledWith('pages/page-123');

      const output = stdoutSpy.mock.calls.map(c => c[0]).join('');
      expect(output).not.toContain('# Test Page');
      expect(output).toContain('This is a test paragraph.');

      stdoutSpy.mockRestore();
    });

    it('should use legacy block fetching with --blocks', async () => {
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      mockClient.get
        .mockResolvedValueOnce(mockPage) // pages/{id} for title
        .mockResolvedValueOnce(mockBlockChildren); // blocks/{id}/children

      await program.parseAsync(['node', 'test', 'page', 'read', 'page-123', '--blocks']);

      expect(mockClient.get).toHaveBeenCalledWith('pages/page-123');

      const output = stdoutSpy.mock.calls.map(c => c[0]).join('');
      expect(output).toContain('# Test Page');
      expect(output).toContain('This is a test paragraph.');

      stdoutSpy.mockRestore();
    });

    it('should output raw JSON with --json', async () => {
      mockClient.get.mockResolvedValueOnce(mockBlockChildren); // blocks/{id}/children

      await program.parseAsync(['node', 'test', 'page', 'read', 'page-123', '--json']);

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining('"id": "block-123"')
      );
    });

    it('should handle read errors', async () => {
      mockClient.get.mockRejectedValue(new Error('Page not found'));

      await expect(
        program.parseAsync(['node', 'test', 'page', 'read', 'page-123'])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Page not found');
    });
  });

  describe('page write', () => {
    it('should write markdown from file', async () => {
      mockFS.set('test.md', '# Hello\n\nWorld');

      mockClient.patch.mockResolvedValue({ results: [] });

      await program.parseAsync([
        'node', 'test', 'page', 'write', 'page-123',
        '--file', 'test.md',
      ]);

      // Should have appended blocks
      expect(mockClient.patch).toHaveBeenCalledWith('blocks/page-123/children', {
        children: expect.arrayContaining([
          expect.objectContaining({ type: 'heading_1' }),
          expect.objectContaining({ type: 'paragraph' }),
        ]),
      });
    });

    it('should replace content with --replace', async () => {
      mockFS.set('test.md', 'New content');

      mockClient.patch.mockResolvedValue({});

      await program.parseAsync([
        'node', 'test', 'page', 'write', 'page-123',
        '--file', 'test.md',
        '--replace',
      ]);

      // Should use native markdown API to replace content
      expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123/markdown', {
        type: 'replace_content',
        replace_content: { new_str: 'New content' },
      });

      // Should NOT delete individual blocks
      expect(mockClient.delete).not.toHaveBeenCalled();
    });

    it('should show dry run without making changes', async () => {
      mockFS.set('test.md', '# Title\n\nParagraph');

      await program.parseAsync([
        'node', 'test', 'page', 'write', 'page-123',
        '--file', 'test.md',
        '--dry-run',
      ]);

      // Should NOT have made any API calls
      expect(mockClient.patch).not.toHaveBeenCalled();
      expect(mockClient.delete).not.toHaveBeenCalled();

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Parsed'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Dry run'));
    });

    it('should error when file not found', async () => {
      // mockFS does not have 'missing.md'

      await expect(
        program.parseAsync([
          'node', 'test', 'page', 'write', 'page-123',
          '--file', 'missing.md',
        ])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error: File not found: missing.md');
    });

    it('should error when no content from stdin (TTY)', async () => {
      // Simulate a TTY (no piped input)
      const originalIsTTY = process.stdin.isTTY;
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });

      await expect(
        program.parseAsync(['node', 'test', 'page', 'write', 'page-123'])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error: No content provided. Use --file or pipe content via stdin.');

      Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true });
    });
  });

  describe('page edit', () => {
    const existingBlocks = {
      results: [
        { id: 'block-aaa', type: 'heading_1', has_children: false, heading_1: { rich_text: [{ plain_text: 'Title' }] } },
        { id: 'block-bbb', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: 'Para 1' }] } },
        { id: 'block-ccc', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: 'Para 2' }] } },
        { id: 'block-ddd', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: 'Para 3' }] } },
      ],
      has_more: false,
    };

    describe('search-and-replace mode (--find)', () => {
      it('should call updatePageMarkdown with find and replace text', async () => {
        mockClient.patch.mockResolvedValue({});

        await program.parseAsync([
          'node', 'test', 'page', 'edit', 'page-123',
          '--find', 'DRAFT',
          '--replace-text', 'FINAL',
        ]);

        expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123/markdown', {
          type: 'update_content',
          update_content: {
            content_updates: [{ old_str: 'DRAFT', new_str: 'FINAL' }],
          },
        });
        expect(mockClient.get).not.toHaveBeenCalled();
      });

      it('should pass replace_all_matches when --replace-all is set', async () => {
        mockClient.patch.mockResolvedValue({});

        await program.parseAsync([
          'node', 'test', 'page', 'edit', 'page-123',
          '--find', 'foo',
          '--replace-text', 'bar',
          '--replace-all',
        ]);

        expect(mockClient.patch).toHaveBeenCalledWith('pages/page-123/markdown', {
          type: 'update_content',
          update_content: {
            content_updates: [{ old_str: 'foo', new_str: 'bar', replace_all_matches: true }],
          },
        });
      });

      it('should show dry run without making API call', async () => {
        await program.parseAsync([
          'node', 'test', 'page', 'edit', 'page-123',
          '--find', 'DRAFT',
          '--replace-text', 'FINAL',
          '--dry-run',
        ]);

        expect(mockClient.patch).not.toHaveBeenCalled();
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Would replace'));
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Dry run'));
      });

      it('explains a miss caused by a comment anchor inside the searched text', async () => {
        mockClient.patch.mockRejectedValue(new Error(
          'Notion API Error (400): No matches found for a Mantenimiento ya.\n\nFetch the page again and base old_str on the current page text.',
        ));
        mockClient.get.mockResolvedValue({
          markdown: 'Avisar a <span discussion-urls="discussion://p/b/d">Mantenimiento</span> ya.',
          truncated: false,
        });

        await expect(program.parseAsync([
          'node', 'test', 'page', 'edit', 'page-123',
          '--find', 'a Mantenimiento ya', '--replace-text', 'x',
        ])).rejects.toThrow('process.exit(1)');

        expect(mockClient.get).toHaveBeenCalledWith('pages/page-123/markdown');
        const message = (console.error as any).mock.calls.at(-1)[1] as string;
        expect(message).toContain('No matches found');
        expect(message).toContain('comment anchor');
        expect(message).toContain('a <span discussion-urls="discussion://p/b/d">Mantenimiento</span> ya');
      });

      it('keeps Notion\'s error when the text is not on the page at all', async () => {
        const notFound = 'Notion API Error (400): No matches found for nada.\n\nFetch the page again and base old_str on the current page text.';
        mockClient.patch.mockRejectedValue(new Error(notFound));
        mockClient.get.mockResolvedValue({ markdown: 'Otro texto', truncated: false });

        await expect(program.parseAsync([
          'node', 'test', 'page', 'edit', 'page-123', '--find', 'nada', '--replace-text', 'x',
        ])).rejects.toThrow('process.exit(1)');

        expect(console.error).toHaveBeenCalledWith('Error:', notFound);
      });

      it('should error when --find is used without --replace-text', async () => {
        await expect(
          program.parseAsync([
            'node', 'test', 'page', 'edit', 'page-123',
            '--find', 'DRAFT',
          ])
        ).rejects.toThrow('process.exit(1)');

        expect(console.error).toHaveBeenCalledWith(expect.stringContaining('--replace-text is required'));
        expect(mockClient.patch).not.toHaveBeenCalled();
      });
    });

    it('should delete blocks after a given block', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);
      mockClient.delete.mockResolvedValue({});

      await program.parseAsync([
        'node', 'test', 'page', 'edit', 'page-123',
        '--after', 'block-bbb',
        '--delete', '2',
      ]);

      // Should delete block-ccc and block-ddd (2 blocks after block-bbb)
      expect(mockClient.delete).toHaveBeenCalledWith('blocks/block-ccc');
      expect(mockClient.delete).toHaveBeenCalledWith('blocks/block-ddd');
      expect(mockClient.delete).toHaveBeenCalledTimes(2);
    });

    it('should insert blocks at a position', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);
      mockClient.patch.mockResolvedValue({
        results: [{ id: 'new-block-1' }],
      });

      await program.parseAsync([
        'node', 'test', 'page', 'edit', 'page-123',
        '--after', 'block-aaa',
        '--markdown', 'Inserted paragraph',
      ]);

      // Should insert after block-aaa
      expect(mockClient.patch).toHaveBeenCalledWith('blocks/page-123/children', {
        children: expect.arrayContaining([
          expect.objectContaining({ type: 'paragraph' }),
        ]),
        position: { after_block: 'block-aaa' },
      });
    });

    it('should delete and insert (replace) blocks', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);
      mockClient.delete.mockResolvedValue({});
      mockClient.patch.mockResolvedValue({
        results: [{ id: 'new-block-1' }],
      });

      mockFS.set('replace.md', 'Replacement text');

      await program.parseAsync([
        'node', 'test', 'page', 'edit', 'page-123',
        '--after', 'block-bbb',
        '--delete', '1',
        '--file', 'replace.md',
      ]);

      // Should delete block-ccc (1 block after block-bbb)
      expect(mockClient.delete).toHaveBeenCalledWith('blocks/block-ccc');
      expect(mockClient.delete).toHaveBeenCalledTimes(1);

      // Should insert replacement after block-bbb
      expect(mockClient.patch).toHaveBeenCalledWith('blocks/page-123/children', {
        children: expect.arrayContaining([
          expect.objectContaining({ type: 'paragraph' }),
        ]),
        position: { after_block: 'block-bbb' },
      });
    });

    it('should use --at index for positioning', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);
      mockClient.delete.mockResolvedValue({});

      await program.parseAsync([
        'node', 'test', 'page', 'edit', 'page-123',
        '--at', '1',
        '--delete', '1',
      ]);

      // At index 1 = block-bbb, should delete it
      expect(mockClient.delete).toHaveBeenCalledWith('blocks/block-bbb');
      expect(mockClient.delete).toHaveBeenCalledTimes(1);
    });

    it('should show dry run for edit', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);

      await program.parseAsync([
        'node', 'test', 'page', 'edit', 'page-123',
        '--after', 'block-bbb',
        '--delete', '1',
        '--markdown', 'New content',
        '--dry-run',
      ]);

      // Should NOT have deleted or inserted anything
      expect(mockClient.delete).not.toHaveBeenCalled();
      expect(mockClient.patch).not.toHaveBeenCalled();

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Edit plan'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Dry run'));
    });

    it('should error when block not found for --after', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);

      await expect(
        program.parseAsync([
          'node', 'test', 'page', 'edit', 'page-123',
          '--after', 'nonexistent-block',
          '--delete', '1',
        ])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error: Block not found: nonexistent-block');
    });

    it('should error when no position specified', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);

      await expect(
        program.parseAsync([
          'node', 'test', 'page', 'edit', 'page-123',
          '--delete', '1',
        ])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith(
        'Error: Specify a position with --after <block_id> or --at <index>'
      );
    });

    it('should output JSON with --json', async () => {
      mockClient.get.mockResolvedValueOnce(existingBlocks);
      mockClient.delete.mockResolvedValue({});

      await program.parseAsync([
        'node', 'test', 'page', 'edit', 'page-123',
        '--after', 'block-aaa',
        '--delete', '1',
        '--json',
      ]);

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining('"deleted": 1')
      );
    });
  });
});
