import { describe, it, expect, vi } from 'vitest';
import {
  collectPageThreads,
  formatThreadsText,
  formatThreadsLlm,
  type PageThreads,
} from '../../src/utils/comment-threads';

function comment(id: string, discussion: string, blockId: string, text: string, time: string, name = 'Ana') {
  return {
    object: 'comment',
    id,
    discussion_id: discussion,
    parent: { type: 'block_id', block_id: blockId },
    created_time: time,
    created_by: { object: 'user', id: `user-${name}` },
    display_name: { type: 'user', resolved_name: name },
    rich_text: [{ plain_text: text }],
  };
}

const list = (results: unknown[], next?: string) => ({
  object: 'list', results, has_more: !!next, next_cursor: next ?? null,
});

/**
 * A page with:
 *   p1 paragraph (two threads, comments paginated)
 *   t1 table → r1, r2 table rows (thread on r2)
 *   cp child_page (must be neither scanned for comments nor descended into)
 *   tg toggle → n1 → n2 (three levels deep, thread on n2)
 * plus one page-level comment.
 */
function createClient(overrides: Record<string, () => Promise<unknown>> = {}) {
  const children: Record<string, unknown[]> = {
    'page-1': [
      { id: 'p1', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: 'Avisar a Mantenimiento según el plan' }] } },
      { id: 't1', type: 'table', has_children: true, table: {} },
      { id: 'cp', type: 'child_page', has_children: true, child_page: { title: 'Sub' } },
      { id: 'tg', type: 'toggle', has_children: true, toggle: { rich_text: [{ plain_text: 'Más' }] } },
    ],
    t1: [
      { id: 'r1', type: 'table_row', has_children: false, table_row: { cells: [[{ plain_text: 'Categoría' }], [{ plain_text: 'Actuación' }]] } },
      { id: 'r2', type: 'table_row', has_children: false, table_row: { cells: [[{ plain_text: 'Leve' }], [{ plain_text: 'Resolver' }]] } },
    ],
    tg: [{ id: 'n1', type: 'bulleted_list_item', has_children: true, bulleted_list_item: { rich_text: [{ plain_text: 'Nivel 1' }] } }],
    n1: [{ id: 'n2', type: 'numbered_list_item', has_children: false, numbered_list_item: { rich_text: [{ plain_text: 'Nivel 2' }] } }],
  };
  const comments: Record<string, unknown[][]> = {
    'page-1': [[{ ...comment('c0', 'd0', 'page-1', 'Comentario de página', '2026-10-01T09:00:00.000Z'), parent: { type: 'page_id', page_id: 'page-1' } }]],
    p1: [
      [comment('c1', 'd1', 'p1', 'Primero', '2026-10-15T06:38:00.000Z', 'Clara')],
      [comment('c2', 'd1', 'p1', 'Respuesta', '2026-10-16T08:00:00.000Z', 'Bot'), comment('c3', 'd2', 'p1', 'Otro hilo', '2026-10-17T08:00:00.000Z')],
    ],
    r2: [[comment('c4', 'd4', 'r2', 'En tabla', '2026-10-18T08:00:00.000Z')]],
    n2: [[comment('c5', 'd5', 'n2', 'Profundo', '2026-10-19T08:00:00.000Z')]],
  };

  return {
    get: vi.fn(async (path: string, query?: Record<string, string | number>) => {
      if (overrides[path]) return overrides[path]();
      if (path === 'pages/page-1/markdown') {
        return {
          markdown: 'Avisar a <span discussion-urls="discussion://page-1/p1/d1">Mantenimiento</span> según el plan',
          truncated: false,
        };
      }
      const childMatch = path.match(/^blocks\/([^/]+)\/children/);
      if (childMatch) return list(children[childMatch[1]] ?? []);
      if (path === 'comments') {
        const blockId = String(query!.block_id);
        if (overrides[`comments:${blockId}`]) return overrides[`comments:${blockId}`]();
        const pages = comments[blockId] ?? [[]];
        const index = query!.start_cursor ? Number(query!.start_cursor) : 0;
        return list(pages[index], index + 1 < pages.length ? String(index + 1) : undefined);
      }
      throw new Error(`Unexpected GET ${path}`);
    }),
  };
}

