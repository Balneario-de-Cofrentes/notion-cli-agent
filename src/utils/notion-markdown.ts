/**
 * Helpers for the Notion-flavored Markdown returned by GET /v1/pages/{id}/markdown.
 *
 * That Markdown carries inline markup the reader never sees on the page:
 *   - comment anchors   <span discussion-urls="discussion://{page}/{block}/{discussion}">…</span>
 *   - colours           <span color="red">…</span>
 *   - mentions          <mention-page url="…">Title</mention-page>, <mention-user …>
 *   - emphasis          **bold**, *italic*, ~~strike~~, `code`
 */

const MENTION_WITH_TEXT = /<(mention-[a-z-]+)(\s[^>]*)?>([\s\S]*?)<\/\1>/g;

/**
 * Collapse whitespace inside mention text.
 *
 * Notion renders a mention with the target's title, and a title can contain
 * newlines (e.g. "\n\n🧍 Proceso…" or "Guía\n"). Left as-is, that newline splits
 * the surrounding block when the Markdown is read or written back, so a
 * numbered list restarts. Notion resolves a mention by its url, so the text
 * inside the tag is display-only and safe to normalise.
 */
export function normalizeMentionWhitespace(markdown: string): string {
  return markdown.replace(MENTION_WITH_TEXT, (_match, tag: string, attrs = '', text: string) =>
    `<${tag}${attrs}>${text.replace(/\s+/g, ' ').trim()}</${tag}>`,
  );
}

// ─── Visible text ↔ raw Markdown ────────────────────────────────────────────

const INLINE_TAG = /<\/?(span|mention-[a-z-]+|u|br)\b[^>]*>/y;
const EMPHASIS = /\*\*|~~|\*|`/y;

interface VisibleText {
  text: string;
  /** rawIndex[i] = index in the raw Markdown of visible character i */
  rawIndex: number[];
}

function toVisibleText(markdown: string): VisibleText {
  let text = '';
  const rawIndex: number[] = [];
  let i = 0;
  while (i < markdown.length) {
    INLINE_TAG.lastIndex = i;
    EMPHASIS.lastIndex = i;
    const skip = INLINE_TAG.exec(markdown) ?? EMPHASIS.exec(markdown);
    if (skip) {
      i += skip[0].length;
      continue;
    }
    text += markdown[i];
    rawIndex.push(i);
    i++;
  }
  return { text, rawIndex };
}

const SPAN_TAG = /<span\b[^>]*>|<\/span>/g;

function spanKind(openTag: string): string {
  if (openTag.includes('discussion-urls=')) return 'comment anchor';
  if (/\bcolor=/.test(openTag)) return 'colour';
  return 'inline tag';
}

/**
 * Kinds of markup in markdown[start, end), in order of appearance. A closing
 * </span> is named after its opening tag, which may lie before `start`.
 */
function describeMarkup(markdown: string, start: number, end: number): string[] {
  const found: Array<{ at: number; label: string }> = [];
  const open: string[] = [];
  SPAN_TAG.lastIndex = 0;
  for (let tag = SPAN_TAG.exec(markdown); tag && tag.index < end; tag = SPAN_TAG.exec(markdown)) {
    const label = tag[0] === '</span>' ? open.pop() ?? 'inline tag' : spanKind(tag[0]);
    if (tag[0] !== '</span>') open.push(label);
    if (tag.index >= start) found.push({ at: tag.index, label });
  }
  const fragment = markdown.slice(start, end);
  const others: Array<[RegExp, string]> = [
    [/<\/?mention-/, 'mention'],
    [/\*/, 'bold/italic'],
    [/~~/, 'strikethrough'],
    [/`/, 'code'],
    [/<\/?(u|br)\b/, 'inline tag'],
  ];
  for (const [pattern, label] of others) {
    const at = fragment.search(pattern);
    if (at >= 0) found.push({ at: start + at, label });
  }
  return [...new Set(found.sort((x, y) => x.at - y.at).map(f => f.label))];
}

/**
 * Find `needle` in the page as the reader sees it (markup stripped) and return
 * the raw Markdown fragment it spans, widened over markup touching either end,
 * with the kinds of markup involved. Returns null if the page does not show it.
 */
export function locateVisibleText(markdown: string, needle: string): { raw: string; markup: string[] } | null {
  if (!needle) return null;
  const visible = toVisibleText(markdown);
  const start = visible.text.indexOf(needle);
  if (start < 0) return null;
  const end = start + needle.length;
  const rawStart = start > 0 ? visible.rawIndex[start - 1] + 1 : 0;
  const rawEnd = end < visible.rawIndex.length ? visible.rawIndex[end] : markdown.length;
  return { raw: markdown.slice(rawStart, rawEnd), markup: describeMarkup(markdown, rawStart, rawEnd) };
}

/**
 * Explain why update_content found no match for text that is visible on the
 * page: Notion matches `old_str` against the raw Markdown, where the text is
 * interrupted by markup. Returns null when the text is not on the page at all.
 */
export function explainUnmatchedFind(markdown: string, find: string): string | null {
  const hit = locateVisibleText(markdown, find);
  if (!hit || hit.markup.length === 0) return null;
  return [
    `No matches found for "${find}".`,
    `The text is on the page, but in the page Markdown that Notion searches it crosses markup (${hit.markup.join(', ')}):`,
    '',
    `  ${hit.raw}`,
    '',
    'Search for a fragment that does not cross the markup, or pass the raw fragment above as --find and',
    'repeat its tags in --replace-text so the comment anchor or formatting is kept.',
  ].join('\n');
}

// ─── Comment anchors ────────────────────────────────────────────────────────

const DISCUSSION_SPAN = /<span discussion-urls="([^"]*)"[^>]*>/g;

/**
 * Map each discussion id to the text its comment is anchored to, taken from
 * the `<span discussion-urls>` spans of the page Markdown. Only inline
 * (text-selection) comments have a span; block-level comments do not.
 */
export function extractDiscussionQuotes(markdown: string): Map<string, string> {
  const quotes = new Map<string, string>();
  for (const open of markdown.matchAll(DISCUSSION_SPAN)) {
    const contentStart = open.index! + open[0].length;
    let depth = 1;
    let contentEnd = markdown.length;
    SPAN_TAG.lastIndex = contentStart;
    for (let tag = SPAN_TAG.exec(markdown); tag; tag = SPAN_TAG.exec(markdown)) {
      depth += tag[0] === '</span>' ? -1 : 1;
      if (depth === 0) {
        contentEnd = tag.index;
        break;
      }
    }
    const quote = toVisibleText(markdown.slice(contentStart, contentEnd)).text;
    for (const url of open[1].split(',')) {
      const discussionId = url.trim().split('/').pop();
      if (discussionId && !quotes.has(discussionId)) quotes.set(discussionId, quote);
    }
  }
  return quotes;
}
