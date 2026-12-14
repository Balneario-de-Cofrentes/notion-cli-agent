/**
 * Client for Notion's hosted MCP server (https://mcp.notion.com/mcp).
 *
 * Some operations exist only there, not in the REST API: resolving or
 * reopening a comment discussion (`notion-set-discussion-resolved`) is the one
 * this CLI needs. https://developers.notion.com/guides/mcp/tools-comments-reference
 *
 * Auth, in order:
 *   1. NOTION_MCP_TOKEN — an MCP token a workspace owner creates with
 *      "New MCP token" in the Developer portal (Business/Enterprise).
 *   2. OAuth (authorization code + PKCE, dynamic client registration) stored by
 *      `notion mcp login` in ~/.config/notion/mcp.json. Access tokens last about
 *      eight hours; refresh tokens rotate on every use, so each rotation is
 *      written to disk before the token is used.
 *      https://developers.notion.com/guides/mcp/build-mcp-client
 *
 * A REST integration token does not work here, and an MCP token does not work
 * on the REST API.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

export const MCP_URL = 'https://mcp.notion.com/mcp';
const OAUTH_BASE = 'https://mcp.notion.com';
const PROTOCOL_VERSION = '2025-06-18';
export const DEFAULT_CALLBACK_PORT = 53682;
/** Refresh this long before the access token expires */
const EXPIRY_MARGIN_MS = 60_000;

export interface McpAuthStore {
  client_id: string;
  redirect_uri: string;
  access_token?: string;
  refresh_token?: string;
  /** epoch ms */
  expires_at?: number;
  workspace_name?: string;
}

export function mcpStorePath(): string {
  return path.join(os.homedir(), '.config', 'notion', 'mcp.json');
}

export function readMcpStore(): McpAuthStore | null {
  try {
    return JSON.parse(fs.readFileSync(mcpStorePath(), 'utf-8')) as McpAuthStore;
  } catch {
    return null;
  }
}

/** Write atomically with owner-only permissions: it holds a user credential. */
export function writeMcpStore(store: McpAuthStore): void {
  const file = mcpStorePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function deleteMcpStore(): boolean {
  try {
    fs.unlinkSync(mcpStorePath());
    return true;
  } catch {
    return false;
  }
}

const NOT_LOGGED_IN =
  'Not signed in to Notion MCP. Run "notion mcp login" (opens the browser), ' +
  'or set NOTION_MCP_TOKEN to an MCP token from the Developer portal (Business/Enterprise).';

// ─── OAuth ──────────────────────────────────────────────────────────────────

async function postForm(url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const reason = body.error_description || body.error || response.statusText;
    throw Object.assign(new Error(`Notion MCP OAuth error (${response.status}): ${reason}`), { oauthError: body.error });
  }
  return body;
}

function applyTokens(store: McpAuthStore, tokens: Record<string, unknown>): McpAuthStore {
  return {
    ...store,
    access_token: String(tokens.access_token),
    refresh_token: tokens.refresh_token ? String(tokens.refresh_token) : store.refresh_token,
    expires_at: Date.now() + Number(tokens.expires_in ?? 3600) * 1000,
    ...(tokens.workspace_name ? { workspace_name: String(tokens.workspace_name) } : {}),
  };
}

async function registerClient(redirectUri: string): Promise<string> {
  const response = await fetch(`${OAUTH_BASE}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'notion-cli-agent',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const body = await response.json().catch(() => ({})) as { client_id?: string; error_description?: string };
  if (!response.ok || !body.client_id) {
    throw new Error(`Notion MCP client registration failed (${response.status}): ${body.error_description ?? response.statusText}`);
  }
  return body.client_id;
}

function openBrowser(url: string): void {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // The URL is printed too; opening it by hand is enough.
  }
}

/** Wait for the OAuth redirect on 127.0.0.1:<port>/callback and return its query. */
function waitForCallback(port: number, timeoutMs: number): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('notion-cli-agent: signed in to Notion MCP. You can close this tab.');
      clearTimeout(timer);
      server.close();
      resolve(url.searchParams);
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error('Timed out waiting for the Notion sign-in to finish.'));
    }, timeoutMs);
    server.on('error', error => {
      clearTimeout(timer);
      reject(new Error(`Cannot listen on 127.0.0.1:${port} for the OAuth callback (${(error as Error).message}). Use --port.`));
    });
    server.listen(port, '127.0.0.1');
  });
}

export async function loginWithBrowser(options: { port: number; timeoutMs?: number; log: (line: string) => void }): Promise<McpAuthStore> {
  const redirectUri = `http://127.0.0.1:${options.port}/callback`;
  const existing = readMcpStore();
  // Reuse the registered client: re-registering orphans earlier grants.
  const clientId = existing?.redirect_uri === redirectUri ? existing.client_id : await registerClient(redirectUri);

  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('base64url');

  const authorize = new URL(`${OAUTH_BASE}/authorize`);
  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    resource: MCP_URL,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'consent',
  }).toString();

  const callback = waitForCallback(options.port, options.timeoutMs ?? 5 * 60_000);
  options.log('Opening the browser to sign in to Notion. If it does not open, visit:');
  options.log(authorize.toString());
  openBrowser(authorize.toString());

  const params = await callback;
  if (params.get('error')) throw new Error(`Notion sign-in failed: ${params.get('error_description') ?? params.get('error')}`);
  if (params.get('state') !== state) throw new Error('Notion sign-in failed: state mismatch.');
  const code = params.get('code');
  if (!code) throw new Error('Notion sign-in failed: no authorization code returned.');

  const tokens = await postForm(`${OAUTH_BASE}/token`, {
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource: MCP_URL,
  });
  const store = applyTokens({ client_id: clientId, redirect_uri: redirectUri }, tokens);
  writeMcpStore(store);
  return store;
}

