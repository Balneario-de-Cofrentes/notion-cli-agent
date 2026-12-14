/**
 * Comments commands — list, read, create, reply to and edit comments, and list
 * a page's open threads.
 *
 * Resolving or reopening a thread goes through Notion's hosted MCP server: the
 * REST API has no endpoint for it (https://developers.notion.com/reference/list-comments
 * returns only un-resolved comments). See utils/notion-mcp.ts.
 */
import { Command } from 'commander';
import { getClient } from '../client.js';
import { formatOutput } from '../utils/format.js';
import { withErrorHandler } from '../utils/command-handler.js';
import {
  resolveFileUploads,
  buildCommentAttachment,
  MAX_COMMENT_ATTACHMENTS,
} from '../utils/file-upload.js';
import {
  collectPageThreads,
  commentText,
  formatThreadsLlm,
  formatThreadsText,
  type NotionComment,
} from '../utils/comment-threads.js';
import type { PaginatedResponse } from '../types/notion.js';
import { setDiscussionResolved } from '../utils/notion-mcp.js';
import { readWebStore, setDiscussionResolvedViaWeb } from '../utils/notion-web.js';

/** Comment content as the API expects it: Markdown, or a single plain text run. */
function buildCommentContent(text: string, markdown?: boolean): Record<string, unknown> {
  return markdown
    ? { markdown: text }
    : { rich_text: [{ type: 'text', text: { content: text } }] };
}

