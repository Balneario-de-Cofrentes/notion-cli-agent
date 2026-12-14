/**
 * `notion mcp login|status|logout` — sign in to Notion's hosted MCP server,
 * needed for operations the REST API lacks (resolving comment threads).
 */
import { Command } from 'commander';
import { withErrorHandler } from '../utils/command-handler.js';
import {
  DEFAULT_CALLBACK_PORT,
  deleteMcpStore,
  loginWithBrowser,
  mcpStorePath,
  readMcpStore,
} from '../utils/notion-mcp.js';

export function registerMcpAuthCommand(program: Command): void {
  const mcp = program
    .command('mcp')
    .description('Sign in to Notion MCP (needed for comment resolve/reopen)');

  mcp
    .command('login')
    .description('Sign in with your Notion user through the browser (OAuth)')
    .option('--port <port>', 'Local port for the OAuth callback', String(DEFAULT_CALLBACK_PORT))
    .action(withErrorHandler(async (options) => {
      const store = await loginWithBrowser({ port: Number(options.port), log: line => console.error(line) });
      console.log(`✅ Signed in to Notion MCP${store.workspace_name ? ` (${store.workspace_name})` : ''}`);
      console.log(`Credentials: ${mcpStorePath()}`);
    }));

  mcp
    .command('status')
    .description('Show how Notion MCP calls authenticate')
    .action(withErrorHandler(async () => {
      if (process.env.NOTION_MCP_TOKEN) {
        console.log('Using NOTION_MCP_TOKEN.');
        return;
      }
      const store = readMcpStore();
      if (!store?.refresh_token && !store?.access_token) {
        console.log('Not signed in. Run "notion mcp login" or set NOTION_MCP_TOKEN.');
        return;
      }
      const expires = store.expires_at ? new Date(store.expires_at).toLocaleString() : 'unknown';
      console.log(`Signed in${store.workspace_name ? ` to ${store.workspace_name}` : ''}. Access token expires ${expires} (refreshed automatically).`);
      console.log(`Credentials: ${mcpStorePath()}`);
    }));

  mcp
    .command('logout')
    .description('Delete the stored Notion MCP credentials')
    .action(withErrorHandler(async () => {
      console.log(deleteMcpStore() ? 'Signed out of Notion MCP.' : 'No stored Notion MCP credentials.');
    }));
}