let refreshing: Promise<string> | null = null;

/** Refresh once at a time: a rotated-out refresh token revokes the whole grant. */
function refreshAccessToken(store: McpAuthStore): Promise<string> {
  refreshing ??= (async () => {
    if (!store.refresh_token) throw new Error(NOT_LOGGED_IN);
    try {
      const tokens = await postForm(`${OAUTH_BASE}/token`, {
        grant_type: 'refresh_token',
        refresh_token: store.refresh_token,
        client_id: store.client_id,
        resource: MCP_URL,
      });
      const next = applyTokens(store, tokens);
      writeMcpStore(next);
      return next.access_token!;
    } catch (error) {
      if ((error as { oauthError?: string }).oauthError === 'invalid_grant') {
        writeMcpStore({ client_id: store.client_id, redirect_uri: store.redirect_uri });
        throw new Error(`The Notion MCP sign-in expired or was revoked. ${NOT_LOGGED_IN}`);
      }
      throw error;
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function accessToken(forceRefresh = false): Promise<{ token: string; refreshable: boolean }> {
  const envToken = process.env.NOTION_MCP_TOKEN;
  if (envToken) return { token: envToken, refreshable: false };
  const store = readMcpStore();
  if (!store?.access_token && !store?.refresh_token) throw new Error(NOT_LOGGED_IN);
  const fresh = store.access_token && (store.expires_at ?? 0) - EXPIRY_MARGIN_MS > Date.now();
  if (fresh && !forceRefresh) return { token: store.access_token!, refreshable: true };
  return { token: await refreshAccessToken(store), refreshable: true };
}

// ─── JSON-RPC over Streamable HTTP ──────────────────────────────────────────

interface JsonRpcResponse {
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

/** A response is either one JSON object or an SSE stream of `data:` events. */
async function readRpcResponse(response: Response, id: number): Promise<JsonRpcResponse> {
  const text = await response.text();
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) {
    return JSON.parse(text) as JsonRpcResponse;
  }
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
    if (!data) continue;
    const message = JSON.parse(data) as JsonRpcResponse;
    if (message.id === id) return message;
  }
  throw new Error('Notion MCP returned no response to the request.');
}

class HttpStatusError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function rpc(
  token: string,
  sessionId: string | undefined,
  method: string,
  params: Record<string, unknown>,
  id?: number,
): Promise<{ message?: JsonRpcResponse; sessionId?: string }> {
  const headers: Record<string, string> = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    'MCP-Protocol-Version': PROTOCOL_VERSION,
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const response = await fetch(MCP_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(id !== undefined ? { id } : {}) }),
  });
  if (!response.ok && response.status !== 202) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new HttpStatusError(response.status, `Notion MCP error (${response.status})${detail ? `: ${detail}` : ''}`);
  }
  const nextSession = response.headers.get('mcp-session-id') ?? sessionId;
  if (id === undefined) return { sessionId: nextSession };
  return { message: await readRpcResponse(response, id), sessionId: nextSession };
}

async function callWithToken(token: string, name: string, args: Record<string, unknown>): Promise<string> {
  const init = await rpc(token, undefined, 'initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'notion-cli-agent', version: '1' },
  }, 1);
  if (init.message?.error) throw new Error(`Notion MCP initialize failed: ${init.message.error.message}`);
  await rpc(token, init.sessionId, 'notifications/initialized', {});

  const call = await rpc(token, init.sessionId, 'tools/call', { name, arguments: args }, 2);
  if (call.message?.error) throw new Error(`Notion MCP ${name} failed: ${call.message.error.message}`);
  const result = call.message?.result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  const text = (result?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  if (result?.isError) throw new Error(`Notion MCP ${name} failed: ${text || 'unknown error'}`);
  return text;
}

/** Call a tool on Notion's hosted MCP server and return its text result. */
export async function callMcpTool(name: string, args: Record<string, unknown>): Promise<string> {
  const { token, refreshable } = await accessToken();
  try {
    return await callWithToken(token, name, args);
  } catch (error) {
    if (!(error instanceof HttpStatusError && error.status === 401)) throw error;
    if (!refreshable) throw new Error(`NOTION_MCP_TOKEN was rejected (401). ${NOT_LOGGED_IN}`);
    const retry = await accessToken(true);
    return callWithToken(retry.token, name, args);
  }
}

export function setDiscussionResolved(discussionId: string, resolved: boolean): Promise<string> {
  return callMcpTool('notion-set-discussion-resolved', { discussion_id: discussionId, resolved });
}
