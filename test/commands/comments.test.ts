import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Command } from 'commander';
import { mockComment, mockCommentList, createPaginatedResult } from '../fixtures/notion-data';

describe('Comments Command', () => {
  let program: Command;
  let mockClient: any;
  let mockFS: Map<string, Buffer>;
  let setDiscussionResolved: ReturnType<typeof vi.fn>;
  let setDiscussionResolvedViaWeb: ReturnType<typeof vi.fn>;
  let webSession: unknown;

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

    // Mock fs module (needed for --attach)
    vi.doMock('fs', () => ({
      existsSync: vi.fn((path: string) => mockFS.has(path)),
      promises: {
        stat: vi.fn(async (path: string) => {
          if (!mockFS.has(path)) throw new Error('ENOENT');
          return { size: mockFS.get(path)!.length };
        }),
        readFile: vi.fn(async (path: string) => mockFS.get(path)!),
        open: vi.fn(),
      },
    }));

    setDiscussionResolved = vi.fn();
    vi.doMock('../../src/utils/notion-mcp', () => ({ setDiscussionResolved }));
    webSession = null;
    setDiscussionResolvedViaWeb = vi.fn();
    vi.doMock('../../src/utils/notion-web', () => ({ readWebStore: () => webSession, setDiscussionResolvedViaWeb }));

    // Import command and register it
    const { registerCommentsCommand } = await import('../../src/commands/comments');
    program = new Command();
    registerCommentsCommand(program);
  });

  describe('comment list', () => {
    it('should list comments on a page', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123']);

      expect(mockClient.get).toHaveBeenCalledWith('comments', {
        block_id: 'page-123',
        page_size: 100,
      });
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('💬'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('This is a test comment.'));
    });

    it('should display empty message when no comments', async () => {
      const emptyResult = createPaginatedResult([]);

      mockClient.get.mockResolvedValue(emptyResult);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123']);

      expect(console.log).toHaveBeenCalledWith('No comments found.');
    });

    it('should limit results', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123', '--limit', '50']);

      expect(mockClient.get).toHaveBeenCalledWith('comments', {
        block_id: 'page-123',
        page_size: 50,
      });
    });

    it('should use cursor for pagination', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123', '--cursor', 'cursor-123']);

      expect(mockClient.get).toHaveBeenCalledWith('comments', {
        block_id: 'page-123',
        page_size: 100,
        start_cursor: 'cursor-123',
      });
    });

    it('should show pagination hint when has_more is true', async () => {
      const result = createPaginatedResult([mockComment], 'next-cursor-123', true);

      mockClient.get.mockResolvedValue(result);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123']);

      expect(console.log).toHaveBeenCalledWith(
        'More results available. Use --cursor next-cursor-123'
      );
    });

    it('should display comment ID and date', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('ID: comment-123'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Date:'));
    });

    it('should output JSON when --json flag is used', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123', '--json']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "list"'));
    });
    it('accepts the id as --page, like comment create', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', '--page', 'page-123']);

      expect(mockClient.get).toHaveBeenCalledWith('comments', { block_id: 'page-123', page_size: 100 });
    });

    it('accepts the id as --block', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', '--block', 'block-9']);

      expect(mockClient.get).toHaveBeenCalledWith('comments', { block_id: 'block-9', page_size: 100 });
    });

    it('shows the discussion id of each comment so it can be replied to', async () => {
      mockClient.get.mockResolvedValue(mockCommentList);

      await program.parseAsync(['node', 'test', 'comment', 'list', 'page-123']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Discussion: disc-123'));
    });

    it('errors when no id is given', async () => {
      await expect(program.parseAsync(['node', 'test', 'comment', 'list'])).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Provide a block or page id: comment list <id>, --page <id> or --block <id>');
      expect(mockClient.get).not.toHaveBeenCalled();
    });

    it('errors when two different ids are given', async () => {
      await expect(
        program.parseAsync(['node', 'test', 'comment', 'list', 'page-1', '--page', 'page-2']),
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Give the id once: comment list <id>, --page <id> or --block <id>');
    });
  });

  describe('comment get', () => {
    it('should get specific comment', async () => {
      mockClient.get.mockResolvedValue(mockComment);

      await program.parseAsync(['node', 'test', 'comment', 'get', 'comment-123']);

      expect(mockClient.get).toHaveBeenCalledWith('comments/comment-123');
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('💬'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('This is a test comment.'));
    });

    it('should display comment details', async () => {
      mockClient.get.mockResolvedValue(mockComment);

      await program.parseAsync(['node', 'test', 'comment', 'get', 'comment-123']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('ID: comment-123'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Discussion: disc-123'));
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Date:'));
    });

    it('should output JSON when --json flag is used', async () => {
      mockClient.get.mockResolvedValue(mockComment);

      await program.parseAsync(['node', 'test', 'comment', 'get', 'comment-123', '--json']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "comment"'));
    });
  });

  describe('comment create', () => {
    it('should create comment on page', async () => {
      const createdComment = {
        ...mockComment,
        id: 'new-comment-123',
      };

      mockClient.post.mockResolvedValue(createdComment);

      await program.parseAsync([
        'node', 'test', 'comment', 'create',
        '--page', 'page-123',
        '--text', 'My comment',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('comments', {
        parent: { page_id: 'page-123' },
        rich_text: [{ type: 'text', text: { content: 'My comment' } }],
      });

      expect(console.log).toHaveBeenCalledWith('✅ Comment created');
      expect(console.log).toHaveBeenCalledWith('ID:', 'new-comment-123');
      expect(console.log).toHaveBeenCalledWith('Discussion:', 'disc-123');
    });

    it('should upload and attach files to a comment', async () => {
      mockFS.set('shot.png', Buffer.alloc(8));
      mockClient.post
        .mockResolvedValueOnce({ id: 'up-1' })
        .mockResolvedValueOnce(mockComment);
      mockClient.postForm.mockResolvedValue({ id: 'up-1', status: 'uploaded', filename: 'shot.png' });

      await program.parseAsync([
        'node', 'test', 'comment', 'create',
        '--page', 'page-123', '--text', 'See this', '--attach', 'shot.png',
      ]);

      expect(mockClient.post).toHaveBeenLastCalledWith('comments', {
        attachments: [{ type: 'file_upload', file_upload_id: 'up-1' }],
        parent: { page_id: 'page-123' },
        rich_text: [{ type: 'text', text: { content: 'See this' } }],
      });
    });

    it('should reject more than 3 attachments', async () => {
      await expect(program.parseAsync([
        'node', 'test', 'comment', 'create',
        '--page', 'page-123', '--text', 'Too many',
        '--attach', 'a.png', 'b.png', 'c.png', 'd.png',
      ])).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith(
        'Error:',
        'Notion allows at most 3 attachments per comment (got 4)',
      );
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    it('should create comment in discussion', async () => {
      const createdComment = {
        ...mockComment,
        id: 'reply-comment-123',
      };

      mockClient.post.mockResolvedValue(createdComment);

      await program.parseAsync([
        'node', 'test', 'comment', 'create',
        '--discussion', 'disc-123',
        '--text', 'Reply comment',
      ]);

      expect(mockClient.post).toHaveBeenCalledWith('comments', {
        discussion_id: 'disc-123',
        rich_text: [{ type: 'text', text: { content: 'Reply comment' } }],
      });
    });

    it('should error when neither --page nor --discussion is provided', async () => {
      await expect(
        program.parseAsync([
          'node', 'test', 'comment', 'create',
          '--text', 'My comment',
        ])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith(
        'Error: Either --page or --discussion is required'
      );
    });

    it('should output JSON when --json flag is used', async () => {
      const createdComment = {
        ...mockComment,
        id: 'new-comment-123',
      };

      mockClient.post.mockResolvedValue(createdComment);

      await program.parseAsync([
        'node', 'test', 'comment', 'create',
        '--page', 'page-123',
        '--text', 'My comment',
        '--json',
      ]);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "comment"'));
    });
  });

  describe('comment reply', () => {
    it('posts a reply to the discussion', async () => {
      mockClient.post.mockResolvedValue({ ...mockComment, id: 'reply-1' });

      await program.parseAsync(['node', 'test', 'comment', 'reply', 'disc-123', '-t', 'Hecho']);

      expect(mockClient.post).toHaveBeenCalledWith('comments', {
        discussion_id: 'disc-123',
        rich_text: [{ type: 'text', text: { content: 'Hecho' } }],
      });
      expect(console.log).toHaveBeenCalledWith('✅ Reply posted');
      expect(console.log).toHaveBeenCalledWith('ID:', 'reply-1');
    });

    it('sends markdown with -m', async () => {
      mockClient.post.mockResolvedValue(mockComment);

      await program.parseAsync(['node', 'test', 'comment', 'reply', 'disc-123', '-t', '**Hecho**', '-m']);

      expect(mockClient.post).toHaveBeenCalledWith('comments', { discussion_id: 'disc-123', markdown: '**Hecho**' });
    });

    it('does not post with --dry-run', async () => {
      await program.parseAsync(['node', 'test', 'comment', 'reply', 'disc-123', '-t', 'Hecho', '--dry-run']);

      expect(mockClient.post).not.toHaveBeenCalled();
      expect(console.log).toHaveBeenCalledWith('Would reply to discussion disc-123: Hecho');
    });

    it('prints the created comment as JSON with --json', async () => {
      mockClient.post.mockResolvedValue(mockComment);

      await program.parseAsync(['node', 'test', 'comment', 'reply', 'disc-123', '-t', 'Hecho', '--json']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"object": "comment"'));
    });
  });

  describe('comment update', () => {
    it('patches the comment text', async () => {
      mockClient.patch.mockResolvedValue({ ...mockComment, id: 'comment-123' });

      await program.parseAsync(['node', 'test', 'comment', 'update', 'comment-123', '-t', 'Corregido']);

      expect(mockClient.patch).toHaveBeenCalledWith('comments/comment-123', {
        rich_text: [{ type: 'text', text: { content: 'Corregido' } }],
      });
      expect(console.log).toHaveBeenCalledWith('✅ Comment updated');
    });

    it('sends markdown with -m', async () => {
      mockClient.patch.mockResolvedValue(mockComment);

      await program.parseAsync(['node', 'test', 'comment', 'update', 'comment-123', '-t', '_ok_', '-m']);

      expect(mockClient.patch).toHaveBeenCalledWith('comments/comment-123', { markdown: '_ok_' });
    });

    it('does not patch with --dry-run', async () => {
      await program.parseAsync(['node', 'test', 'comment', 'update', 'comment-123', '-t', 'Corregido', '--dry-run']);

      expect(mockClient.patch).not.toHaveBeenCalled();
      expect(console.log).toHaveBeenCalledWith('Would update comment comment-123: Corregido');
    });

    it('explains that only the integration\'s own comments can be edited', async () => {
      mockClient.patch.mockRejectedValue(new Error('Notion API Error (403): Insufficient permissions for this endpoint.'));

      await expect(
        program.parseAsync(['node', 'test', 'comment', 'update', 'comment-123', '-t', 'x']),
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith(
        'Error:',
        expect.stringContaining('Notion only lets an integration edit comments it created'),
      );
    });
  });

  describe('comment threads', () => {
    function routeThreadsPage() {
      mockClient.get.mockImplementation(async (path: string, query?: Record<string, unknown>) => {
        if (path === 'pages/page-1/markdown') return { markdown: 'Hola', truncated: false };
        if (path.startsWith('blocks/page-1/children')) {
          return createPaginatedResult([
            { id: 'b1', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: 'Texto del bloque' }] } },
          ]);
        }
        if (path === 'comments' && query?.block_id === 'b1') {
          return createPaginatedResult([{ ...mockComment, id: 'c1', discussion_id: 'd1', parent: { type: 'block_id', block_id: 'b1' } }]);
        }
        if (path === 'comments') return createPaginatedResult([]);
        throw new Error(`Unexpected GET ${path}`);
      });
    }

    it('prints the threads as JSON with --json', async () => {
      routeThreadsPage();

      await program.parseAsync(['node', 'test', 'comment', 'threads', 'page-1', '--json']);

      const output = JSON.parse((console.log as any).mock.calls[0][0]);
      expect(output.threads).toEqual([expect.objectContaining({
        discussion_id: 'd1',
        block_id: 'b1',
        anchor: 'Texto del bloque',
        comments: [expect.objectContaining({ id: 'c1', text: 'This is a test comment.' })],
      })]);
    });

    it('prints compact records with --llm', async () => {
      routeThreadsPage();

      await program.parseAsync(['node', 'test', 'comment', 'threads', 'page-1', '--llm']);

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('thread discussion=d1 block=b1 type=paragraph'));
    });

    it('rejects an invalid --concurrency', async () => {
      await expect(
        program.parseAsync(['node', 'test', 'comment', 'threads', 'page-1', '--concurrency', '0']),
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', '--concurrency must be a positive integer');
    });
  });

  describe('comment resolve / reopen', () => {
    it('resolves each discussion through Notion MCP', async () => {
      setDiscussionResolved.mockResolvedValue('Discussion resolved');

      await program.parseAsync(['node', 'test', 'comment', 'resolve', 'd1', 'd2']);

      expect(setDiscussionResolved.mock.calls).toEqual([['d1', true], ['d2', true]]);
      expect(console.log).toHaveBeenCalledWith('✅ Resolved d1');
      expect(console.log).toHaveBeenCalledWith('✅ Resolved d2');
    });

    it('reopens with resolved=false', async () => {
      setDiscussionResolved.mockResolvedValue('ok');

      await program.parseAsync(['node', 'test', 'comment', 'reopen', 'd1']);

      expect(setDiscussionResolved).toHaveBeenCalledWith('d1', false);
      expect(console.log).toHaveBeenCalledWith('✅ Reopened d1');
    });

    it('changes nothing with --dry-run', async () => {
      await program.parseAsync(['node', 'test', 'comment', 'resolve', 'd1', 'd2', '--dry-run']);

      expect(setDiscussionResolved).not.toHaveBeenCalled();
      expect(console.log).toHaveBeenCalledWith('Would resolve discussion d1');
      expect(console.log).toHaveBeenCalledWith('Would resolve discussion d2');
    });

    it('keeps going after a failed thread and exits 1 with a count', async () => {
      setDiscussionResolved.mockRejectedValueOnce(new Error('Notion MCP notion-set-discussion-resolved failed: not found')).mockResolvedValueOnce('ok');

      await expect(program.parseAsync(['node', 'test', 'comment', 'resolve', 'd1', 'd2', '--json'])).rejects.toThrow('process.exit(1)');

      expect(JSON.parse((console.log as any).mock.calls[0][0])).toEqual([
        { discussion_id: 'd1', ok: false, message: 'Notion MCP notion-set-discussion-resolved failed: not found' },
        { discussion_id: 'd2', ok: true, message: 'ok' },
      ]);
      expect(console.error).toHaveBeenCalledWith('Error:', '1 of 2 discussion(s) not resolved');
    });

    it('uses the web session when one is stored', async () => {
      webSession = { token_v2: 'x', user_id: 'u', origin: 'o' };
      setDiscussionResolvedViaWeb.mockResolvedValue({ resolved: true });

      await program.parseAsync(['node', 'test', 'comment', 'resolve', 'd1']);

      expect(setDiscussionResolvedViaWeb).toHaveBeenCalledWith('d1', true);
      expect(setDiscussionResolved).not.toHaveBeenCalled();
    });

    it('--via mcp overrides a stored web session', async () => {
      webSession = { token_v2: 'x', user_id: 'u', origin: 'o' };
      setDiscussionResolved.mockResolvedValue('ok');

      await program.parseAsync(['node', 'test', 'comment', 'resolve', 'd1', '--via', 'mcp']);

      expect(setDiscussionResolved).toHaveBeenCalledWith('d1', true);
      expect(setDiscussionResolvedViaWeb).not.toHaveBeenCalled();
    });

    it('rejects an unknown --via', async () => {
      await expect(program.parseAsync(['node', 'test', 'comment', 'resolve', 'd1', '--via', 'v3'])).rejects.toThrow('process.exit(1)');
      expect(console.error).toHaveBeenCalledWith('Error:', '--via must be mcp or web');
    });

    it('stops at the first auth failure instead of repeating it for every thread', async () => {
      setDiscussionResolved.mockRejectedValue(new Error('Not signed in to Notion MCP. Run "notion mcp login"'));

      await expect(program.parseAsync(['node', 'test', 'comment', 'resolve', 'd1', 'd2', 'd3'])).rejects.toThrow('process.exit(1)');

      expect(setDiscussionResolved).toHaveBeenCalledTimes(1);
      expect(console.error).toHaveBeenCalledWith('Error:', '3 of 3 discussion(s) not resolved');
    });
  });

  describe('Error handling', () => {
    it('should handle API errors on list command', async () => {
      mockClient.get.mockRejectedValue(new Error('Page not found'));

      await expect(
        program.parseAsync(['node', 'test', 'comment', 'list', 'invalid-page'])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Page not found');
    });

    it('should handle API errors on get command', async () => {
      mockClient.get.mockRejectedValue(new Error('Comment not found'));

      await expect(
        program.parseAsync(['node', 'test', 'comment', 'get', 'bad-db-000'])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Comment not found');
    });

    it('should handle API errors on create command', async () => {
      mockClient.post.mockRejectedValue(new Error('Permission denied'));

      await expect(
        program.parseAsync([
          'node', 'test', 'comment', 'create',
          '--page', 'page-123',
          '--text', 'My comment',
        ])
      ).rejects.toThrow('process.exit(1)');

      expect(console.error).toHaveBeenCalledWith('Error:', 'Permission denied');
    });
  });
});
