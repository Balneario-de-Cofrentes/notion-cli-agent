import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const launcher = path.resolve(__dirname, '../../bin/notion.js');

/** Copy the launcher into a fresh package dir so dist/ and node_modules/ can be absent. */
function makePackage(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'notion-launcher-')));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.copyFileSync(launcher, path.join(root, 'bin', 'notion.js'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  return root;
}

function run(root: string, args: string[] = []) {
  try {
    const stdout = execFileSync(process.execPath, [path.join(root, 'bin', 'notion.js'), ...args], { encoding: 'utf8', stdio: 'pipe' });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const e = error as { status: number; stdout: string; stderr: string };
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
}

describe('bin/notion.js launcher', () => {
  let root: string;
  beforeEach(() => { root = makePackage(); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('explains how to rebuild when dist/cli.js is missing, without a Node stack trace', () => {
    const result = run(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('dist/cli.js is missing');
    expect(result.stderr).toContain(`cd ${root} && pnpm install && pnpm build`);
    expect(result.stderr).not.toContain('ERR_MODULE_NOT_FOUND');
  });

  it('explains how to reinstall when a dependency is missing', () => {
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'cli.js'), "import 'definitely-not-installed-pkg';\n");

    const result = run(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('definitely-not-installed-pkg');
    expect(result.stderr).toContain('pnpm install && pnpm build');
    expect(result.stderr).not.toContain('    at ');
  });

  it('runs the built CLI with the original arguments', () => {
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'cli.js'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');

    const result = run(root, ['page', 'get', 'x']);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(['page', 'get', 'x']);
  });
});
