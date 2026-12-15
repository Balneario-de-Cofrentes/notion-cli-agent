import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let home: string;
const realHome = process.env.HOME;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'notion-web-'));
  process.env.HOME = home;
});

afterEach(() => {
  process.env.HOME = realHome;
  fs.rmSync(home, { recursive: true, force: true });
});

const load = () => import('../../src/utils/notion-web');
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('loginWithCookie()', () => {
  it('stores the cookie, user and working origin with mode 600, sending a browser User-Agent', async () => {
    global.fetch = vi.fn(async () => json({ recordMap: { notion_user: { 'user-1': { value: { value: { name: 'David' }, role: 'reader' } } } } })) as any;
    const { loginWithCookie, readWebStore, webStorePath } = await load();

    await expect(loginWithCookie('token_v2=abc\n')).resolves.toMatchObject({ user_id: 'user-1', name: 'David' });

    expect(readWebStore()).toEqual({ token_v2: 'abc', user_id: 'user-1', origin: 'https://app.notion.com' });
    expect(fs.statSync(webStorePath()).mode & 0o777).toBe(0o600);
    const [url, init] = (global.fetch as any).mock.calls[0];
    expect(url).toBe('https://app.notion.com/api/v3/loadUserContent');
    expect(init.headers.Cookie).toBe('token_v2=abc');
    expect(init.headers['User-Agent']).toMatch(/^Mozilla/);
  });

  it('falls back to www.notion.so and reports every origin that failed, without dumping HTML', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce(json({ name: 'UnauthorizedError' }, 401))
      .mockResolvedValueOnce(new Response('<!DOCTYPE html><html>blocked</html>', { status: 403 })) as any;
    const { loginWithCookie, readWebStore } = await load();

    const error = await loginWithCookie('abc').catch(e => e as Error);
    expect(error.message).toContain('https://app.notion.com: Notion rejected the token_v2 cookie (401)');
    expect(error.message).toContain('https://www.notion.so: Notion web API error (403) on loadUserContent: HTML page instead of JSON (blocked)');
    expect(error.message).not.toContain('<!DOCTYPE');
    expect(readWebStore()).toBeNull();
  });

  it('rejects text that cannot be a cookie value before calling Notion', async () => {
    global.fetch = vi.fn() as any;
    const { loginWithCookie } = await load();

    await expect(loginWithCookie('➜  notion-cli-agent git:(main) pbpaste | notion web login'))
      .rejects.toThrow('That is not a token_v2 cookie value');
    await expect(loginWithCookie('   ')).rejects.toThrow('Empty token_v2.');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('setDiscussionResolvedViaWeb()', () => {
  async function signedIn() {
    const mod = await load();
    fs.mkdirSync(path.dirname(mod.webStorePath()), { recursive: true });
    fs.writeFileSync(mod.webStorePath(), JSON.stringify({ token_v2: 'abc', user_id: 'user-1', origin: 'https://app.notion.com' }));
    return mod;
  }

  it('sets discussion.resolved in a transaction and confirms it by reading the record back', async () => {
    const { setDiscussionResolvedViaWeb } = await signedIn();
    const record = (resolved: boolean) => json({ recordMap: { discussion: { d1: { value: { id: 'd1', space_id: 's1', resolved } } } } });
    global.fetch = vi.fn()
      .mockResolvedValueOnce(record(false))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(record(true)) as any;

    await expect(setDiscussionResolvedViaWeb('d1', true)).resolves.toMatchObject({ resolved: true });

    const [url, init] = (global.fetch as any).mock.calls[1];
    expect(url).toBe('https://app.notion.com/api/v3/saveTransactionsFanout');
    expect(init.headers['x-notion-active-user-header']).toBe('user-1');
    expect(JSON.parse(init.body).transactions[0]).toMatchObject({
      spaceId: 's1',
      operations: [{ pointer: { table: 'discussion', id: 'd1', spaceId: 's1' }, path: ['resolved'], command: 'set', args: true }],
    });
  });

  it('fails when the record does not change', async () => {
    const { setDiscussionResolvedViaWeb } = await signedIn();
    const record = json({ recordMap: { discussion: { d1: { value: { id: 'd1', space_id: 's1', resolved: false } } } } });
    global.fetch = vi.fn()
      .mockResolvedValueOnce(record.clone())
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(record) as any;

    await expect(setDiscussionResolvedViaWeb('d1', true)).rejects.toThrow('still reads resolved=false');
  });

  it('asks for a web login when no session is stored', async () => {
    const { setDiscussionResolvedViaWeb } = await load();
    await expect(setDiscussionResolvedViaWeb('d1', true)).rejects.toThrow('pbpaste | notion web login');
  });
});
