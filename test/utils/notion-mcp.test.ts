import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let home: string;
const realHome = process.env.HOME;

// os.homedir() follows $HOME on POSIX, so the store lands in a throwaway dir
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'notion-mcp-'));
  process.env.HOME = home;
  delete process.env.NOTION_MCP_TOKEN;
});

afterEach(() => {
  process.env.HOME = realHome;
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.NOTION_MCP_TOKEN;
});

const load = () => import('../../src/utils/notion-mcp');

function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

function sseResponse(messages: unknown[]) {
  const body = messages.map(m => `event: message\ndata: ${JSON.stringify(m)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' } });
}

/** Route MCP JSON-RPC calls by method; record every request. */
function mockMcp(toolResult: unknown, opts: { unauthorizedFirst?: boolean; tokenResponse?: Response } = {}) {
  const calls: Array<{ url: string; auth?: string; body: any; headers: Record<string, string> }> = [];
  let unauthorized = opts.unauthorizedFirst ?? false;
  global.fetch = vi.fn(async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
    calls.push({ url, auth: headers?.Authorization, body, headers });
    if (url.endsWith('/token')) return opts.tokenResponse ?? jsonResponse({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 28800 });
    if (unauthorized) {
      unauthorized = false;
      return new Response('unauthorized', { status: 401 });
    }
    if (body.method === 'initialize') return sseResponse([{ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18' } }]);
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (body.method === 'tools/call') return jsonResponse({ jsonrpc: '2.0', id: body.id, result: toolResult });
    throw new Error(`unexpected ${body.method}`);
  }) as any;
  return calls;
}

describe('setDiscussionResolved()', () => {
  it('calls notion-set-discussion-resolved with NOTION_MCP_TOKEN, inside an MCP session', async () => {
    process.env.NOTION_MCP_TOKEN = 'mcp-token';
    const calls = mockMcp({ content: [{ type: 'text', text: 'Discussion resolved' }] });
    const { setDiscussionResolved } = await load();

    await expect(setDiscussionResolved('disc-1', true)).resolves.toBe('Discussion resolved');

    expect(calls.map(c => c.body.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
    expect(calls[2].body.params).toEqual({ name: 'notion-set-discussion-resolved', arguments: { discussion_id: 'disc-1', resolved: true } });
    expect(calls[2].headers['Mcp-Session-Id']).toBe('sess-1');
    expect(calls.every(c => c.auth === 'Bearer mcp-token')).toBe(true);
  });

  it('turns a tool error into an exception with its text', async () => {
    process.env.NOTION_MCP_TOKEN = 'mcp-token';
    mockMcp({ isError: true, content: [{ type: 'text', text: 'Upgrade to Business' }] });
    const { setDiscussionResolved } = await load();

    await expect(setDiscussionResolved('disc-1', false)).rejects.toThrow('notion-set-discussion-resolved failed: Upgrade to Business');
  });

  it('asks to sign in when there is no credential', async () => {
    global.fetch = vi.fn() as any;
    const { setDiscussionResolved } = await load();

    await expect(setDiscussionResolved('disc-1', true)).rejects.toThrow('notion mcp login');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('refreshes an expired OAuth token, stores the rotated one, then calls the tool', async () => {
    const { writeMcpStore, readMcpStore, setDiscussionResolved } = await load();
    writeMcpStore({ client_id: 'cli', redirect_uri: 'r', access_token: 'old', refresh_token: 'old-refresh', expires_at: Date.now() - 1 });
    const calls = mockMcp({ content: [{ type: 'text', text: 'ok' }] });

    await setDiscussionResolved('disc-1', true);

    expect(calls[0].url).toBe('https://mcp.notion.com/token');
    expect(String(calls[0].body)).toContain('grant_type=refresh_token');
    expect(String(calls[0].body)).toContain('refresh_token=old-refresh');
    expect(calls.slice(1).every(c => c.auth === 'Bearer new-access')).toBe(true);
    expect(readMcpStore()).toMatchObject({ access_token: 'new-access', refresh_token: 'new-refresh' });
    expect(fs.statSync(path.join(home, '.config', 'notion', 'mcp.json')).mode & 0o777).toBe(0o600);
  });

  it('refreshes and retries once when a stored token is rejected with 401', async () => {
    const { writeMcpStore, setDiscussionResolved } = await load();
    writeMcpStore({ client_id: 'cli', redirect_uri: 'r', access_token: 'stale', refresh_token: 'rt', expires_at: Date.now() + 3_600_000 });
    const calls = mockMcp({ content: [{ type: 'text', text: 'ok' }] }, { unauthorizedFirst: true });

    await expect(setDiscussionResolved('disc-1', true)).resolves.toBe('ok');
    expect(calls.some(c => c.url.endsWith('/token'))).toBe(true);
  });

  it('clears the tokens and asks to sign in again on invalid_grant', async () => {
    const { writeMcpStore, readMcpStore, setDiscussionResolved } = await load();
    writeMcpStore({ client_id: 'cli', redirect_uri: 'r', access_token: 'old', refresh_token: 'revoked', expires_at: 0 });
    mockMcp({}, { tokenResponse: jsonResponse({ error: 'invalid_grant' }, { status: 400 }) });

    await expect(setDiscussionResolved('disc-1', true)).rejects.toThrow('expired or was revoked');
    expect(readMcpStore()).toEqual({ client_id: 'cli', redirect_uri: 'r' });
  });
});
