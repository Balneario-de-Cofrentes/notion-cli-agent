/**
 * Workspace Resolver -- resolves database names to UUIDs
 *
 * Reads ~/.config/notion/workspace.json (created by `notion sync` or
 * the notion-onboarding skill) and resolves human-friendly database
 * names to Notion UUIDs.
 *
 * Design: This module handles name-to-UUID resolution only.
 * database-resolver.ts handles UUID-to-data-source routing.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface RegistryEntry {
  /** Database id. */
  id: string;
  /** Set only when the database has several data sources: the one titled `title`. */
  dataSourceId?: string;
  title: string;
  url?: string;
  syncedAt?: string;
}

interface DatabaseEntry {
  id: string;
  title: string;
  [key: string]: unknown;
}

interface WorkspaceState {
  version: number;
  onboardedAt?: string;
  updatedAt?: string;
  syncedAt?: string;
  workspace?: { name: string };
  home?: { pageId: string; title: string; url?: string };
  databases?: Record<string, DatabaseEntry>;
  custom?: Record<string, DatabaseEntry>;
  registry?: RegistryEntry[];
}

export interface KnownDatabase {
  id: string;
  dataSourceId?: string;
  title: string;
  source: 'databases' | 'custom' | 'registry';
  role?: string;
}

// ─── UUID detection ─────────────────────────────────────────────────────────

// Accepts full UUIDs and short hex-ish IDs (db-123, bad-db-000, etc.)
// A "name" has non-hex letters (g-z), so anything purely hex+dashes is an ID.
const NOTION_ID_RE = /^[0-9a-f][0-9a-f-]*$/i;

export function isNotionUUID(input: string): boolean {
  return NOTION_ID_RE.test(input);
}

// ─── ID normalization ─────────────────────────────────────────────────────────

const DASHED_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BARE_32_HEX_RE = /^[0-9a-f]{32}$/i;
const SHORT_HEX_RE = /^[0-9a-f]{1,31}$/i;

/**
 * True only for a *complete* Notion id — a dashed UUID or a bare 32-hex string.
 * Stricter than `isNotionUUID`, which also accepts short hex-ish aliases; use
 * this when a value must unambiguously be an id and not, say, a filename.
 */
export function isFullNotionId(input: string): boolean {
  return DASHED_UUID_RE.test(input) || BARE_32_HEX_RE.test(input);
}

/**
 * Normalize a page/block/database id arg to a dashed UUID the Notion API
 * accepts.
 *
 * - Dashed UUID (`4c485397-...`) → returned as-is.
 * - 32-hex without dashes (`4c4853971234...`) → inserted dashes, lowercased.
 * - A bare short hex id (e.g. an 8-hex `4c485397` copied from a Notion URL
 *   slug) cannot be reconstructed into a full UUID, so we throw a clear error
 *   telling the user to pass the full id instead of letting Notion return a
 *   cryptic "should be a valid uuid" 400.
 * - Anything else (names, slugs with non-hex chars) is returned untouched so
 *   callers can apply their own resolution.
 */
export function normalizeNotionId(input: string): string {
  if (DASHED_UUID_RE.test(input)) return input;

  if (BARE_32_HEX_RE.test(input)) {
    const hex = input.toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  if (SHORT_HEX_RE.test(input)) {
    throw new Error(
      `"${input}" looks like a truncated Notion id. Pass the full UUID ` +
      `(36 chars with dashes, or 32 hex chars) — short ids can't be expanded.`,
    );
  }

  return input;
}

// ─── Workspace file I/O ─────────────────────────────────────────────────────

export function getWorkspacePath(): string {
  return join(homedir(), '.config', 'notion', 'workspace.json');
}

export function readWorkspace(): WorkspaceState | null {
  const path = getWorkspacePath();
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as WorkspaceState;
  } catch {
    return null;
  }
}

export function writeWorkspaceRegistry(entries: RegistryEntry[]): void {
  const path = getWorkspacePath();
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const existing = readWorkspace() ?? { version: 1 };
  const now = new Date().toISOString();

  const merged: WorkspaceState = {
    ...existing,
    version: 1,
    syncedAt: now,
    updatedAt: now,
    registry: entries,
  };

  writeFileSync(path, JSON.stringify(merged, null, 2) + '\n', 'utf-8');
}

// ─── List all known databases ───────────────────────────────────────────────

/**
 * Collect all databases from workspace state, deduped by ID. Databases with
 * several data sources appear once per source.
 * Curated entries (databases/custom) take priority over registry, and adopt
 * the data source that carries their title.
 * Accepts an optional pre-read state to avoid redundant disk reads.
 */