describe('collectPageThreads()', () => {
  it('groups every open comment by discussion, in document order, across nested blocks and tables', async () => {
    const client = createClient();
    const result = await collectPageThreads(client as any, 'page-1', { concurrency: 3, anchorLength: 20 });

    expect(result.threads.map(t => t.discussion_id)).toEqual(['d0', 'd1', 'd2', 'd4', 'd5']);
    expect(result.blocks_scanned).toBe(7);
    expect(result.errors).toEqual([]);

    const d1 = result.threads[1];
    expect(d1).toEqual({
      discussion_id: 'd1',
      block_id: 'p1',
      block_type: 'paragraph',
      anchor: 'Avisar a Mantenimie…',
      quote: 'Mantenimiento',
      comments: [
        { id: 'c1', author: 'Clara', author_id: 'user-Clara', created_time: '2026-10-15T06:38:00.000Z', text: 'Primero' },
        { id: 'c2', author: 'Bot', author_id: 'user-Bot', created_time: '2026-10-16T08:00:00.000Z', text: 'Respuesta' },
      ],
    });
    expect(result.threads[0]).toMatchObject({ block_id: 'page-1', block_type: 'page', anchor: '' });
    expect(result.threads[3]).toMatchObject({ block_id: 'r2', block_type: 'table_row', anchor: 'Leve | Resolver' });
    expect(result.threads[4]).toMatchObject({ block_id: 'n2', anchor: 'Nivel 2' });
  });

  it('attributes block comments that the page-level listing also returns to their own block', async () => {
    // Real API: GET /v1/comments?block_id=<page> also returns some comments whose parent is a block
    const client = createClient({
      'comments:page-1': async () => list([
        { ...comment('c0', 'd0', 'page-1', 'Comentario de página', '2026-10-01T09:00:00.000Z'), parent: { type: 'page_id', page_id: 'page-1' } },
        comment('c1', 'd1', 'p1', 'Primero', '2026-10-15T06:38:00.000Z', 'Clara'),
        comment('c9', 'd9', 'gone', 'Bloque no visitado', '2026-10-20T08:00:00.000Z'),
      ]),
      // A deleted block: no longer a child of the page, its comments still open
      'blocks/gone': async () => ({ id: 'gone', type: 'paragraph', in_trash: true, paragraph: { rich_text: [{ plain_text: 'Texto borrado' }] } }),
    });
    const result = await collectPageThreads(client as any, 'page-1', { concurrency: 3, anchorLength: 80 });

    expect(result.threads.map(t => [t.discussion_id, t.block_id, t.block_type])).toEqual([
      ['d0', 'page-1', 'page'],
      ['d1', 'p1', 'paragraph'],
      ['d2', 'p1', 'paragraph'],
      ['d4', 'r2', 'table_row'],
      ['d5', 'n2', 'numbered_list_item'],
      ['d9', 'gone', 'paragraph'],
    ]);
    expect(result.threads[1].comments).toHaveLength(2);
    expect(result.threads[1].block_deleted).toBeUndefined();
    expect(result.threads[5]).toMatchObject({ anchor: 'Texto borrado', block_deleted: true });
  });

  it('attributes a row comment that the table listing also returns to the row, not the table', async () => {
    // Real API: GET /v1/comments?block_id=<table> also returns the comments of its rows
    const client = createClient({
      'comments:t1': async () => list([comment('c4', 'd4', 'r2', 'En tabla', '2026-10-18T08:00:00.000Z')]),
    });
    const result = await collectPageThreads(client as any, 'page-1', { concurrency: 3, anchorLength: 80 });

    expect(result.threads.filter(t => t.discussion_id === 'd4')).toEqual([
      expect.objectContaining({ block_id: 'r2', block_type: 'table_row', anchor: 'Leve | Resolver' }),
    ]);
  });

  it('fills in comment text that a block listing returns empty, from the page listing or the comment itself', async () => {
    // Real API: listing a block can return comments with rich_text [] that do have text
    const blank = (c: ReturnType<typeof comment>) => ({ ...c, rich_text: [] });
    const client = createClient({
      'comments:p1': async () => list([
        blank(comment('c1', 'd1', 'p1', '', '2026-10-15T06:38:00.000Z', 'Clara')),
        blank(comment('c3', 'd2', 'p1', '', '2026-10-17T08:00:00.000Z')),
      ]),
      'comments:page-1': async () => list([comment('c1', 'd1', 'p1', 'Desde la página', '2026-10-15T06:38:00.000Z', 'Clara')]),
      'comments/c3': async () => comment('c3', 'd2', 'p1', 'Desde el comentario', '2026-10-17T08:00:00.000Z'),
    });
    const result = await collectPageThreads(client as any, 'page-1', { concurrency: 3, anchorLength: 80 });

    const text = (id: string) => result.threads.flatMap(t => t.comments).find(c => c.id === id)?.text;
    expect(text('c1')).toBe('Desde la página');
    expect(text('c3')).toBe('Desde el comentario');
    expect(client.get).not.toHaveBeenCalledWith('comments/c1');
  });

  it('keeps a thread on an unreadable block, typed "block"', async () => {
    const client = createClient({
      'comments:page-1': async () => list([comment('c9', 'd9', 'gone', 'x', '2026-10-20T08:00:00.000Z')]),
      'blocks/gone': async () => { throw new Error('Notion API Error (404): not found'); },
    });
    const result = await collectPageThreads(client as any, 'page-1', { concurrency: 3, anchorLength: 80 });

    expect(result.threads.at(-1)).toMatchObject({ discussion_id: 'd9', block_id: 'gone', block_type: 'block', anchor: '' });
  });

  it('never lists comments of, or descends into, child pages and databases', async () => {
    const client = createClient();
    await collectPageThreads(client as any, 'page-1', { concurrency: 2, anchorLength: 80 });

    const paths = client.get.mock.calls.map(([path, query]) => (path === 'comments' ? `comments:${query.block_id}` : path));
    expect(paths).not.toContain('comments:cp');
    expect(paths.some(p => p.startsWith('blocks/cp/'))).toBe(false);
  });

  it('keeps at most `concurrency` requests in flight', async () => {
    const client = createClient();
    const inner = client.get.getMockImplementation()!;
    let inFlight = 0;
    let peak = 0;
    client.get.mockImplementation(async (...args: [string, Record<string, string | number>?]) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 2));
      try {
        return await inner(...args);
      } finally {
        inFlight--;
      }
    });

    await collectPageThreads(client as any, 'page-1', { concurrency: 2, anchorLength: 80 });
    expect(peak).toBe(2);
  });

  it('records a failing block and keeps scanning the rest', async () => {
    const client = createClient({ 'comments:r2': async () => { throw new Error('Notion API Error (500): boom'); } });
    const result = await collectPageThreads(client as any, 'page-1', { concurrency: 3, anchorLength: 80 });

    expect(result.errors).toEqual([{ block_id: 'r2', message: 'Notion API Error (500): boom' }]);
    expect(result.threads.map(t => t.discussion_id)).toEqual(['d0', 'd1', 'd2', 'd5']);
  });

  it('still returns threads, without quotes, when the page markdown cannot be read', async () => {
    const client = createClient({ 'pages/page-1/markdown': async () => { throw new Error('Notion API Error (400): nope'); } });
    const result = await collectPageThreads(client as any, 'page-1', { concurrency: 3, anchorLength: 80 });

    expect(result.threads).toHaveLength(5);
    expect(result.threads[1].quote).toBeUndefined();
    expect(result.errors).toEqual([{ block_id: 'page-1', message: 'markdown: Notion API Error (400): nope' }]);
  });
});

