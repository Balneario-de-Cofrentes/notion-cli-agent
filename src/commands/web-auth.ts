/**
 * `notion web login|status|logout` — store the browser's token_v2 cookie for
 * the internal web API. Unsupported by Notion; used only by
 * `comment resolve/reopen` on plans where Notion MCP cannot resolve.
 */
import { Command } from 'commander';
import { withErrorHandler } from '../utils/command-handler.js';
import { deleteWebStore, loginWithCookie, readWebStore, webStorePath } from '../utils/notion-web.js';

async function readStdin(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

export function registerWebAuthCommand(program: Command): void {
  const web = program
    .command('web')
    .description('Notion web session (token_v2 cookie) for comment resolve/reopen — unsupported internal API');

  web
    .command('login')
    .description('Store the token_v2 cookie read from stdin, e.g. "pbpaste | notion web login"')
    .action(withErrorHandler(async () => {
      if (process.stdin.isTTY) {
        throw new Error('Pipe the cookie in so it stays out of shell history: pbpaste | notion web login');
      }
      const user = await loginWithCookie(await readStdin());
      console.log(`✅ Notion web session stored for ${user.name ?? user.user_id}${user.email ? ` <${user.email}>` : ''}`);
      console.log(`Credentials: ${webStorePath()} (a full user session: keep it private)`);
    }));

  web
    .command('status')
    .description('Show whether a web session is stored')
    .action(withErrorHandler(async () => {
      const store = readWebStore();
      console.log(store ? `Web session stored for user ${store.user_id} (${webStorePath()}).` : 'No web session stored.');
    }));

  web
    .command('logout')
    .description('Delete the stored token_v2 cookie')
    .action(withErrorHandler(async () => {
      console.log(deleteWebStore() ? 'Web session deleted.' : 'No web session stored.');
    }));
}
