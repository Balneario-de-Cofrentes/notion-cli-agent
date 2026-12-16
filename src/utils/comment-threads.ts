/**
 * Open comment threads of a page.
 *
 * GET /v1/comments only answers for one block at a time, and comments hang off
 * the block they were made on, not off the page. So collecting a page's threads
 * means walking the whole block tree (tables, toggles and nested lists
 * included) and listing comments on every block. The page Markdown's
 * `<span discussion-urls>` cannot replace that walk: it only marks inline
 * comments, not block-level ones (on a real 392-block page it listed 21 of 39
 * open threads). It is still read once, to quote the exact anchored text.
 *
 * Threads on deleted blocks stay open in the API and only show up when listing
 * comments on the page id itself; they are kept and marked `block_deleted`.
 *
 * Requests run through a concurrency limiter; the client's RateLimiter keeps
 * the overall rate within Notion's budget.
 */
import type { getClient } from '../client.js';
import type { Block, PaginatedResponse } from '../types/notion.js';
import { createLimiter } from './concurrency.js';
import { fetchAllBlocks, getBlockPlainText, getPageMarkdown } from './notion-helpers.js';
import { extractDiscussionQuotes } from './notion-markdown.js';

type Client = Pick<ReturnType<typeof getClient>, 'get'>;

export interface NotionComment {
  id: string;
  discussion_id: string;
  created_time: string;
  created_by: { id: string; name?: string };
  parent?: { type: string; page_id?: string; block_id?: string };
  display_name?: { resolved_name?: string };
  rich_text: Array<{ plain_text: string }>;
}

export interface ThreadMessage {
  id: string;
  author: string;
  author_id: string;
  created_time: string;
  text: string;
}

export interface CommentThread {
  discussion_id: string;
  /** Block the thread hangs off; the page id for page-level comments */
  block_id: string;
  /** Block type, or "page" for page-level comments */
  block_type: string;
  /** The block was deleted; its comments stay open but are not shown on the page */
  block_deleted?: boolean;
  /** Visible text of that block, trimmed */
  anchor: string;
  /** Exact text the comment is anchored to, when it is an inline comment */
  quote?: string;
  comments: ThreadMessage[];
}

export interface PageThreads {
  page_id: string;
  blocks_scanned: number;
  threads: CommentThread[];
  errors: Array<{ block_id: string; message: string }>;
}

export interface CollectThreadsOptions {
  concurrency: number;
  /** Maximum characters of block text kept as the anchor */
  anchorLength: number;
}

/** Blocks that are pages of their own: their comments belong to that page. */
const SEPARATE_PAGE_TYPES = new Set(['child_page', 'child_database']);

export const commentText = (comment: Pick<NotionComment, 'rich_text'>): string =>
  comment.rich_text.map(t => t.plain_text).join('');

export const commentAuthor = (comment: NotionComment): string =>
  comment.display_name?.resolved_name || comment.created_by.name || comment.created_by.id;

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Every open comment on one block, across pages of results. */
export async function fetchAllComments(client: Client, blockId: string): Promise<NotionComment[]> {
  const comments: NotionComment[] = [];
  let cursor: string | undefined;
  do {
    const query: Record<string, string | number> = { block_id: blockId, page_size: 100 };
    if (cursor) query.start_cursor = cursor;
    const page = await client.get('comments', query) as PaginatedResponse<NotionComment>;
    comments.push(...page.results);
    cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
  } while (cursor);
  return comments;
}

/** Where a thread hangs: every CommentThread field that comes from its block. */
type ThreadLocation = Pick<CommentThread, 'block_id' | 'block_type' | 'block_deleted' | 'anchor'>;

function groupIntoThreads(comments: NotionComment[], where: ThreadLocation): CommentThread[] {
  const threads = new Map<string, CommentThread>();
  for (const comment of comments) {
    let thread = threads.get(comment.discussion_id);
    if (!thread) {
      thread = { discussion_id: comment.discussion_id, ...where, comments: [] };
      threads.set(comment.discussion_id, thread);
    }
    thread.comments.push({
      id: comment.id,
      author: commentAuthor(comment),
      author_id: comment.created_by.id,
      created_time: comment.created_time,
      text: commentText(comment),
    });
  }
  return [...threads.values()];
}