export function listKnownDatabases(preloaded?: WorkspaceState | null): KnownDatabase[] {
  const state = preloaded ?? readWorkspace();
  if (!state) return [];

  const seen = new Set<string>();
  const results: KnownDatabase[] = [];

  if (state.databases) {
    for (const [role, entry] of Object.entries(state.databases)) {
      if (entry.id && !seen.has(entry.id)) {
        seen.add(entry.id);
        results.push({ id: entry.id, title: entry.title, source: 'databases', role });
      }
    }
  }

  if (state.custom) {
    for (const [role, entry] of Object.entries(state.custom)) {
      if (entry.id && !seen.has(entry.id)) {
        seen.add(entry.id);
        results.push({ id: entry.id, title: entry.title, source: 'custom', role });
      }
    }
  }

  if (state.registry) {
    for (const db of results) {
      const sources = state.registry.filter(({ id, dataSourceId, title }) =>
        dataSourceId && (dataSourceId === db.id || (id === db.id && title === db.title)));
      // Sources sharing the title stay separate entries: never pick one silently.
      if (sources.length !== 1) continue;

      const [{ id, dataSourceId }] = sources;
      Object.assign(db, { id, dataSourceId });
      seen.add(dataSourceId!);
    }

    for (const { id, dataSourceId, title } of state.registry) {
      const key = dataSourceId ?? id;
      if (!id || seen.has(key)) continue;
      seen.add(key);
      results.push({ id, ...(dataSourceId && { dataSourceId }), title, source: 'registry' });
    }
  }

  return results;
}

// ─── Name resolution ────────────────────────────────────────────────────────

/** The id commands work with: the data source when the name picks one of several. */
export function targetId(db: KnownDatabase): string {
  return db.dataSourceId ?? db.id;
}

/**
 * Resolve a database identifier that may be a UUID or a human-friendly name.
 * Returns a database id, or a data_source id when the name belongs to one
 * source of a multi-source database (database-resolver.ts accepts both).
 * Throws on ambiguous matches.
 *
 * Resolution: UUID pass-through, then exact > case-insensitive > substring matching.
 */
export function resolveDatabaseInput(input: string): string {
  if (isNotionUUID(input)) return input;

  const state = readWorkspace();
  if (!state) {
    process.stderr.write(
      `Warning: no workspace cache found. Run "notion sync" to enable name-based lookups.\n`,
    );
    return input;
  }

  const all = listKnownDatabases(state);
  if (all.length === 0) {
    process.stderr.write(
      `Warning: workspace cache is empty. Run "notion sync" to index your databases.\n`,
    );
    return input;
  }

  // 1. Exact alias match wins first. Aliases are the keys of the `databases`
  //    / `custom` maps (the `role` field, e.g. `tasks` → Tareas), exactly what
  //    `notion list` prints in its first column. Matching these before any
  //    title/substring matching makes alias lookups deterministic and avoids
  //    false ambiguity with unrelated DBs whose titles happen to contain the
  //    alias word (e.g. "Projects [Customer Journey]").
  const lowerInput = input.toLowerCase();
  const aliasMatch = all.filter(db => db.role && db.role.toLowerCase() === lowerInput);
  if (aliasMatch.length === 1) return targetId(aliasMatch[0]);

  const exact = all.filter(db => db.title === input);
  if (exact.length === 1) return targetId(exact[0]);

  const lower = input.toLowerCase();
  const ciMatch = all.filter(db => db.title.toLowerCase() === lower);
  if (ciMatch.length === 1) return targetId(ciMatch[0]);

  const substring = all.filter(db => db.title.toLowerCase().includes(lower));
  if (substring.length === 1) return targetId(substring[0]);

  const candidates = [ciMatch, substring, exact].find(c => c.length > 1) ?? [];
  if (candidates.length > 1) {
    // Several aliases of the same target are not ambiguous.
    const targets = new Set(candidates.map(targetId));
    if (targets.size === 1) return [...targets][0];

    // Several sources of one database: hand over the database, and the
    // database resolver lists its sources and asks for --data-source-id.
    if (candidates.every(db => db.id === candidates[0].id)) return candidates[0].id;

    const list = candidates
      .map(db => `  - ${db.title} (${targetId(db).slice(0, 8)}...)${db.role ? ` [${db.role}]` : ''}`)
      .join('\n');
    throw new Error(
      `Ambiguous database name "${input}". Did you mean:\n${list}\n\nUse a more specific name or pass the full database UUID.`,
    );
  }

  const suggestions = all.map(db => db.title).slice(0, 5).join(', ');
  throw new Error(
    `No database found matching "${input}".\nAvailable: ${suggestions}${all.length > 5 ? ` (+${all.length - 5} more)` : ''}\nRun "notion list" to see all databases, or "notion sync" to refresh.`,
  );
}
