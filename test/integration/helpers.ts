import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type test from 'node:test';

export const TEST_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};

export interface GitFixture {
  base: string;
  main: string;
  api: string;
  workspaceRoot: string;
}

export interface TestEnvironment {
  registryHome: string;
  set(values: NodeJS.ProcessEnv): void;
}

export function useTestEnvironment(t: test.TestContext, base: string): TestEnvironment {
  const previous = { ...process.env };
  const registryHome = path.join(base, 'registry-home');
  Object.assign(process.env, {
    SIMPLE_WORKSPACE_HOME: registryHome,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  });
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (!Object.hasOwn(previous, key)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  });
  return {
    registryHome,
    set(values: NodeJS.ProcessEnv): void {
      Object.assign(process.env, values);
    },
  };
}

export function createTempDir(t: test.TestContext, prefix: string): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function runGit(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    env: TEST_ENV,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

export function initRepo(directory: string, branch = 'main'): void {
  mkdirSync(directory, { recursive: true });
  runGit(directory, 'init', '-q', '-b', branch);
  runGit(directory, 'config', 'user.email', 'test@example.com');
  runGit(directory, 'config', 'user.name', 'Test');
  runGit(directory, 'config', 'core.hooksPath', '/dev/null');
  writeFileSync(path.join(directory, 'README.md'), `# ${path.basename(directory)}\n`, 'utf8');
  writeFileSync(path.join(directory, '.gitignore'), 'ignored.txt\n', 'utf8');
  runGit(directory, 'add', '.');
  runGit(directory, 'commit', '-qm', 'test: init');
}

export function commitFile(directory: string, name: string, content: string, message: string): void {
  writeFileSync(path.join(directory, name), content, 'utf8');
  runGit(directory, 'add', name);
  runGit(directory, 'commit', '-qm', message);
}

export function createGitFixture(t: test.TestContext): GitFixture {
  const base = realpathSync(createTempDir(t, 'simple workspace integration '));
  const main = path.join(base, 'main repo');
  const api = path.join(base, 'api repo');
  initRepo(main);
  initRepo(api);
  return { base, main, api, workspaceRoot: path.resolve(main, '../simple-workspaces') };
}
