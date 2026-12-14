#!/usr/bin/env node
/**
 * Entry point for the `notion` and `notion-cli-agent` binaries.
 *
 * It only loads dist/cli.js. Keeping it outside dist/ and free of dependencies
 * means a source checkout whose dist/ or node_modules/ was deleted (a disk
 * clean-up, a fresh clone) prints how to rebuild instead of a Node stack trace.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(packageDir, 'dist', 'cli.js');
const rebuild = `cd ${packageDir} && pnpm install && pnpm build`;

function fail(problem) {
  process.stderr.write(`notion: ${problem}\nRebuild it with:\n  ${rebuild}\n`);
  process.exit(1);
}

if (!existsSync(cli)) {
  fail('dist/cli.js is missing (the CLI has not been built, or its build was deleted).');
}

try {
  await import(pathToFileURL(cli).href);
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  fail(`a module the CLI needs is missing: ${String(error.message).split('\n')[0]}`);
}