export async function collectPageThreads(
  client: Client,
  pageId: string,
  options: CollectThreadsOptions,
): Promise<PageThreads> {
  const limit = createLimiter(options.concurrency);
  const errors: PageThreads['errors'] = [];
  let blocksScanned = 0;

  const anchorOf = (block: Block) => truncate(getBlockPlainText(block), options.anchorLength);

  const threadsOn = async (block: Block): Promise<CommentThread[]> => {
    try {
      // Listing a table also returns its rows' comments; each row lists its own.
      const comments = (await limit(() => fetchAllComments(client, block.id)))
        .filter(c => !c.parent?.block_id || c.parent.block_id === block.id);
      return groupIntoThreads(comments, { block_id: block.id, block_type: block.type, anchor: anchorOf(block) });
    } catch (error) {
      errors.push({ block_id: block.id, message: (error as Error).message });
      return [];
    }
  };

  // Threads of every block below `parentId`, in document order.
  const walk = async (parentId: string): Promise<CommentThread[]> => {
    let children: Block[];
    try {
      children = await limit(() => fetchAllBlocks(client as ReturnType<typeof getClient>, parentId));
    } catch (error) {
      errors.push({ block_id: parentId, message: (error as Error).message });
      return [];
    }
    const perChild = await Promise.all(children.map(async block => {
      if (SEPARATE_PAGE_TYPES.has(block.type)) return [];
      blocksScanned++;
      const [own, nested] = await Promise.all([
        threadsOn(block),
        block.has_children ? walk(block.id) : Promise.resolve([]),
      ]);
      return [...own, ...nested];
    }));
    return perChild.flat();
  };

  const quotesTask = limit(() => getPageMarkdown(client as ReturnType<typeof getClient>, pageId))
    .then(({ markdown }) => extractDiscussionQuotes(markdown))
    .catch((error: Error) => {
      errors.push({ block_id: pageId, message: `markdown: ${error.message}` });
      return new Map<string, string>();
    });

  const [pageComments, blockThreads, quotes] = await Promise.all([
    limit(() => fetchAllComments(client, pageId)).catch((error: Error) => {
      errors.push({ block_id: pageId, message: error.message });
      return [] as NotionComment[];
    }),
    walk(pageId),
    quotesTask,
  ]);

  // Listing comments on the page id also returns comments made on its blocks.
  // Only those whose parent is the page are page-level. The rest are already
  // covered by the walk, except threads on deleted blocks: still open, but the
  // block is no longer a child of the page. Those are looked up one by one.
  const isPageLevel = (c: NotionComment) => !c.parent?.block_id;
  const pageThreads = groupIntoThreads(pageComments.filter(isPageLevel), { block_id: pageId, block_type: 'page', anchor: '' });
  const walked = new Set(blockThreads.map(thread => thread.discussion_id));
  const strayByBlock = new Map<string, NotionComment[]>();
  for (const comment of pageComments) {
    const blockId = comment.parent?.block_id;
    if (!blockId || walked.has(comment.discussion_id)) continue;
    const stray = strayByBlock.get(blockId);
    if (stray) stray.push(comment);
    else strayByBlock.set(blockId, [comment]);
  }
  const strayThreads = (await Promise.all([...strayByBlock].map(async ([blockId, comments]) => {
    const block = await limit(() => client.get(`blocks/${blockId}`) as Promise<Block & { in_trash?: boolean }>)
      .catch(() => undefined);
    return groupIntoThreads(comments, {
      block_id: blockId,
      block_type: block?.type ?? 'block',
      ...(block?.in_trash ? { block_deleted: true } : {}),
      anchor: block ? anchorOf(block) : '',
    });
  }))).flat();

  // Keep the first sighting of each discussion (a synced block can also
  // surface the same discussion twice).
  const seen = new Set<string>();
  const threads = [...pageThreads, ...blockThreads, ...strayThreads].filter(thread => {
    if (seen.has(thread.discussion_id)) return false;
    seen.add(thread.discussion_id);
    const quote = quotes.get(thread.discussion_id);
    if (quote !== undefined) thread.quote = quote;
    return true;
  });

  // A block listing can return a comment with empty rich_text that does have
  // text: take it from the page listing, or else read the comment itself.
  const pageText = new Map(pageComments.map(c => [c.id, commentText(c)]));
  const blankMessages = threads.flatMap(thread => thread.comments).filter(message => !message.text);
  await Promise.all(blankMessages.map(async message => {
    message.text = pageText.get(message.id)
      || await limit(() => client.get(`comments/${message.id}`) as Promise<NotionComment>)
        .then(commentText, () => '');
  }));

  return { page_id: pageId, blocks_scanned: blocksScanned, threads, errors };
}

// ─── Output ─────────────────────────────────────────────────────────────────

const countComments = (result: PageThreads) =>
  result.threads.reduce((sum, thread) => sum + thread.comments.length, 0);

/** 2026-10-15T06:38:00.000Z → 2026-10-15T06:38Z */
const shortTime = (iso: string) => iso.replace(/:\d{2}(\.\d+)?Z$/, 'Z');

const oneLine = (text: string) => text.split(/\s*\n\s*/).join(' / ');

export function formatThreadsLlm(result: PageThreads): string {
  const lines = [
    `page=${result.page_id} threads=${result.threads.length} comments=${countComments(result)} blocks=${result.blocks_scanned} errors=${result.errors.length}`,
  ];
  for (const thread of result.threads) {
    lines.push(`thread discussion=${thread.discussion_id} block=${thread.block_id} type=${thread.block_type}${thread.block_deleted ? ' deleted_block' : ''}`);
    if (thread.anchor) lines.push(`  anchor: ${thread.anchor}`);
    if (thread.quote) lines.push(`  quote: ${oneLine(thread.quote)}`);
    for (const message of thread.comments) {
      lines.push(`  - ${shortTime(message.created_time)} ${message.author} (${message.id}): ${oneLine(message.text)}`);
    }
  }
  for (const error of result.errors) lines.push(`error block=${error.block_id}: ${error.message}`);
  return lines.join('\n');
}

export function formatThreadsText(result: PageThreads): string {
  const count = result.threads.length;
  const lines: string[] = [];
  for (const thread of result.threads) {
    lines.push(`💬 Thread ${thread.discussion_id}`);
    lines.push(`   Block: ${thread.block_id} (${thread.block_type}${thread.block_deleted ? ', deleted block' : ''})`);
    if (thread.anchor) lines.push(`   Anchor: ${thread.anchor}`);
    if (thread.quote) lines.push(`   Quote: "${oneLine(thread.quote)}"`);
    for (const message of thread.comments) {
      lines.push(`   - ${message.author}, ${new Date(message.created_time).toLocaleString()}:`);
      lines.push(...message.text.split('\n').map(line => `       ${line}`));
    }
    lines.push('');
  }
  lines.push(`${count} open thread${count === 1 ? '' : 's'}, ${countComments(result)} comments, ${result.blocks_scanned} blocks scanned.`);
  for (const error of result.errors) lines.push(`⚠️  Block ${error.block_id}: ${error.message}`);
  return lines.join('\n');
}
