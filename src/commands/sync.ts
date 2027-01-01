/**
 * Sync command -- fetch all accessible databases and cache locally
 *
 * Stores a registry in ~/.config/notion/workspace.json for fast
 * database-name-to-UUID resolution across all commands.
 */
import { Command } from 'commander';
import { getClient } from '../client.js';
import { formatOutput } from '../utils/format.js';
import { getDbTitle } from '../utils/notion-helpers.js';
import { writeWorkspaceRegistry, getWorkspacePath } from '../utils/workspace-resolver.js';
import { fishGuests, readGuests } from '../utils/people-resolver.js';
import type { Guest } from '../utils/people-resolver.js';
import { createProgress } from '../utils/progress.js';
import { withErrorHandler } from '../utils/command-handler.js';
import type { RegistryEntry } from '../utils/workspace-resolver.js';
import type { Database } from '../types/notion.js';

/** What `getDbTitle` returns for a data source with no title. */
const UNTITLED = 'Untitled';

/**
 * A `data_source` search hit. Its `id` is the data_source id; the id of the
 * database that owns it lives in `parent.database_id`.
 */
type DataSourceHit = Database & {
  url?: string;
  parent?: { type?: string; database_id?: string };
};

interface SearchResult {
  results: DataSourceHit[];
  has_more: boolean;
  next_cursor?: string;
}

/**
 * Registry entries for one database. A database with several data sources gets
 * one entry per titled source, so each name leads to its own source. Untitled
 * sources (linked views, empty sources) are left out unless there is nothing
 * else, and then the database is recorded once without choosing a source.
 */
function toRegistryEntries(id: string, hits: DataSourceHit[], syncedAt: string): RegistryEntry[] {
  const entry = (ds: DataSourceHit): RegistryEntry => ({
    id, title: getDbTitle(ds), url: ds.url, syncedAt,
  });

  const titled = hits.filter(ds => getDbTitle(ds) !== UNTITLED);
  if (hits.length === 1 || titled.length === 0) return [entry(hits[0])];

  return titled.map(ds => ({ ...entry(ds), dataSourceId: ds.id }));
}

export function registerSyncCommand(program: Command): void {
  program
    .command('sync')
    .description('Sync workspace databases for name-based lookups')
    .option('-j, --json', 'Output as JSON')
    .action(withErrorHandler(async (options) => {
      const client = getClient();

      const hitsByDatabase = new Map<string, DataSourceHit[]>();
      let cursor: string | undefined;
      const now = new Date().toISOString();

      do {
        const body: Record<string, unknown> = {
          filter: { property: 'object', value: 'data_source' },
          page_size: 100,
        };
        if (cursor) body.start_cursor = cursor;

        const result = await client.post('search', body) as SearchResult;

        for (const ds of result.results) {
          // The registry maps names to *database* ids, not to the hit's own
          // data_source id (#60).
          const id = ds.parent?.database_id ?? ds.id;
          hitsByDatabase.set(id, [...(hitsByDatabase.get(id) ?? []), ds]);
        }

        cursor = result.has_more ? (result.next_cursor ?? undefined) : undefined;
      } while (cursor);

      const registry = [...hitsByDatabase].flatMap(([id, hits]) => toRegistryEntries(id, hits, now));
      writeWorkspaceRegistry(registry);

      if (!options.json) {
        console.log(`Synced ${hitsByDatabase.size} database(s) to ${getWorkspacePath()}\n`);
        for (const entry of registry) {
          console.log(`  ${entry.title.padEnd(30)} ${entry.id.slice(0, 8)}...`);
        }
        console.log(`\nYou can now use database names instead of UUIDs:`);
        console.log(`  notion db query "${registry[0]?.title || 'My Database'}"`);
        console.log(`  notion list`);
      }

      // Guests aren't in the user list; fish their ids from page authorship so
      // people properties can later be assigned by email/name. Non-fatal, and
      // slow the first time: it reads every page the integration can see.
      const progress = createProgress(!options.json);
      progress.update('Looking for guest users (Ctrl+C is safe)');
      let guests: Guest[];
      try {
        guests = await fishGuests(client, {
          incremental: true,
          onProgress: (scanned) => progress.update(`Looking for guest users: ${scanned} pages read (Ctrl+C is safe)`),
        });
      } catch {
        // sync's primary job is the database registry
        guests = readGuests();
      } finally {
        progress.clear();
      }

      if (options.json) {
        console.log(formatOutput({ databases: registry, guests }));
      } else if (guests.length > 0) {
        console.log(`\n${guests.length} guest user(s) known that "notion user list" does not show.`);
      }
    }));
}