describe('thread formatters', () => {
  const result: PageThreads = {
    page_id: 'page-1',
    blocks_scanned: 3,
    threads: [{
      discussion_id: 'd1',
      block_id: 'p1',
      block_type: 'paragraph',
      anchor: 'Avisar a Mantenimiento',
      quote: 'Mantenimiento',
      comments: [{ id: 'c1', author: 'Clara', author_id: 'u1', created_time: '2026-10-15T06:38:00.000Z', text: 'Línea 1\nlínea 2' }],
    }],
    errors: [{ block_id: 'r2', message: 'boom' }],
  };
  result.threads.push({ discussion_id: 'd8', block_id: 'b8', block_type: 'paragraph', block_deleted: true, anchor: 'Borrado', comments: [] });

  it('--llm prints one compact record per thread with ids an agent can act on', () => {
    expect(formatThreadsLlm(result)).toBe([
      'page=page-1 threads=2 comments=1 blocks=3 errors=1',
      'thread discussion=d1 block=p1 type=paragraph',
      '  anchor: Avisar a Mantenimiento',
      '  quote: Mantenimiento',
      '  - 2026-10-15T06:38Z Clara (c1): Línea 1 / línea 2',
      'thread discussion=d8 block=b8 type=paragraph deleted_block',
      '  anchor: Borrado',
      'error block=r2: boom',
    ].join('\n'));
  });

  it('text output shows the thread, its anchor and its messages', () => {
    const text = formatThreadsText(result);
    expect(text).toContain('d1');
    expect(text).toContain('Avisar a Mantenimiento');
    expect(text).toContain('Clara');
    expect(text).toContain('Línea 1');
    expect(text).toContain('2 open threads');
    expect(text).toContain('deleted block');
  });
});
