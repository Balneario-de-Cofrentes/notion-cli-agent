/**
 * Notion's internal web API (www.notion.so/api/v3), authenticated with the
 * browser's `token_v2` cookie.
 *
 * UNSUPPORTED: this is the API the Notion web app uses, not a public one. It
 * can change or break without notice, and `token_v2` is a full user session:
 * whoever holds it can act as that user on everything they can reach. It is
 * stored in ~/.config/notion/web.json with mode 600 and used for one thing
 * only: resolving and reopening comment discussions, which the REST API cannot
 * do and Notion MCP only does on Business/Enterprise plans.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** The web app moved to app.notion.com; older sessions live on www.notion.so. */
const WEB_ORIGINS = ['https://app.notion.com', 'https://www.notion.so'];
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface WebAuthStore {
  token_v2: string;
  user_id: string;
  origin: string;
}

export function webStorePath(): string {
  return path.join(os.homedir(), '.config', 'notion', 'web.json');
}

export function readWebStore(): WebAuthStore | null {
  try {
    return JSON.parse(fs.readFileSync(webStorePath(), 'utf-8')) as WebAuthStore;
  } catch {
    return null;
  }
}

function writeWebStore(store: WebAuthStore): void {
  const file = webStorePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function deleteWebStore(): boolean {
  try {
    fs.unlinkSync(webStorePath());
    return true;
  } catch {
    return false;
  }
}

async function post<T>(endpoint: string, body: unknown, auth: { token_v2: string; user_id?: string; origin: string }): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cookie': `token_v2=${auth.token_v2}`,
    // Without a browser User-Agent, Cloudflare answers www.notion.so with a 403 page
    'User-Agent': BROWSER_USER_AGENT,
  };
  if (auth.user_id) headers['x-notion-active-user-header'] = auth.user_id;
  const response = await fetch(`${auth.origin}/api/v3/${endpoint}`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    // An HTML body is a Cloudflare or login page, not an API error: do not dump it
    const detail = text.trimStart().startsWith('<') ? 'HTML page instead of JSON (blocked)' : text.slice(0, 300);
    if (response.status === 401) {
      throw new Error('Notion rejected the token_v2 cookie (401): it expired or was signed out. Run "notion web login" again.');
    }
    throw new Error(`Notion web API error (${response.status}) on ${endpoint}${detail ? `: ${detail}` : ''}`);
  }
  return response.json() as Promise<T>;
}

/** Validate a token_v2 cookie, find its user and store both. */
export async function loginWithCookie(tokenV2: string): Promise<{ user_id: string; name?: string; email?: string }> {
  const token = tokenV2.trim().replace(/^token_v2=/, '');
  if (!token) throw new Error('Empty token_v2.');
  if (/[\s;,"]/.test(token) || /[^\x21-\x7e]/.test(token)) {
    throw new Error(
      'That is not a token_v2 cookie value: it has spaces or characters a cookie cannot hold. ' +
      'Copy only the value of the token_v2 cookie and pipe it in again.',
    );
  }
  const failures: string[] = [];
  for (const origin of WEB_ORIGINS) {
    try {
      const result = await post<{ recordMap?: { notion_user?: Record<string, { value: unknown }> } }>(
        'loadUserContent', {}, { token_v2: token, origin },
      );
      const users = Object.entries(result.recordMap?.notion_user ?? {});
      if (users.length === 0) throw new Error('The token_v2 cookie did not identify a Notion user.');
      const [userId, record] = users[0];
      const user = unwrap(record) as { name?: string; email?: string };
      writeWebStore({ token_v2: token, user_id: userId, origin });
      return { user_id: userId, name: user?.name, email: user?.email };
    } catch (error) {
      failures.push(`${origin}: ${(error as Error).message}`);
    }
  }
  throw new Error(`Could not sign in with that token_v2.\n${failures.join('\n')}`);
}

function requireStore(): WebAuthStore {
  const store = readWebStore();
  if (!store) {
    throw new Error(
      'No Notion web session. Copy the token_v2 cookie from a signed-in browser and run: pbpaste | notion web login',
    );
  }
  return store;
}

/** Record values come back either as {value} or, in newer responses, as {value: {value, role}}. */
function unwrap(record: unknown): Record<string, unknown> | undefined {
  let value = (record as { value?: unknown } | undefined)?.value as Record<string, unknown> | undefined;
  if (value && 'value' in value && 'role' in value) value = value.value as Record<string, unknown>;
  return value;
}

export interface DiscussionRecord {
  id: string;
  space_id: string;
  resolved?: boolean;
  [key: string]: unknown;
}

export async function getDiscussion(discussionId: string): Promise<DiscussionRecord> {
  const store = requireStore();
  const result = await post<{ recordMap?: { discussion?: Record<string, unknown> } }>('syncRecordValues', {
    requests: [{ pointer: { table: 'discussion', id: discussionId }, version: -1 }],
  }, store);
  const record = unwrap(result.recordMap?.discussion?.[discussionId]);
  if (!record) throw new Error(`Discussion ${discussionId} not found, or this user cannot see it.`);
  return record as DiscussionRecord;
}

/**
 * Resolve or reopen a discussion, then read it back to confirm the change.
 * Returns the record as stored afterwards.
 */
export async function setDiscussionResolvedViaWeb(discussionId: string, resolved: boolean): Promise<DiscussionRecord> {
  const store = requireStore();
  const before = await getDiscussion(discussionId);
  const pointer = { table: 'discussion', id: discussionId, spaceId: before.space_id };
  await post('saveTransactionsFanout', {
    requestId: crypto.randomUUID(),
    transactions: [{
      id: crypto.randomUUID(),
      spaceId: before.space_id,
      debug: { userAction: resolved ? 'resolveDiscussion' : 'unresolveDiscussion' },
      operations: [{ pointer, path: ['resolved'], command: 'set', args: resolved }],
    }],
  }, store);
  const after = await getDiscussion(discussionId);
  if (Boolean(after.resolved) !== resolved) {
    throw new Error(`Notion accepted the change but discussion ${discussionId} still reads resolved=${Boolean(after.resolved)}.`);
  }
  return after;
}
