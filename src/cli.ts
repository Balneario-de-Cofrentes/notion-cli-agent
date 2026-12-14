#!/usr/bin/env node
/**
 * Notion CLI - Full-featured command line interface for Notion API
 * Built for humans AND AI agents
 *
 * Usage:
 *   notion search "my query"
 *   notion page get <page_id>
 *   notion page create --parent <db_id> --title "New Page"
 *   notion db query <db_id> --filter-prop Status --filter-type equals --filter-value Done
 *   notion block append <page_id> --text "Hello world"
 *   notion comment create --page <page_id> --text "Great work!"
 *   notion user me
 *   notion export page <page_id> --obsidian
 *   notion export db <db_id> --vault ~/obsidian-vault
 *   notion batch --file operations.json
 */

import { createRequire } from 'node:module';
import { Command } from 'commander';
import { initClient } from './client.js';
import { setGlobalDataSourceId } from './utils/database-resolver.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');
import { registerSearchCommand } from './commands/search.js';
import { registerPagesCommand } from './commands/pages.js';
import { registerDatabasesCommand } from './commands/databases.js';
import { registerBlocksCommand } from './commands/blocks.js';
import { registerCommentsCommand } from './commands/comments.js';
import { registerFilesCommand } from './commands/files.js';
import { registerUsersCommand } from './commands/users.js';
import { registerExportCommand } from './commands/export.js';
import { registerBatchCommand } from './commands/batch.js';
import { registerInspectCommand } from './commands/inspect.js';
import { registerFindCommand } from './commands/find.js';
import { registerBulkCommand } from './commands/bulk.js';
import { registerImportCommand } from './commands/import.js';
import { registerTemplateCommand } from './commands/template.js';
import { registerStatsCommand } from './commands/stats.js';
import { registerDuplicateCommand } from './commands/duplicate.js';
import { registerAICommand } from './commands/ai.js';
import { registerValidateCommand } from './commands/validate.js';
import { registerBackupCommand } from './commands/backup.js';
import { registerRelationsCommand } from './commands/relations.js';
import { registerHelpAgentCommand } from './commands/help-agent.js';
import { registerDedupCommand } from './commands/dedup.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerSyncCommand } from './commands/sync.js';
import { registerListCommand } from './commands/list.js';
import { registerMcpAuthCommand } from './commands/mcp-auth.js';
import { registerWebAuthCommand } from './commands/web-auth.js';
import { checkForUpdateInBackground } from './utils/update-notifier.js';

const program = new Command();

program
  .name('notion')
  .description('Full-featured CLI for Notion API - built for humans AND AI agents\n\n  💡 AI Agents: Run "notion quickstart" for a complete quick reference guide')
  .version(version)
  .option('--token <token>', 'Notion API token (or set NOTION_TOKEN env var)')
  .option('--data-source-id <id>', 'Explicit data source ID for multi-data-source databases')
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts();
    try {
      initClient(opts.token);
      setGlobalDataSourceId(opts.dataSourceId);
    } catch (error) {
      console.error('Error:', (error as Error).message);
      process.exit(1);
    }
  });

// Register all commands
registerSearchCommand(program);
registerPagesCommand(program);
registerDatabasesCommand(program);
registerBlocksCommand(program);
registerCommentsCommand(program);
registerFilesCommand(program);
registerUsersCommand(program);
registerExportCommand(program);
registerBatchCommand(program);
registerInspectCommand(program);
registerFindCommand(program);
registerBulkCommand(program);
registerImportCommand(program);
registerTemplateCommand(program);
registerStatsCommand(program);
registerDuplicateCommand(program);
registerAICommand(program);
registerValidateCommand(program);
registerBackupCommand(program);
registerRelationsCommand(program);
registerDedupCommand(program);
registerDoctorCommand(program);
registerSyncCommand(program);
registerListCommand(program);
registerMcpAuthCommand(program);
registerWebAuthCommand(program);
registerHelpAgentCommand(program);

// Raw API command for advanced users
program
  .command('api <method> <path>')
  .description('Make a raw API request')
  .option('-d, --data <json>', 'Request body as JSON')
  .option('-q, --query <params>', 'Query parameters as key=value,key=value')
  .action(async (method: string, path: string, options) => {
    try {
      const { getClient } = await import('./client.js');
      const client = getClient();

      let body: Record<string, unknown> | undefined;
      if (options.data) {
        body = JSON.parse(options.data);
      }

      let query: Record<string, string> | undefined;
      if (options.query) {
        query = {};
        for (const pair of options.query.split(',')) {
          const [key, value] = pair.split('=');
          if (key && value) query[key] = value;
        }
      }

      const result = await client.request(path, {
        method: method.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE',
        body,
        query,
      });

      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error('Error:', (error as Error).message);
      process.exit(1);
    }
  });

// MCP server mode — bypass CLI, start as MCP tool server.
// ensureClient() inside startMcpServer() handles client initialization.
if (process.argv.includes('--mcp')) {
  import('./mcp.js').then(m => m.startMcpServer());
} else {
  checkForUpdateInBackground(version);
  program.parse();
}