function parsePositiveInt(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} must be a positive integer`);
  return n;
}

function printComment(comment: NotionComment): void {
  console.log(`💬 ${commentText(comment)}`);
  console.log(`   ID: ${comment.id}`);
  console.log(`   Discussion: ${comment.discussion_id}`);
  console.log(`   Date: ${new Date(comment.created_time).toLocaleString()}`);
  console.log('');
}

/** Outcome of creating, replying to or editing a comment. */
function printWriteResult(comment: NotionComment, headline: string, json?: boolean): void {
  if (json) {
    console.log(formatOutput(comment));
    return;
  }
  console.log(headline);
  console.log('ID:', comment.id);
  console.log('Discussion:', comment.discussion_id);
}

export function registerCommentsCommand(program: Command): void {
  const comments = program
    .command('comment')
    .alias('comments')
    .description('Manage comments and comment threads on pages and blocks');

  // List comments
  comments
    .command('list [block_id]')
    .description('List open comments on one page or block (not its child blocks; see "comment threads")')
    .option('--page <page_id>', 'Page ID (same as the positional id)')
    .option('--block <block_id>', 'Block ID (same as the positional id)')
    .option('-l, --limit <number>', 'Max results', '100')
    .option('--cursor <cursor>', 'Pagination cursor')
    .option('-j, --json', 'Output raw JSON')
    .action(withErrorHandler(async (positionalId: string | undefined, options) => {
      const ids = [positionalId, options.page, options.block].filter(Boolean);
      if (ids.length === 0) {
        throw new Error('Provide a block or page id: comment list <id>, --page <id> or --block <id>');
      }
      if (ids.length > 1) {
        throw new Error('Give the id once: comment list <id>, --page <id> or --block <id>');
      }

      const client = getClient();

      const query: Record<string, string | number> = { block_id: ids[0] };
      if (options.limit) query.page_size = parseInt(options.limit, 10);
      if (options.cursor) query.start_cursor = options.cursor;

      const result = await client.get('comments', query) as PaginatedResponse<NotionComment>;

      if (options.json) {
        console.log(formatOutput(result));
        return;
      }

      if (result.results.length === 0) {
        console.log('No comments found.');
        return;
      }

      result.results.forEach(printComment);

      if (result.has_more) {
        console.log(`More results available. Use --cursor ${result.next_cursor}`);
      }
    }));

  // Open threads of a whole page
  comments
    .command('threads <page_id>')
    .description('List every open comment thread on a page, walking all its blocks (tables and nested blocks included)')
    .option('-c, --concurrency <n>', 'Requests in flight at once (the 3 req/s rate limit still applies)', '3')
    .option('--anchor-length <n>', 'Characters of block text shown as the anchor', '120')
    .option('--llm', 'Compact LLM-friendly output')
    .option('-j, --json', 'Output JSON')
    .action(withErrorHandler(async (pageId: string, options) => {
      const concurrency = parsePositiveInt(options.concurrency, '--concurrency');
      const anchorLength = parsePositiveInt(options.anchorLength, '--anchor-length');

      const result = await collectPageThreads(getClient(), pageId, { concurrency, anchorLength });

      if (options.json) {
        console.log(formatOutput(result));
      } else if (options.llm) {
        console.log(formatThreadsLlm(result));
      } else {
        console.log(formatThreadsText(result));
      }
    }));

  // Get comment
  comments
    .command('get <comment_id>')
    .description('Retrieve a specific comment')
    .option('-j, --json', 'Output raw JSON')
    .action(withErrorHandler(async (commentId: string, options) => {
      const client = getClient();
      const comment = await client.get(`comments/${commentId}`) as NotionComment;

      if (options.json) {
        console.log(formatOutput(comment));
      } else {
        console.log(`💬 ${commentText(comment)}`);
        console.log(`ID: ${comment.id}`);
        console.log(`Discussion: ${comment.discussion_id}`);
        console.log(`Date: ${new Date(comment.created_time).toLocaleString()}`);
      }
    }));

  // Create comment
  comments
    .command('create')
    .description('Create a new comment')
    .option('--page <page_id>', 'Page ID to comment on (starts new discussion)')
    .option('--discussion <discussion_id>', 'Discussion ID to reply to (same as "comment reply")')
    .requiredOption('-t, --text <text>', 'Comment text')
    .option('-m, --markdown', 'Treat text as markdown (supports **bold**, [links](url), etc.)')
    .option('--attach <source...>', `Attach file(s) — local path, public URL, or file_upload ID (max ${MAX_COMMENT_ATTACHMENTS})`)
    .option('-j, --json', 'Output raw JSON')
    .action(withErrorHandler(async (options) => {
      if (!options.page && !options.discussion) {
        console.error('Error: Either --page or --discussion is required');
        process.exit(1);
      }

      const attachSources: string[] = options.attach || [];
      if (attachSources.length > MAX_COMMENT_ATTACHMENTS) {
        throw new Error(
          `Notion allows at most ${MAX_COMMENT_ATTACHMENTS} attachments per comment (got ${attachSources.length})`,
        );
      }

      const client = getClient();

      const body: Record<string, unknown> = {};

      if (attachSources.length > 0) {
        const files = await resolveFileUploads(client, attachSources);
        body.attachments = files.map(file => buildCommentAttachment(file.id));
      }

      Object.assign(body, buildCommentContent(options.text, options.markdown));

      if (options.page) {
        body.parent = { page_id: options.page };
      } else if (options.discussion) {
        body.discussion_id = options.discussion;
      }

      const comment = await client.post('comments', body) as NotionComment;

      printWriteResult(comment, '✅ Comment created', options.json);
    }));

  // Reply to a thread
  comments
    .command('reply <discussion_id>')
    .description('Reply to a comment thread')
    .requiredOption('-t, --text <text>', 'Reply text')
    .option('-m, --markdown', 'Treat text as markdown')
    .option('--dry-run', 'Show the reply without posting it')
    .option('-j, --json', 'Output raw JSON')
    .action(withErrorHandler(async (discussionId: string, options) => {
      if (options.dryRun) {
        console.log(`Would reply to discussion ${discussionId}: ${options.text}`);
        return;
      }

      const comment = await getClient().post('comments', {
        discussion_id: discussionId,
        ...buildCommentContent(options.text, options.markdown),
      }) as NotionComment;

      printWriteResult(comment, '✅ Reply posted', options.json);
    }));

  // Edit a comment's text
  comments
    .command('update <comment_id>')
    .description('Replace the text of a comment (only comments this integration created)')
    .requiredOption('-t, --text <text>', 'New comment text')
    .option('-m, --markdown', 'Treat text as markdown')
    .option('--dry-run', 'Show the change without making it')
    .option('-j, --json', 'Output raw JSON')
    .action(withErrorHandler(async (commentId: string, options) => {
      if (options.dryRun) {
        console.log(`Would update comment ${commentId}: ${options.text}`);
        return;
      }

      let comment: NotionComment;
      try {
        comment = await getClient().patch(
          `comments/${commentId}`,
          buildCommentContent(options.text, options.markdown),
        ) as NotionComment;
      } catch (error) {
        const message = (error as Error).message;
        if (/\((403|404)\)/.test(message)) {
          throw new Error(`${message}\nNotion only lets an integration edit comments it created.`);
        }
        throw error;
      }

      printWriteResult(comment, '✅ Comment updated', options.json);
    }));

  // Resolve / reopen threads (via Notion MCP)
  for (const [name, resolved] of [['resolve', true], ['reopen', false]] as const) {
    comments
      .command(`${name} <discussion_id...>`)
      .description(`${resolved ? 'Resolve' : 'Reopen'} comment threads (via Notion MCP, or the web session from "notion web login")`)
      .option('--via <backend>', 'mcp (Business/Enterprise) or web (token_v2 cookie). Default: web if a web session is stored, else mcp')
      .option('--dry-run', 'List the threads without changing them')
      .option('-j, --json', 'Output JSON')
      .action(withErrorHandler(async (discussionIds: string[], options) => {
        if (options.dryRun) {
          for (const id of discussionIds) console.log(`Would ${name} discussion ${id}`);
          return;
        }
        const via = options.via ?? (readWebStore() ? 'web' : 'mcp');
        if (via !== 'mcp' && via !== 'web') throw new Error('--via must be mcp or web');
        const apply = via === 'web'
          ? async (id: string) => { await setDiscussionResolvedViaWeb(id, resolved); return `resolved=${resolved}`; }
          : (id: string) => setDiscussionResolved(id, resolved);
        const results: Array<{ discussion_id: string; ok: boolean; message: string }> = [];
        for (const id of discussionIds) {
          try {
            results.push({ discussion_id: id, ok: true, message: await apply(id) });
          } catch (error) {
            const message = (error as Error).message;
            results.push({ discussion_id: id, ok: false, message });
            // Auth problems will fail every remaining id the same way
            if (/Not signed in|sign-in expired|NOTION_MCP_TOKEN was rejected|No Notion web session|token_v2 cookie \(401\)/.test(message)) break;
          }
        }
        if (options.json) {
          console.log(formatOutput(results));
        } else {
          for (const r of results) {
            console.log(r.ok ? `✅ ${resolved ? 'Resolved' : 'Reopened'} ${r.discussion_id}` : `❌ ${r.discussion_id}: ${r.message}`);
          }
        }
        const failed = discussionIds.length - results.filter(r => r.ok).length;
        if (failed > 0) throw new Error(`${failed} of ${discussionIds.length} discussion(s) not ${resolved ? 'resolved' : 'reopened'}`);
      }));
  }
}
