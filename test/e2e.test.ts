import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildGitEnvironment } from '../src/git.ts';
import { ensurePrimaryView, removePrimaryView } from '../src/primary-view.ts';
import { registryId } from '../src/registry.ts';
import { resolveGitSource } from '../src/workspace.ts';
import type { ListData, StatusData, WorkspaceState, WorkspaceStatusEntry, WorkspaceSummary } from '../src/types.ts';

const CLI_PATH = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const TEST_HOME_ROOT = mkdtempSync(path.join(tmpdir(), 'simple workspace home '));
const TEST_HOME = path.join(TEST_HOME_ROOT, 'registry-home');
after(() => rmSync(TEST_HOME_ROOT, { recursive: true, force: true }));
const TEST_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  SIMPLE_WORKSPACE_HOME: TEST_HOME,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};

function resetTestHome(): void {
  rmSync(TEST_HOME, { recursive: true, force: true });
  mkdirSync(TEST_HOME, { recursive: true });
}

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string };
}

interface Fixture {
  base: string;
  main: string;
  api: string;
  workspaceRoot: string;
}

function runCliWithEnv(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): CliResult {
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    env,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runCli(cwd: string, ...args: string[]): CliResult {
  return runCliWithEnv(cwd, TEST_ENV, ...args);
}

function runGit(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    env: TEST_ENV,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function success<T>(result: CliResult): T {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const envelope = JSON.parse(result.stdout) as Envelope<T>;
  assert.equal(envelope.ok, true);
  assert.notEqual(envelope.data, undefined);
  return envelope.data as T;
}

function failure(result: CliResult, code: string, exitCode = 1): string {
  assert.equal(result.status, exitCode, result.stderr || result.stdout);
  const envelope = JSON.parse(result.stderr) as Envelope<never>;
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error?.code, code);
  return envelope.error?.message ?? '';
}

function initRepo(directory: string, branch = 'main'): void {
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

function commitFile(directory: string, name: string, content: string, message: string): void {
  writeFileSync(path.join(directory, name), content, 'utf8');
  runGit(directory, 'add', name);
  runGit(directory, 'commit', '-qm', message);
}

function createFixture(t: test.TestContext): Fixture {
  resetTestHome();
  const base = mkdtempSync(path.join(tmpdir(), 'simple workspace e2e '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const main = path.join(base, 'main repo');
  const api = path.join(base, 'api repo');
  initRepo(main);
  initRepo(api);
  return { base, main, api, workspaceRoot: path.resolve(main, '../simple-workspaces') };
}

function statePath(fixture: Fixture, task: string): string {
  return path.join(fixture.workspaceRoot, task, '.simple-workspace', 'state.json');
}

function readState(fixture: Fixture, task: string): WorkspaceState {
  return JSON.parse(readFileSync(statePath(fixture, task), 'utf8')) as WorkspaceState;
}

function statusEntry(fixture: Fixture, task: string): WorkspaceStatusEntry {
  const data = success<StatusData>(runCli(fixture.main, 'status', task, '--json'));
  assert.equal(data.workspaces.length, 1);
  return data.workspaces[0];
}

function repoNamed(workspace: WorkspaceStatusEntry, name: string) {
  const repo = workspace.repos.find((entry) => entry.name === name);
  assert.ok(repo !== undefined);
  return repo;
}

function primaryViewPath(primary: string): string {
  return path.join(primary, '.simple-workspace');
}

function assertPrimaryView(primary: string, workspaceDirectory: string): void {
  const view = primaryViewPath(primary);
  assert.equal(lstatSync(view).isDirectory(), true);
  assert.equal(readFileSync(path.join(view, '.gitignore'), 'utf8'), '*\n');
  assert.equal(lstatSync(path.join(view, 'managed-by-simple-workspace')).isFile(), true);
  assert.equal(lstatSync(path.join(view, 'repos')).isSymbolicLink(), true);
  assert.equal(realpathSync(path.join(view, 'repos')), realpathSync(path.join(workspaceDirectory, 'repos')));
  assert.equal(lstatSync(path.join(view, 'state.json')).isSymbolicLink(), true);
  assert.equal(
    realpathSync(path.join(view, 'state.json')),
    realpathSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')),
  );
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
}

function readTestRegistry(): {
  version: number;
  workspaces: Array<{ id: string; task: string; path: string; mainRepoRoot: string }>;
} {
  return JSON.parse(readFileSync(path.join(TEST_HOME, 'registry.json'), 'utf8')) as {
    version: number;
    workspaces: Array<{ id: string; task: string; path: string; mainRepoRoot: string }>;
  };
}

function installRepairFailureWrapper(base: string): { bin: string; marker: string; realGit: string } {
  const located = spawnSync('which', ['git'], { encoding: 'utf8', env: TEST_ENV });
  if (located.error) throw located.error;
  assert.equal(located.status, 0, located.stderr);
  const realGit = located.stdout.trim();
  const bin = path.join(base, 'bin');
  const marker = path.join(base, 'repair-failed');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/bin/sh',
      'if [ "$1" = "worktree" ] && [ "$2" = "repair" ]; then',
      '  if [ "$FAIL_ALWAYS" = "1" ]; then echo "forced repair failure" >&2; exit 1; fi',
      '  if [ ! -f "$FAIL_MARKER" ]; then',
      '    : > "$FAIL_MARKER"',
      '    if [ "$BLOCK_PARENT" = "1" ]; then chmod 0555 "$(dirname "$WORKSPACE_ROOT")"; fi',
      '    echo "forced repair failure" >&2',
      '    exit 1',
      '  fi',
      'fi',
      'exec "$REAL_GIT" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, marker, realGit };
}

function addLinkedWorktree(repo: string, worktree: string, branch: string): void {
  runGit(repo, 'worktree', 'add', '-b', branch, worktree, 'HEAD');
}

function installCasRollbackWrapper(base: string): { bin: string; marker: string; realGit: string } {
  const located = spawnSync('which', ['git'], { encoding: 'utf8', env: TEST_ENV });
  if (located.error) throw located.error;
  assert.equal(located.status, 0, located.stderr);
  const realGit = located.stdout.trim();
  const bin = path.join(base, 'cas-bin');
  const marker = path.join(base, 'cas-failed');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/bin/sh',
      'if [ "$1" = "worktree" ] && [ "$2" = "repair" ] && [ ! -f "$CAS_MARKER" ]; then',
      '  : > "$CAS_MARKER"',
      '  "$REAL_GIT" -C "$3" -c user.email=test@example.com -c user.name=Test -c core.hooksPath=/dev/null commit --allow-empty -qm "test: unique"',
      '  echo "forced repair failure" >&2',
      '  exit 1',
      'fi',
      'exec "$REAL_GIT" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, marker, realGit };
}

function installCloneRollbackWrapper(base: string): { bin: string; realGit: string } {
  const located = spawnSync('which', ['git'], { encoding: 'utf8', env: TEST_ENV });
  if (located.error) throw located.error;
  assert.equal(located.status, 0, located.stderr);
  const realGit = located.stdout.trim();
  const bin = path.join(base, 'clone-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/bin/sh',
      'if [ "$1" = "checkout" ] && [ "$2" = "-B" ]; then',
      '  "$REAL_GIT" "$@" || exit 1',
      '  chmod 000 "$PWD"',
      '  exit 0',
      'fi',
      'exec "$REAL_GIT" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, realGit };
}

function installAdoptCleanupWrapper(base: string): { bin: string; counter: string; realGit: string } {
  const located = spawnSync('which', ['git'], { encoding: 'utf8', env: TEST_ENV });
  if (located.error) throw located.error;
  assert.equal(located.status, 0, located.stderr);
  const realGit = located.stdout.trim();
  const bin = path.join(base, 'adopt-bin');
  const counter = path.join(base, 'adopt-count');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/bin/sh',
      'if [ "$1" = "worktree" ] && [ "$2" = "list" ] && [ "$PWD" = "$MAIN_ROOT" ]; then',
      '  count=0',
      '  if [ -f "$ADOPT_COUNT" ]; then count=$(cat "$ADOPT_COUNT"); fi',
      '  count=$((count + 1))',
      '  echo "$count" > "$ADOPT_COUNT"',
      '  if [ "$count" -ge 2 ]; then',
      '    chmod 0555 "$(dirname "$WORKSPACE_ROOT")"',
      '    exit 1',
      '  fi',
      'fi',
      'exec "$REAL_GIT" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, counter, realGit };
}

function installCloneCleanupWrapper(base: string): { bin: string; realGit: string } {
  const located = spawnSync('which', ['git'], { encoding: 'utf8', env: TEST_ENV });
  if (located.error) throw located.error;
  assert.equal(located.status, 0, located.stderr);
  const realGit = located.stdout.trim();
  const bin = path.join(base, 'clone-cleanup-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/bin/sh',
      'if [ "$1" = "checkout" ] && [ "$2" = "-B" ]; then',
      '  "$REAL_GIT" "$@" || exit 1',
      '  chmod 0555 "$WORKSPACE_DIR" "$STATE_DIR"',
      '  exit 0',
      'fi',
      'exec "$REAL_GIT" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, realGit };
}

function installBranchOnlyWorktreeFailureWrapper(base: string): { bin: string; realGit: string } {
  const located = spawnSync('which', ['git'], { encoding: 'utf8', env: TEST_ENV });
  if (located.error) throw located.error;
  assert.equal(located.status, 0, located.stderr);
  const realGit = located.stdout.trim();
  const bin = path.join(base, 'branch-only-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/bin/sh',
      'if [ "$1" = "worktree" ] && [ "$2" = "add" ] && [ "$3" = "-b" ]; then',
      '  "$REAL_GIT" branch "$4" "$6" || exit 1',
      '  echo "forced worktree path failure" >&2',
      '  exit 1',
      'fi',
      'exec "$REAL_GIT" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, realGit };
}

test('lazy clone lifecycle, status, idempotency, worktree repair, and dirty done', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, '--json', 'init'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'add', 'worker', path.relative(fixture.main, fixture.api), '--json'));
  assert.deepEqual(success<StatusData>(runCli(fixture.main, 'status', '--json')).workspaces, []);

  writeFileSync(path.join(fixture.main, 'local-only.txt'), 'not committed\n', 'utf8');
  writeFileSync(path.join(fixture.main, 'README.md'), 'dirty main\n', 'utf8');
  const created = success<{ workspace: WorkspaceStatusEntry; created: boolean }>(
    runCli(fixture.main, 'create', 'auth', '--json'),
  );
  assert.equal(created.created, true);
  assert.equal(created.workspace.status, 'created');
  assert.equal(created.workspace.repos.length, 1);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth', 'repos')), true);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth', 'main', 'local-only.txt')), false);
  assert.equal(runGit(path.join(fixture.workspaceRoot, 'auth', 'main'), 'status', '--porcelain'), '');
  assert.equal(
    runGit(path.join(fixture.workspaceRoot, 'auth', 'main'), 'rev-parse', 'HEAD'),
    runGit(fixture.main, 'rev-parse', 'HEAD'),
  );
  const worktreeList = runGit(fixture.main, 'worktree', 'list', '--porcelain');
  assert.match(worktreeList, /auth\/main/);
  assert.doesNotMatch(worktreeList, /prunable/);

  const repeatedCreate = success<{ workspace: WorkspaceStatusEntry; created: boolean }>(
    runCli(fixture.main, '--json', 'create', 'auth', '--base', 'HEAD'),
  );
  assert.equal(repeatedCreate.created, false);
  assert.equal(repeatedCreate.workspace.status, 'created');

  success(runCli(fixture.main, 'start', 'auth', '--json'));
  assert.equal(statusEntry(fixture, 'auth').status, 'active');
  const cloned = success<{ workspace: WorkspaceStatusEntry; cloned: boolean }>(
    runCli(fixture.main, 'clone', 'auth', 'api', '--json'),
  );
  assert.equal(cloned.cloned, true);
  assert.equal(cloned.workspace.repos.length, 2);
  assert.equal(readState(fixture, 'auth').repos.find((repo) => repo.name === 'api')?.ref, 'main');
  assert.equal(
    runGit(path.join(fixture.workspaceRoot, 'auth', 'repos', 'api'), 'branch', '--show-current'),
    'ws/auth/api',
  );
  const repeatedClone = success<{ workspace: WorkspaceStatusEntry; cloned: boolean }>(
    runCli(fixture.main, '--json', 'clone', 'auth', 'api'),
  );
  assert.equal(repeatedClone.cloned, false);

  writeFileSync(path.join(fixture.workspaceRoot, 'auth', 'main', 'ignored.txt'), 'ignored\n', 'utf8');
  let workspace = statusEntry(fixture, 'auth');
  assert.equal(repoNamed(workspace, 'main').dirty, false);
  assert.equal(repoNamed(workspace, 'main').ahead, null);
  assert.equal(repoNamed(workspace, 'main').behind, null);
  assert.equal(repoNamed(workspace, 'main').expectedBranch, 'ws/auth/main');
  assert.equal(repoNamed(workspace, 'api').ahead, 0);
  assert.equal(repoNamed(workspace, 'api').behind, 0);

  runGit(path.join(fixture.workspaceRoot, 'auth', 'main'), 'checkout', '-q', '--detach');
  workspace = statusEntry(fixture, 'auth');
  assert.equal(repoNamed(workspace, 'main').branch, null);
  assert.equal(repoNamed(workspace, 'main').expectedBranch, 'ws/auth/main');
  runGit(path.join(fixture.workspaceRoot, 'auth', 'main'), 'checkout', '-q', 'ws/auth/main');

  const mainPath = path.join(fixture.workspaceRoot, 'auth', 'main');
  const apiPath = path.join(fixture.workspaceRoot, 'auth', 'repos', 'api');
  writeFileSync(path.join(mainPath, 'README.md'), 'dirty tracked\n', 'utf8');
  writeFileSync(path.join(mainPath, 'untracked.txt'), 'keep me\n', 'utf8');
  writeFileSync(path.join(apiPath, 'api-untracked.txt'), 'keep me too\n', 'utf8');
  workspace = statusEntry(fixture, 'auth');
  assert.equal(repoNamed(workspace, 'main').dirty, true);
  assert.equal(repoNamed(workspace, 'api').dirty, true);
  const mainHead = runGit(mainPath, 'rev-parse', 'HEAD');
  const apiHead = runGit(apiPath, 'rev-parse', 'HEAD');

  const done = success<{ workspace: WorkspaceSummary }>(runCli(fixture.main, 'done', 'auth', '--json'));
  assert.equal(done.workspace.status, 'done');
  assert.equal(Object.hasOwn(done.workspace, 'repos'), false);
  assert.equal(readFileSync(path.join(mainPath, 'untracked.txt'), 'utf8'), 'keep me\n');
  assert.equal(readFileSync(path.join(apiPath, 'api-untracked.txt'), 'utf8'), 'keep me too\n');
  assert.equal(runGit(mainPath, 'rev-parse', 'HEAD'), mainHead);
  assert.equal(runGit(apiPath, 'rev-parse', 'HEAD'), apiHead);
  const doneState = readState(fixture, 'auth');
  failure(runCli(fixture.main, 'start', 'auth', '--json'), 'invalid_transition');
  assert.deepEqual(readState(fixture, 'auth'), doneState);
  failure(runCli(fixture.main, 'clone', 'auth', 'worker', '--json'), 'invalid_transition');
});

test('create --base and clone ref priority override remote defaults and config', (t) => {
  const fixture = createFixture(t);
  const firstCommit = runGit(fixture.main, 'rev-parse', 'HEAD');
  runGit(fixture.main, 'tag', 'v1');
  commitFile(fixture.main, 'second.txt', 'second\n', 'test: second');

  runGit(fixture.api, 'branch', '-m', 'main', 'trunk');
  runGit(fixture.api, 'checkout', '-q', '-b', 'release');
  commitFile(fixture.api, 'release.txt', 'release\n', 'test: release');
  runGit(fixture.api, 'checkout', '-q', 'trunk');
  runGit(fixture.api, 'checkout', '-q', '-b', 'feature');
  commitFile(fixture.api, 'feature.txt', 'feature\n', 'test: feature');
  runGit(fixture.api, 'checkout', '-q', 'trunk');
  runGit(fixture.main, 'config', 'clone.defaultRemoteName', 'upstream');

  success(runCli(fixture.main, 'init', '--json'));
  const apiUrl = path.relative(fixture.main, fixture.api);
  success(runCli(fixture.main, 'add', 'api', apiUrl, '--json'));
  success(runCli(fixture.main, 'add', 'worker', apiUrl, '--ref', 'release', '--json'));
  success(runCli(fixture.main, 'add', 'cli', apiUrl, '--ref', 'release', '--json'));

  const created = success<{ workspace: WorkspaceStatusEntry; created: boolean }>(
    runCli(fixture.main, 'create', 'based', '--base', 'v1', '--json'),
  );
  assert.equal(created.created, true);
  const mainWorktree = path.join(fixture.workspaceRoot, 'based', 'main');
  assert.equal(runGit(mainWorktree, 'rev-parse', 'HEAD'), firstCommit);
  assert.equal(existsSync(path.join(mainWorktree, 'second.txt')), false);

  success(runCli(fixture.main, 'clone', 'based', 'api', '--json'));
  success(runCli(fixture.main, 'clone', 'based', 'worker', '--json'));
  success(runCli(fixture.main, 'clone', 'based', 'cli', '--ref', 'feature', '--json'));
  const state = readState(fixture, 'based');
  assert.equal(state.repos.find((repo) => repo.name === 'api')?.ref, 'trunk');
  assert.equal(state.repos.find((repo) => repo.name === 'worker')?.ref, 'release');
  assert.equal(state.repos.find((repo) => repo.name === 'cli')?.ref, 'feature');
  for (const name of ['api', 'worker', 'cli']) {
    const clonePath = path.join(fixture.workspaceRoot, 'based', 'repos', name);
    assert.match(runGit(clonePath, 'remote'), /^origin$/m);
    assert.equal(runGit(clonePath, 'branch', '--show-current'), `ws/based/${name}`);
  }
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'based', 'repos', 'worker', 'release.txt')), true);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'based', 'repos', 'cli', 'feature.txt')), true);

  const repeated = success<{ workspace: WorkspaceStatusEntry; created: boolean }>(
    runCli(fixture.main, 'create', 'based', '--base', 'main', '--json'),
  );
  assert.equal(repeated.created, false);
  assert.equal(runGit(mainWorktree, 'rev-parse', 'HEAD'), firstCommit);
  failure(runCli(fixture.main, 'create', 'bad-base', '--base', 'missing-ref', '--json'), 'invalid_ref');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'bad-base')), false);
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/bad-base/main'), '');
});

test('duplicate resources and clone failures preserve existing work and roll back temp clones', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'add', 'bad', '../missing repo', '--json'));

  runGit(fixture.main, 'branch', 'ws/blocked/main');
  failure(runCli(fixture.main, 'create', 'blocked', '--json'), 'branch_exists');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'blocked')), false);
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/blocked/main'), 'ws/blocked/main');

  mkdirSync(path.join(fixture.workspaceRoot, 'broken'), { recursive: true });
  failure(runCli(fixture.main, 'create', 'broken', '--json'), 'invalid_state');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'broken')), true);
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/broken/main'), '');

  success(runCli(fixture.main, 'create', 'rollback', '--json'));
  const before = readState(fixture, 'rollback');
  failure(runCli(fixture.main, 'clone', 'rollback', 'bad', '--json'), 'git_error');
  assert.deepEqual(readState(fixture, 'rollback'), before);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'rollback', 'repos', 'bad')), false);
  assert.deepEqual(readdirSync(path.join(fixture.workspaceRoot, 'rollback', 'repos')), []);

  failure(runCli(fixture.main, 'clone', 'rollback', 'api', '--ref', 'missing-branch', '--json'), 'invalid_ref');
  assert.deepEqual(readState(fixture, 'rollback'), before);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'rollback', 'repos', 'api')), false);
});

test('create rolls back after repair failure and preserves recovery paths when rollback fails', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const wrapper = installRepairFailureWrapper(fixture.base);
  const env: NodeJS.ProcessEnv = {
    ...TEST_ENV,
    PATH: `${wrapper.bin}${path.delimiter}${TEST_ENV.PATH ?? ''}`,
    REAL_GIT: wrapper.realGit,
    FAIL_MARKER: wrapper.marker,
    FAIL_ALWAYS: '0',
  };

  failure(runCliWithEnv(fixture.main, env, 'create', 'repair-retry', '--json'), 'invalid_state');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'repair-retry')), false);
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/repair-retry/main'), '');
  assert.doesNotMatch(runGit(fixture.main, 'worktree', 'list', '--porcelain'), /repair-retry/);
  if (existsSync(fixture.workspaceRoot)) {
    assert.deepEqual(
      readdirSync(fixture.workspaceRoot).filter((name) => name.startsWith('.repair-retry.tmp-')),
      [],
    );
  }

  const preserveEnv = { ...env, FAIL_ALWAYS: '1' };
  const message = failure(
    runCliWithEnv(fixture.main, preserveEnv, 'create', 'repair-preserve', '--json'),
    'rollback_failed',
  );
  assert.match(message, /recovery path:/);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'repair-preserve')), false);
  assert.match(runGit(fixture.main, 'branch', '--list', 'ws/repair-preserve/main'), /ws\/repair-preserve\/main/);
  const temporary = readdirSync(fixture.workspaceRoot).filter((name) => name.startsWith('.repair-preserve.tmp-'));
  assert.equal(temporary.length, 1);
  assert.ok(message.includes(path.join(fixture.workspaceRoot, temporary[0])));
});

test('status validates state, ignores temp dirs, reports missing repos, and surfaces permission errors', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  success(runCli(fixture.main, 'clone', 'auth', 'api', '--json'));

  const temporary = path.join(fixture.workspaceRoot, '.ghost.tmp-123');
  mkdirSync(path.join(temporary, '.simple-workspace'), { recursive: true });
  writeFileSync(path.join(temporary, '.simple-workspace', 'state.json'), '{broken', 'utf8');
  assert.equal(success<StatusData>(runCli(fixture.main, 'status', '--json')).workspaces.length, 1);

  const broken = path.join(fixture.workspaceRoot, 'broken');
  mkdirSync(path.join(broken, '.simple-workspace'), { recursive: true });
  writeFileSync(path.join(broken, '.simple-workspace', 'state.json'), '{broken', 'utf8');
  failure(runCli(fixture.main, 'status', '--json'), 'invalid_state');
  rmSync(broken, { recursive: true, force: true });

  const originalState = readFileSync(statePath(fixture, 'auth'), 'utf8');
  const traversed = JSON.parse(originalState) as WorkspaceState;
  traversed.repos[0].path = '../outside';
  writeFileSync(statePath(fixture, 'auth'), JSON.stringify(traversed), 'utf8');
  failure(runCli(fixture.main, 'status', 'auth', '--json'), 'invalid_state');
  writeFileSync(statePath(fixture, 'auth'), originalState, 'utf8');

  const apiPath = path.join(fixture.workspaceRoot, 'auth', 'repos', 'api');
  chmodSync(apiPath, 0);
  try {
    failure(runCli(fixture.main, 'status', 'auth', '--json'), 'io_error');
  } finally {
    chmodSync(apiPath, 0o755);
  }

  rmSync(apiPath, { recursive: true, force: true });
  const missing = repoNamed(statusEntry(fixture, 'auth'), 'api');
  assert.equal(missing.exists, false);
  assert.equal(missing.branch, null);
  assert.equal(missing.commit, null);
  assert.equal(missing.dirty, null);
  assert.equal(missing.ahead, null);
  assert.equal(missing.behind, null);
  assert.equal(missing.expectedBranch, 'ws/auth/api');
  failure(runCli(fixture.main, 'status', 'unknown', '--json'), 'workspace_not_found');
  success(runCli(fixture.main, 'start', 'auth', '--json'));
  const done = success<{ workspace: WorkspaceSummary }>(runCli(fixture.main, 'done', 'auth', '--json'));
  assert.equal(done.workspace.status, 'done');
  assert.equal(Object.hasOwn(done.workspace, 'repos'), false);

  chmodSync(statePath(fixture, 'auth'), 0);
  try {
    failure(runCli(fixture.main, 'status', 'auth', '--json'), 'io_error');
  } finally {
    chmodSync(statePath(fixture, 'auth'), 0o600);
  }

  const outside = path.join(fixture.base, 'outside repo');
  const mainPath = path.join(fixture.workspaceRoot, 'auth', 'main');
  mkdirSync(outside, { recursive: true });
  rmSync(mainPath, { recursive: true, force: true });
  symlinkSync(outside, mainPath, 'dir');
  failure(runCli(fixture.main, 'status', 'auth', '--json'), 'invalid_state');
});

test('cancel preserves files and terminal states reject further work', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'cancel-created', '--json'));
  const createdFile = path.join(fixture.workspaceRoot, 'cancel-created', 'main', 'keep.txt');
  writeFileSync(createdFile, 'keep\n', 'utf8');
  success(runCli(fixture.main, 'cancel', 'cancel-created', '--json'));
  assert.equal(statusEntry(fixture, 'cancel-created').status, 'canceled');
  assert.equal(readFileSync(createdFile, 'utf8'), 'keep\n');
  failure(runCli(fixture.main, 'clone', 'cancel-created', 'api', '--json'), 'invalid_transition');

  success(runCli(fixture.main, 'create', 'cancel-active', '--json'));
  success(runCli(fixture.main, 'start', 'cancel-active', '--json'));
  success(runCli(fixture.main, 'cancel', 'cancel-active', '--json'));
  assert.equal(statusEntry(fixture, 'cancel-active').status, 'canceled');
  failure(runCli(fixture.main, 'done', 'cancel-created', '--json'), 'invalid_transition');
  failure(runCli(fixture.main, 'done', 'never-started', '--json'), 'workspace_not_found');

  success(runCli(fixture.main, 'create', 'not-started', '--json'));
  failure(runCli(fixture.main, 'done', 'not-started', '--json'), 'invalid_transition');
});

test('CLI help version usage errors and name validation do not require a repository', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'sw cli boundary '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  assert.equal(runCli(base, '--help').status, 0);
  assert.equal(runCli(base, '--version').stdout.trim(), '0.1.0');
  failure(runCli(base, '--json', 'init'), 'not_in_git_repo');
  failure(runCli(base, 'unknown', '--json'), 'usage_error', 2);
  failure(runCli(base, 'create', '--json'), 'usage_error', 2);

  const main = path.join(base, 'main');
  initRepo(main);
  failure(runCli(main, 'status', '--json'), 'manifest_not_found');
  success(runCli(main, 'init', '--json'));
  failure(runCli(main, 'create', '../escape', '--json'), 'invalid_task');
  failure(runCli(main, 'add', '../escape', '../repo', '--json'), 'invalid_manifest');
  failure(runCli(main, 'add', 'main', '../repo', '--json'), 'invalid_manifest');
  failure(runCli(main, 'add', 'api', '../repo', '--ref', 'bad..ref', '--json'), 'invalid_manifest');
  assert.equal(existsSync(path.resolve(main, '../escape')), false);
});

test('CLI runs through a symlink entry point', (t) => {
  if (process.platform === 'win32') {
    t.skip('symlink execution requires additional Windows privileges');
    return;
  }
  const base = mkdtempSync(path.join(tmpdir(), 'sw symlink '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const entry = path.join(base, 'sw');
  symlinkSync(CLI_PATH, entry);
  const version = spawnSync(process.execPath, [entry, '--version'], { encoding: 'utf8', env: TEST_ENV });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), '0.1.0');
  const help = spawnSync(process.execPath, [entry, '--help'], { encoding: 'utf8', env: TEST_ENV });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: sw/);
});

test('adopt registers the current linked worktree and supports lazy clone idempotently', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  const worktree = path.join(fixture.base, 'existing worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/auth');
  const worktreeCount = runGit(fixture.main, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length;

  const adopted = success<{ workspace: WorkspaceStatusEntry; adopted: boolean }>(
    runCli(worktree, '--json', 'adopt', '--name', 'auth'),
  );
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.workspace.status, 'created');
  assert.equal(adopted.workspace.repos.length, 1);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth', 'main')), false);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth', 'repos')), true);
  const state = readState(fixture, 'auth');
  assert.equal(state.mode, 'adopt');
  assert.equal(state.repos[0].path, realpathSync(worktree));
  assert.equal(state.repos[0].url, realpathSync(fixture.main));
  assert.equal(state.repos[0].branch, 'feature/auth');
  assert.equal(state.repos[0].ref, 'feature/auth');
  assert.equal(runGit(fixture.main, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, worktreeCount);
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/auth/main'), '');

  const alias = success<{ workspace: WorkspaceStatusEntry; adopted: boolean }>(
    runCli(fixture.main, 'adopt', worktree, '--name', 'alias', '--json'),
  );
  assert.equal(alias.adopted, false);
  assert.equal(alias.workspace.task, 'auth');
  const repeated = success<{ workspace: WorkspaceStatusEntry; adopted: boolean }>(
    runCli(worktree, 'adopt', '--name', 'auth', '--json'),
  );
  assert.equal(repeated.adopted, false);

  const cloned = success<{ workspace: WorkspaceStatusEntry; cloned: boolean }>(
    runCli(fixture.main, 'clone', 'auth', 'api', '--json'),
  );
  assert.equal(cloned.cloned, true);
  assert.equal(cloned.workspace.repos.length, 2);
  assert.equal(
    runGit(path.join(fixture.workspaceRoot, 'auth', 'repos', 'api'), 'branch', '--show-current'),
    'ws/auth/api',
  );
  assert.equal(success<StatusData>(runCli(worktree, 'status', 'auth', '--json')).workspaces[0].task, 'auth');
});

test('adopt rejects main unregistered and prunable worktrees and mode conflicts', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  failure(runCli(fixture.main, 'adopt', '--name', 'main-task', '--json'), 'invalid_state');

  const plain = path.join(fixture.base, 'plain');
  mkdirSync(plain);
  failure(runCli(fixture.main, 'adopt', plain, '--name', 'plain-task', '--json'), 'invalid_state');

  const prunable = path.join(fixture.base, 'prunable');
  addLinkedWorktree(fixture.main, prunable, 'feature/prunable');
  rmSync(prunable, { recursive: true, force: true });
  failure(runCli(fixture.main, 'adopt', prunable, '--name', 'prunable-task', '--json'), 'invalid_state');

  success(runCli(fixture.main, 'create', 'shared', '--json'));
  const worktree = path.join(fixture.base, 'shared-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/shared');
  failure(runCli(fixture.main, 'adopt', worktree, '--name', 'shared', '--json'), 'invalid_state');
  success(runCli(fixture.main, 'adopt', worktree, '--name', 'adopted', '--json'));
  failure(runCli(fixture.main, 'create', 'adopted', '--json'), 'invalid_state');
});

test('adopted primary loss is observable while done and cancel remain Git-independent', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  const doneWorktree = path.join(fixture.base, 'done-worktree');
  addLinkedWorktree(fixture.main, doneWorktree, 'feature/done');
  success(runCli(fixture.main, 'adopt', doneWorktree, '--name', 'done-task', '--json'));
  success(runCli(fixture.main, 'start', 'done-task', '--json'));
  rmSync(doneWorktree, { recursive: true, force: true });
  assert.equal(repoNamed(statusEntry(fixture, 'done-task'), 'main').exists, false);
  failure(runCli(fixture.main, 'clone', 'done-task', 'api', '--json'), 'invalid_state');
  const done = success<{ workspace: WorkspaceSummary }>(runCli(fixture.main, 'done', 'done-task', '--json'));
  assert.equal(done.workspace.status, 'done');
  assert.equal(Object.hasOwn(done.workspace, 'repos'), false);

  const cancelWorktree = path.join(fixture.base, 'cancel-worktree');
  addLinkedWorktree(fixture.main, cancelWorktree, 'feature/cancel');
  success(runCli(fixture.main, 'adopt', cancelWorktree, '--name', 'cancel-task', '--json'));
  rmSync(cancelWorktree, { recursive: true, force: true });
  const canceled = success<{ workspace: WorkspaceSummary }>(runCli(fixture.main, 'cancel', 'cancel-task', '--json'));
  assert.equal(canceled.workspace.status, 'canceled');
  assert.equal(Object.hasOwn(canceled.workspace, 'repos'), false);
});

test('adopt records detached HEAD with a null expected branch', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const worktree = path.join(fixture.base, 'detached-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/detached');
  const head = runGit(worktree, 'rev-parse', 'HEAD');
  runGit(worktree, 'checkout', '-q', '--detach');
  success(runCli(fixture.main, 'adopt', worktree, '--name', 'detached-task', '--json'));
  const state = readState(fixture, 'detached-task');
  assert.equal(state.repos[0].branch, null);
  assert.equal(state.repos[0].ref, head);
  const primary = repoNamed(statusEntry(fixture, 'detached-task'), 'main');
  assert.equal(primary.branch, null);
  assert.equal(primary.expectedBranch, null);
});

test('status reports a dangling adopted primary symlink as missing', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const worktree = path.join(fixture.base, 'dangling-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/dangling');
  success(runCli(fixture.main, 'adopt', worktree, '--name', 'dangling', '--json'));
  rmSync(worktree, { recursive: true, force: true });
  symlinkSync(path.join(fixture.base, 'missing-target'), worktree, 'dir');
  const primary = repoNamed(statusEntry(fixture, 'dangling'), 'main');
  assert.equal(primary.exists, false);
  assert.equal(primary.branch, null);
  assert.equal(primary.commit, null);
});

test('adopt defaults the task name to the worktree directory basename', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const worktree = path.join(fixture.base, 'default-task');
  addLinkedWorktree(fixture.main, worktree, 'feature/default-task');
  const adopted = success<{ workspace: WorkspaceStatusEntry; adopted: boolean }>(
    runCli(fixture.main, 'adopt', worktree, '--json'),
  );
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.workspace.task, 'default-task');
  assert.equal(readState(fixture, 'default-task').mode, 'adopt');
});

test('state storage symlinks and symlink workspaces are rejected explicitly', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const stateDirectory = path.join(fixture.workspaceRoot, 'auth', '.simple-workspace');
  const realStateDirectory = path.join(fixture.workspaceRoot, 'auth', '.state-real');
  renameSync(stateDirectory, realStateDirectory);
  symlinkSync(realStateDirectory, stateDirectory, 'dir');
  failure(runCli(fixture.main, 'status', 'auth', '--json'), 'invalid_state');
  unlinkSync(stateDirectory);
  renameSync(realStateDirectory, stateDirectory);

  const stateFile = path.join(stateDirectory, 'state.json');
  const realStateFile = path.join(stateDirectory, 'state.real.json');
  renameSync(stateFile, realStateFile);
  symlinkSync(realStateFile, stateFile);
  failure(runCli(fixture.main, 'status', 'auth', '--json'), 'invalid_state');
  unlinkSync(stateFile);
  renameSync(realStateFile, stateFile);

  const outside = path.join(fixture.base, 'outside-workspace');
  mkdirSync(outside);
  symlinkSync(outside, path.join(fixture.workspaceRoot, 'linked-workspace'), 'dir');
  failure(runCli(fixture.main, 'status', '--json'), 'invalid_state');
});

test('create idempotent retry repairs stale worktree registration', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const mainWorktree = path.join(fixture.workspaceRoot, 'auth', 'main');
  const adminDirectory = runGit(mainWorktree, 'rev-parse', '--absolute-git-dir');
  writeFileSync(path.join(adminDirectory, 'gitdir'), '/missing/worktree/.git\n', 'utf8');
  assert.match(runGit(fixture.main, 'worktree', 'list', '--porcelain'), /prunable/);

  const retried = success<{ workspace: WorkspaceStatusEntry; created: boolean }>(
    runCli(fixture.main, 'create', 'auth', '--json'),
  );
  assert.equal(retried.created, false);
  assert.doesNotMatch(runGit(fixture.main, 'worktree', 'list', '--porcelain'), /prunable/);
  assert.equal(repoNamed(retried.workspace, 'main').exists, true);
});

test('status includes untracked files despite config and maps index permission errors', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const mainWorktree = path.join(fixture.workspaceRoot, 'auth', 'main');
  runGit(mainWorktree, 'config', 'status.showUntrackedFiles', 'no');
  writeFileSync(path.join(mainWorktree, 'untracked.txt'), 'untracked\n', 'utf8');
  assert.equal(repoNamed(statusEntry(fixture, 'auth'), 'main').dirty, true);

  const indexPath = path.resolve(mainWorktree, runGit(mainWorktree, 'rev-parse', '--git-path', 'index'));
  chmodSync(indexPath, 0);
  try {
    failure(runCli(fixture.main, 'status', 'auth', '--json'), 'io_error');
  } finally {
    chmodSync(indexPath, 0o644);
  }
});

test('clone no-checkout avoids collision with a same-named remote default branch', (t) => {
  const fixture = createFixture(t);
  runGit(fixture.api, 'checkout', '-q', '-b', 'ws/collision/api');
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'collision', '--json'));
  const cloned = success<{ workspace: WorkspaceStatusEntry; cloned: boolean }>(
    runCli(fixture.main, 'clone', 'collision', 'api', '--json'),
  );
  assert.equal(cloned.cloned, true);
  assert.equal(readState(fixture, 'collision').repos.find((repo) => repo.name === 'api')?.ref, 'ws/collision/api');
  assert.equal(
    runGit(path.join(fixture.workspaceRoot, 'collision', 'repos', 'api'), 'branch', '--show-current'),
    'ws/collision/api',
  );
});

test('create CAS rollback preserves a branch whose tip changed during the transaction', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const baseCommit = runGit(fixture.main, 'rev-parse', 'HEAD');
  const wrapper = installCasRollbackWrapper(fixture.base);
  const env: NodeJS.ProcessEnv = {
    ...TEST_ENV,
    PATH: `${wrapper.bin}${path.delimiter}${TEST_ENV.PATH ?? ''}`,
    REAL_GIT: wrapper.realGit,
    CAS_MARKER: wrapper.marker,
  };
  const message = failure(runCliWithEnv(fixture.main, env, 'create', 'cas', '--json'), 'rollback_failed');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'cas')), false);
  assert.notEqual(runGit(fixture.main, 'rev-parse', 'ws/cas/main'), baseCommit);
  const temporary = readdirSync(fixture.workspaceRoot).filter((name) => name.startsWith('.cas.tmp-'));
  assert.equal(temporary.length, 1);
  assert.ok(message.includes(path.join(fixture.workspaceRoot, temporary[0])));
});

test('workspaceRoot symlinks resolve to one canonical external path', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const realRoot = path.join(fixture.base, 'real workspaces');
  const linkedRoot = path.join(fixture.base, 'linked workspaces');
  mkdirSync(realRoot);
  symlinkSync(realRoot, linkedRoot, 'dir');
  const manifestPath = path.join(fixture.main, 'simple-workspace.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { workspaceRoot: string };
  manifest.workspaceRoot = linkedRoot;
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const workspace = statusEntry(fixture, 'auth');
  assert.equal(workspace.path, path.join(realpathSync(realRoot), 'auth'));
  assert.equal(existsSync(path.join(linkedRoot, 'auth')), true);
});

test('clone rollback failure reports the restored temporary path and preserves state', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const before = readState(fixture, 'auth');
  const wrapper = installCloneRollbackWrapper(fixture.base);
  const env: NodeJS.ProcessEnv = {
    ...TEST_ENV,
    PATH: `${wrapper.bin}${path.delimiter}${TEST_ENV.PATH ?? ''}`,
    REAL_GIT: wrapper.realGit,
  };
  const message = failure(runCliWithEnv(fixture.main, env, 'clone', 'auth', 'api', '--json'), 'rollback_failed');
  assert.deepEqual(readState(fixture, 'auth'), before);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth', 'repos', 'api')), false);
  const temporary = readdirSync(path.join(fixture.workspaceRoot, 'auth', 'repos')).filter((name) =>
    name.startsWith('.api.tmp-'),
  );
  assert.equal(temporary.length, 1);
  const temporaryPath = path.join(fixture.workspaceRoot, 'auth', 'repos', temporary[0]);
  assert.ok(message.includes(temporaryPath));
  chmodSync(temporaryPath, 0o755);
});

test('adopt resolves linked worktree subdirectories and still rejects main worktree subdirectories', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const worktree = path.join(fixture.base, 'nested-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/nested');
  const nested = path.join(worktree, 'nested', 'directory');
  mkdirSync(nested, { recursive: true });
  const adopted = success<{ workspace: WorkspaceStatusEntry; adopted: boolean }>(
    runCli(fixture.main, 'adopt', nested, '--name', 'nested-task', '--json'),
  );
  assert.equal(adopted.adopted, true);
  assert.equal(readState(fixture, 'nested-task').repos[0].path, realpathSync(worktree));

  const cwdWorktree = path.join(fixture.base, 'cwd-nested-worktree');
  addLinkedWorktree(fixture.main, cwdWorktree, 'feature/cwd-nested');
  const cwdNested = path.join(cwdWorktree, 'nested', 'directory');
  mkdirSync(cwdNested, { recursive: true });
  const adoptedFromCwd = success<{ workspace: WorkspaceStatusEntry; adopted: boolean }>(
    runCli(cwdNested, 'adopt', '--name', 'cwd-task', '--json'),
  );
  assert.equal(adoptedFromCwd.adopted, true);
  assert.equal(readState(fixture, 'cwd-task').repos[0].path, realpathSync(cwdWorktree));

  const mainNested = path.join(fixture.main, 'nested');
  mkdirSync(mainNested);
  failure(runCli(fixture.main, 'adopt', mainNested, '--name', 'main-nested', '--json'), 'invalid_state');
});

test('adopt rejects workspaceRoot inside the adopted primary without dirtying it', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const worktree = path.join(fixture.base, 'unsafe-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/unsafe');
  const unsafeRoot = path.join(worktree, '.simple-workspaces');
  const manifestPath = path.join(fixture.main, 'simple-workspace.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { workspaceRoot: string };
  manifest.workspaceRoot = unsafeRoot;
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  const before = runGit(worktree, 'status', '--porcelain', '--untracked-files=all');

  failure(runCli(fixture.main, 'adopt', worktree, '--name', 'unsafe', '--json'), 'invalid_state');
  assert.equal(runGit(worktree, 'status', '--porcelain', '--untracked-files=all'), before);
  assert.equal(existsSync(unsafeRoot), false);
});

test('adopt rejects a workspaceRoot that contains the adopted primary', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const container = path.join(fixture.base, 'container');
  const worktree = path.join(container, 'contained-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/contained');
  const manifestPath = path.join(fixture.main, 'simple-workspace.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { workspaceRoot: string };
  manifest.workspaceRoot = container;
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  const before = runGit(worktree, 'status', '--porcelain', '--untracked-files=all');

  failure(runCli(fixture.main, 'adopt', worktree, '--name', 'contained', '--json'), 'invalid_state');
  assert.equal(runGit(worktree, 'status', '--porcelain', '--untracked-files=all'), before);
  assert.equal(existsSync(path.join(container, 'contained')), false);
});

test('manifest commands consistently reject a workspaceRoot containing the main repo', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const manifestPath = path.join(fixture.main, 'simple-workspace.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { workspaceRoot: string };
  manifest.workspaceRoot = '..';
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

  failure(runCli(fixture.main, 'init', '--json'), 'invalid_manifest');
  failure(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'), 'invalid_manifest');
  failure(runCli(fixture.main, 'create', 'auth', '--json'), 'invalid_manifest');
  failure(runCli(fixture.main, 'status', '--json'), 'invalid_manifest');
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/auth/main'), '');
});

test('create cleans a deterministic branch-only worktree add failure', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const wrapper = installBranchOnlyWorktreeFailureWrapper(fixture.base);
  const env: NodeJS.ProcessEnv = {
    ...TEST_ENV,
    PATH: `${wrapper.bin}${path.delimiter}${TEST_ENV.PATH ?? ''}`,
    REAL_GIT: wrapper.realGit,
  };
  failure(runCliWithEnv(fixture.main, env, 'create', 'branch-only', '--json'), 'git_error');
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/branch-only/main'), '');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'branch-only')), false);
  if (existsSync(fixture.workspaceRoot)) {
    assert.deepEqual(
      readdirSync(fixture.workspaceRoot).filter((name) => name.startsWith('.branch-only.tmp-')),
      [],
    );
  }
});

test('clone retry remains idempotent after the repo is removed from the manifest', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  success(runCli(fixture.main, 'clone', 'auth', 'api', '--json'));
  const manifestPath = path.join(fixture.main, 'simple-workspace.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { repos: unknown[] };
  manifest.repos = [];
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

  const retried = success<{ workspace: WorkspaceStatusEntry; cloned: boolean }>(
    runCli(fixture.main, 'clone', 'auth', 'api', '--json'),
  );
  assert.equal(retried.cloned, false);
  failure(runCli(fixture.main, 'clone', 'auth', 'missing', '--json'), 'repo_not_found');
});

test('done and cancel succeed when the dependency parent directory is inaccessible', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  for (const task of ['done-task', 'cancel-task']) {
    success(runCli(fixture.main, 'create', task, '--json'));
    success(runCli(fixture.main, 'clone', task, 'api', '--json'));
    success(runCli(fixture.main, 'start', task, '--json'));
  }

  for (const task of ['done-task', 'cancel-task']) {
    const repos = path.join(fixture.workspaceRoot, task, 'repos');
    chmodSync(repos, 0);
    try {
      const command = task === 'done-task' ? 'done' : 'cancel';
      const result = success<{ workspace: WorkspaceSummary }>(runCli(fixture.main, command, task, '--json'));
      assert.equal(result.workspace.status, task === 'done-task' ? 'done' : 'canceled');
      assert.equal(Object.hasOwn(result.workspace, 'repos'), false);
    } finally {
      chmodSync(repos, 0o755);
    }
  }
});

test('scp-like Git URLs remain remote while local paths stay relative to the main repo', () => {
  assert.equal(resolveGitSource('/main', 'localhost:/path/repo'), 'localhost:/path/repo');
  assert.equal(resolveGitSource('/main', 'user@host:path/repo'), 'user@host:path/repo');
  assert.equal(resolveGitSource('/main', 'ssh://host/path/repo'), 'ssh://host/path/repo');
  assert.equal(resolveGitSource('/main', '../local repo'), '/local repo');
  assert.equal(resolveGitSource('/main', 'C:\\repo'), path.resolve('/main', 'C:\\repo'));
});

test('ordinary files in workspaceRoot do not block status or adopt', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  mkdirSync(fixture.workspaceRoot, { recursive: true });
  writeFileSync(path.join(fixture.workspaceRoot, 'README.md'), 'not a workspace\n', 'utf8');
  assert.deepEqual(success<StatusData>(runCli(fixture.main, 'status', '--json')).workspaces, []);

  const worktree = path.join(fixture.base, 'file-root-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/file-root');
  const adopted = success<{ workspace: WorkspaceStatusEntry; adopted: boolean }>(
    runCli(fixture.main, 'adopt', worktree, '--name', 'file-root', '--json'),
  );
  assert.equal(adopted.adopted, true);
  assert.equal(success<StatusData>(runCli(fixture.main, 'status', '--json')).workspaces.length, 1);
});

test('create rollback reports workspaceRoot when optional parent cleanup is denied', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const wrapper = installRepairFailureWrapper(fixture.base);
  const parent = realpathSync(fixture.base);
  const env: NodeJS.ProcessEnv = {
    ...TEST_ENV,
    PATH: `${wrapper.bin}${path.delimiter}${TEST_ENV.PATH ?? ''}`,
    REAL_GIT: wrapper.realGit,
    FAIL_MARKER: wrapper.marker,
    FAIL_ALWAYS: '0',
    BLOCK_PARENT: '1',
    WORKSPACE_ROOT: fixture.workspaceRoot,
  };
  let message: string;
  try {
    message = failure(runCliWithEnv(fixture.main, env, 'create', 'cleanup', '--json'), 'rollback_failed');
  } finally {
    chmodSync(parent, 0o755);
  }
  const workspaceRoot = realpathSync(fixture.workspaceRoot);
  assert.ok(message.includes(workspaceRoot));
  assert.equal(existsSync(path.join(workspaceRoot, 'cleanup')), false);
  assert.deepEqual(
    readdirSync(workspaceRoot).filter((name) => name.startsWith('.cleanup.tmp-')),
    [],
  );
});

test('adopt rollback reports workspaceRoot when optional parent cleanup is denied', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const worktree = path.join(fixture.base, 'cleanup-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/cleanup');
  const wrapper = installAdoptCleanupWrapper(fixture.base);
  const parent = realpathSync(fixture.base);
  const env: NodeJS.ProcessEnv = {
    ...TEST_ENV,
    PATH: `${wrapper.bin}${path.delimiter}${TEST_ENV.PATH ?? ''}`,
    REAL_GIT: wrapper.realGit,
    MAIN_ROOT: realpathSync(fixture.main),
    WORKSPACE_ROOT: fixture.workspaceRoot,
    ADOPT_COUNT: wrapper.counter,
  };
  let message: string;
  try {
    message = failure(
      runCliWithEnv(fixture.main, env, 'adopt', worktree, '--name', 'cleanup', '--json'),
      'rollback_failed',
    );
  } finally {
    chmodSync(parent, 0o755);
  }
  const workspaceRoot = realpathSync(fixture.workspaceRoot);
  assert.ok(message.includes(workspaceRoot));
  assert.equal(existsSync(path.join(workspaceRoot, 'cleanup')), false);
  assert.deepEqual(
    readdirSync(workspaceRoot).filter((name) => name.startsWith('.cleanup.tmp-')),
    [],
  );
});

test('clone rollback reports reposDirectory when optional parent cleanup is denied', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const before = readState(fixture, 'auth');
  rmSync(path.join(fixture.workspaceRoot, 'auth', 'repos'), { recursive: true, force: true });
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  const stateDirectory = path.join(workspaceDirectory, '.simple-workspace');
  const wrapper = installCloneCleanupWrapper(fixture.base);
  const env: NodeJS.ProcessEnv = {
    ...TEST_ENV,
    PATH: `${wrapper.bin}${path.delimiter}${TEST_ENV.PATH ?? ''}`,
    REAL_GIT: wrapper.realGit,
    WORKSPACE_DIR: workspaceDirectory,
    STATE_DIR: stateDirectory,
  };
  let message: string;
  try {
    message = failure(runCliWithEnv(fixture.main, env, 'clone', 'auth', 'api', '--json'), 'rollback_failed');
  } finally {
    chmodSync(workspaceDirectory, 0o755);
    chmodSync(stateDirectory, 0o755);
  }
  assert.deepEqual(readState(fixture, 'auth'), before);
  const reposDirectory = realpathSync(path.join(workspaceDirectory, 'repos'));
  assert.ok(message.includes(reposDirectory));
  assert.equal(existsSync(path.join(reposDirectory, 'api')), false);
  assert.deepEqual(
    readdirSync(reposDirectory).filter((name) => name.startsWith('.api.tmp-')),
    [],
  );
});

test('create resolves default and explicit bases from the invoking linked worktree', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const mainHead = runGit(fixture.main, 'rev-parse', 'HEAD');
  const worktree = path.join(fixture.base, 'base-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/base');
  commitFile(worktree, 'linked.txt', 'linked\n', 'test: linked');
  const linkedHead = runGit(worktree, 'rev-parse', 'HEAD');
  assert.notEqual(linkedHead, mainHead);
  assert.equal(runGit(fixture.main, 'rev-parse', 'HEAD'), mainHead);

  success(runCli(worktree, 'create', 'child', '--json'));
  assert.equal(runGit(path.join(fixture.workspaceRoot, 'child', 'main'), 'rev-parse', 'HEAD'), linkedHead);

  success(runCli(worktree, 'create', 'child-base', '--base', 'HEAD~1', '--json'));
  assert.equal(runGit(path.join(fixture.workspaceRoot, 'child-base', 'main'), 'rev-parse', 'HEAD'), mainHead);
});

test('Git environment forces noninteractive HTTPS and SSH without dropping user SSH options', () => {
  const source: NodeJS.ProcessEnv = { PATH: '/bin', GIT_SSH_COMMAND: 'ssh -i /tmp/key' };
  const env = buildGitEnvironment(source);
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GIT_SSH_COMMAND, 'ssh -i /tmp/key');
  assert.equal(env.SSH_ASKPASS_REQUIRE, 'never');
  assert.equal(source.GIT_SSH_COMMAND, 'ssh -i /tmp/key');
  const plink = buildGitEnvironment({ GIT_SSH: '/tools/plink', GIT_SSH_VARIANT: 'plink' });
  assert.equal(plink.GIT_SSH_COMMAND, '/tools/plink -batch');
  assert.equal(plink.GIT_SSH, '/tools/plink');
  assert.equal(plink.GIT_SSH_VARIANT, 'plink');
  assert.equal(buildGitEnvironment({}).GIT_SSH_COMMAND, 'ssh -o BatchMode=yes');
});

test('adopt primary branch and detached ref invariants reject tampering', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const branchWorktree = path.join(fixture.base, 'branch-ref-worktree');
  addLinkedWorktree(fixture.main, branchWorktree, 'feature/branch-ref');
  success(runCli(fixture.main, 'adopt', branchWorktree, '--name', 'branch-ref', '--json'));
  const detachedWorktree = path.join(fixture.base, 'detached-ref-worktree');
  addLinkedWorktree(fixture.main, detachedWorktree, 'feature/detached-ref');
  runGit(detachedWorktree, 'checkout', '-q', '--detach');
  success(runCli(fixture.main, 'adopt', detachedWorktree, '--name', 'detached-ref', '--json'));

  const branchStatePath = statePath(fixture, 'branch-ref');
  const branchState = JSON.parse(readFileSync(branchStatePath, 'utf8')) as WorkspaceState;
  branchState.repos[0].ref = 'feature/other';
  writeFileSync(branchStatePath, JSON.stringify(branchState), 'utf8');
  failure(runCli(fixture.main, 'status', 'branch-ref', '--json'), 'invalid_state');

  const detachedStatePath = statePath(fixture, 'detached-ref');
  const detachedState = JSON.parse(readFileSync(detachedStatePath, 'utf8')) as WorkspaceState;
  detachedState.repos[0].ref = 'deadbeef';
  writeFileSync(detachedStatePath, JSON.stringify(detachedState), 'utf8');
  failure(runCli(fixture.main, 'status', 'detached-ref', '--json'), 'invalid_state');
});

test('create maintains an ignored primary symlink view and registry entry', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const primary = path.join(fixture.workspaceRoot, 'auth', 'main');
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  assertPrimaryView(primary, workspaceDirectory);
  let registry = readTestRegistry();
  assert.equal(registry.workspaces.length, 1);
  assert.equal(registry.workspaces[0].task, 'auth');
  assert.equal(registry.workspaces[0].path, realpathSync(workspaceDirectory));
  assert.equal(registry.workspaces[0].mainRepoRoot, realpathSync(fixture.main));

  success(runCli(fixture.main, 'clone', 'auth', 'api', '--json'));
  assert.equal(existsSync(path.join(primaryViewPath(primary), 'repos', 'api', 'README.md')), true);
  assert.equal(runGit(path.join(primaryViewPath(primary), 'repos', 'api'), 'branch', '--show-current'), 'ws/auth/api');
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  registry = readTestRegistry();
  assert.equal(registry.workspaces.length, 1);
  assertPrimaryView(primary, workspaceDirectory);
});

test('adopt primary view exposes clones and canonical data survives primary deletion', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  const primary = path.join(fixture.base, 'view-worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/view');
  success(runCli(fixture.main, 'adopt', primary, '--name', 'auth', '--json'));
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  assertPrimaryView(primary, workspaceDirectory);
  assert.equal(readTestRegistry().workspaces.length, 1);

  success(runCli(fixture.main, 'clone', 'auth', 'api', '--json'));
  assert.equal(existsSync(path.join(primaryViewPath(primary), 'repos', 'api', 'README.md')), true);
  rmSync(primary, { recursive: true, force: true });
  assert.equal(existsSync(primaryViewPath(primary)), false);
  assert.equal(existsSync(path.join(workspaceDirectory, 'repos', 'api', 'README.md')), true);
  assert.equal(existsSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')), true);
});

test('primary view rejects unmanaged directories symlink views and wrong targets', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const primary = path.join(fixture.base, 'conflict-worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/conflict');
  const userView = primaryViewPath(primary);
  mkdirSync(userView);
  writeFileSync(path.join(userView, 'keep.txt'), 'user data\n', 'utf8');
  failure(runCli(fixture.main, 'adopt', primary, '--name', 'auth', '--json'), 'invalid_state');
  assert.equal(readFileSync(path.join(userView, 'keep.txt'), 'utf8'), 'user data\n');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth')), false);
  rmSync(userView, { recursive: true, force: true });

  success(runCli(fixture.main, 'adopt', primary, '--name', 'auth', '--json'));
  const wrongTarget = path.join(fixture.base, 'wrong-target');
  mkdirSync(wrongTarget);
  rmSync(path.join(userView, 'repos'), { recursive: true, force: true });
  symlinkSync(wrongTarget, path.join(userView, 'repos'), 'dir');
  failure(runCli(fixture.main, 'adopt', primary, '--name', 'auth', '--json'), 'invalid_state');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth')), true);
  rmSync(path.join(userView, 'repos'), { recursive: true, force: true });
  symlinkSync(path.join(fixture.workspaceRoot, 'auth', 'repos'), path.join(userView, 'repos'), 'dir');

  rmSync(userView, { recursive: true, force: true });
  symlinkSync(wrongTarget, userView, 'dir');
  failure(runCli(fixture.main, 'adopt', primary, '--name', 'auth', '--json'), 'invalid_state');
});

test('list works outside Git across repositories and workspace roots without duplicates', (t) => {
  const fixture = createFixture(t);
  const nonGit = path.join(fixture.base, 'not a repo');
  mkdirSync(nonGit);
  assert.deepEqual(success<ListData>(runCli(nonGit, 'list', '--json')).workspaces, []);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));

  const secondMain = path.join(fixture.base, 'second main');
  initRepo(secondMain);
  success(runCli(secondMain, 'init', '--json'));
  const secondManifestPath = path.join(secondMain, 'simple-workspace.json');
  const secondManifest = JSON.parse(readFileSync(secondManifestPath, 'utf8')) as { workspaceRoot: string };
  secondManifest.workspaceRoot = path.join(fixture.base, 'other workspaces');
  writeFileSync(secondManifestPath, JSON.stringify(secondManifest), 'utf8');
  success(runCli(secondMain, 'create', 'beta', '--json'));

  const listed = success<ListData>(runCli(nonGit, 'list', '--json'));
  assert.deepEqual(
    listed.workspaces.map((entry) => entry.task),
    ['auth', 'beta'],
  );
  assert.equal(listed.workspaces[0].mode, 'create');
  assert.equal(listed.workspaces[0].status, 'created');
  assert.equal(listed.workspaces[0].stale, false);
  assert.equal(listed.workspaces[0].primaryPath, path.join(realpathSync(fixture.workspaceRoot), 'auth', 'main'));
  assert.equal(
    listed.workspaces[1].primaryPath,
    path.join(realpathSync(path.join(fixture.base, 'other workspaces')), 'beta', 'main'),
  );
  assert.equal(new Set(listed.workspaces.map((entry) => entry.id)).size, 2);
  assert.equal(readTestRegistry().workspaces.length, 2);
  const text = runCli(nonGit, 'list');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /auth\tcreate\tcreated/);
  assert.match(text.stdout, /beta\tcreate\tcreated/);
});

test('list marks missing and corrupt sidecars stale without blocking valid entries', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  for (const task of ['missing', 'corrupt', 'valid']) success(runCli(fixture.main, 'create', task, '--json'));
  rmSync(statePath(fixture, 'missing'));
  writeFileSync(statePath(fixture, 'corrupt'), '{broken', 'utf8');
  const nonGit = path.join(fixture.base, 'list cwd');
  mkdirSync(nonGit);
  const listed = success<ListData>(runCli(nonGit, 'list', '--json'));
  assert.deepEqual(
    listed.workspaces.map((entry) => entry.task),
    ['corrupt', 'missing', 'valid'],
  );
  for (const task of ['corrupt', 'missing']) {
    const entry = listed.workspaces.find((candidate) => candidate.task === task);
    assert.ok(entry !== undefined);
    assert.equal(entry.stale, true);
    assert.equal(entry.mode, null);
    assert.equal(entry.status, null);
    assert.equal(entry.primaryPath, null);
    assert.equal(entry.updatedAt, null);
    assert.equal(entry.error?.code, 'invalid_state');
  }
  assert.equal(listed.workspaces.find((entry) => entry.task === 'valid')?.stale, false);
});

test('list does not inspect repository paths or require Git access', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  success(runCli(fixture.main, 'clone', 'auth', 'api', '--json'));
  const repos = path.join(fixture.workspaceRoot, 'auth', 'repos');
  chmodSync(repos, 0);
  try {
    const nonGit = path.join(fixture.base, 'list without repo access');
    mkdirSync(nonGit);
    const listed = success<ListData>(runCli(nonGit, 'list', '--json'));
    assert.equal(listed.workspaces.length, 1);
    assert.equal(listed.workspaces[0].stale, false);
    assert.equal(listed.workspaces[0].status, 'created');
  } finally {
    chmodSync(repos, 0o755);
  }
});

test('list surfaces a corrupt registry as a top-level invalid_state error', (t) => {
  const fixture = createFixture(t);
  writeFileSync(path.join(TEST_HOME, 'registry.json'), '{broken', 'utf8');
  failure(runCli(fixture.base, 'list', '--json'), 'invalid_state');
});

test('list marks registry and sidecar task identity mismatches stale', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const registry = readTestRegistry();
  registry.workspaces[0].task = 'other';
  registry.workspaces[0].id = registryId(registry.workspaces[0].mainRepoRoot, 'other');
  writeFileSync(path.join(TEST_HOME, 'registry.json'), JSON.stringify(registry), 'utf8');

  const listed = success<ListData>(runCli(fixture.base, 'list', '--json'));
  assert.equal(listed.workspaces.length, 1);
  assert.equal(listed.workspaces[0].task, 'other');
  assert.equal(listed.workspaces[0].stale, true);
  assert.equal(listed.workspaces[0].error?.code, 'invalid_state');
  assert.equal(listed.workspaces[0].mode, null);
  assert.equal(listed.workspaces[0].status, null);
});

test('registry write failure rolls back new create and adopt including the adopt primary view', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const registryHome = path.join(fixture.base, 'registry-home-file');
  writeFileSync(registryHome, 'not a directory\n', 'utf8');
  const env: NodeJS.ProcessEnv = { ...TEST_ENV, SIMPLE_WORKSPACE_HOME: registryHome };

  failure(runCliWithEnv(fixture.main, env, 'create', 'auth', '--json'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth')), false);
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/auth/main'), '');

  const primary = path.join(fixture.base, 'registry-failure-worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/registry-failure');
  failure(runCliWithEnv(fixture.main, env, 'adopt', primary, '--name', 'adopted', '--json'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'adopted')), false);
  assert.equal(existsSync(primaryViewPath(primary)), false);
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('idempotent registration failure preserves an existing workspace and primary view', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  const primary = path.join(fixture.workspaceRoot, 'auth', 'main');
  const registryHome = path.join(fixture.base, 'bad-registry-home');
  writeFileSync(registryHome, 'not a directory\n', 'utf8');
  const env: NodeJS.ProcessEnv = { ...TEST_ENV, SIMPLE_WORKSPACE_HOME: registryHome };
  failure(runCliWithEnv(fixture.main, env, 'create', 'auth', '--json'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth', '.simple-workspace', 'state.json')), true);
  assertPrimaryView(primary, path.join(fixture.workspaceRoot, 'auth'));
  assert.equal(readTestRegistry().workspaces.length, 1);

  const adoptedPrimary = path.join(fixture.base, 'existing-adopt-worktree');
  addLinkedWorktree(fixture.main, adoptedPrimary, 'feature/existing-adopt');
  success(runCli(fixture.main, 'adopt', adoptedPrimary, '--name', 'adopted', '--json'));
  failure(runCliWithEnv(fixture.main, env, 'adopt', adoptedPrimary, '--name', 'adopted', '--json'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'adopted', '.simple-workspace', 'state.json')), true);
  assertPrimaryView(adoptedPrimary, path.join(fixture.workspaceRoot, 'adopted'));
  assert.equal(readTestRegistry().workspaces.length, 2);
});

test('adopt registry rollback removes only links added to an existing managed view', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  const primary = path.join(fixture.base, 'partial-view-worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/partial-view');
  const view = primaryViewPath(primary);
  mkdirSync(view);
  writeFileSync(path.join(view, '.gitignore'), '*\n', 'utf8');
  writeFileSync(path.join(view, 'managed-by-simple-workspace'), 'simple-workspace primary view v1\n', 'utf8');
  const registryHome = path.join(fixture.base, 'partial-view-registry-file');
  writeFileSync(registryHome, 'not a directory\n', 'utf8');
  const env: NodeJS.ProcessEnv = { ...TEST_ENV, SIMPLE_WORKSPACE_HOME: registryHome };

  failure(runCliWithEnv(fixture.main, env, 'adopt', primary, '--name', 'auth', '--json'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth')), false);
  assert.deepEqual(readdirSync(view).sort(), ['.gitignore', 'managed-by-simple-workspace']);
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('primary view cleanup preserves preexisting links and refuses unmarked directories', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'sw view cleanup '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const primary = path.join(base, 'primary');
  const workspace = path.join(base, 'workspace');
  mkdirSync(path.join(workspace, 'repos'), { recursive: true });
  mkdirSync(path.join(workspace, '.simple-workspace'), { recursive: true });
  writeFileSync(path.join(workspace, '.simple-workspace', 'state.json'), '{}\n', 'utf8');
  const view = primaryViewPath(primary);
  mkdirSync(view, { recursive: true });
  writeFileSync(path.join(view, '.gitignore'), '*\n', 'utf8');
  writeFileSync(path.join(view, 'managed-by-simple-workspace'), 'simple-workspace primary view v1\n', 'utf8');
  symlinkSync(path.join(workspace, 'repos'), path.join(view, 'repos'), 'dir');

  const result = ensurePrimaryView(primary, workspace);
  assert.equal(result.created, false);
  assert.equal(lstatSync(path.join(view, 'state.json')).isSymbolicLink(), true);
  result.cleanup();
  assert.deepEqual(readdirSync(view).sort(), ['.gitignore', 'managed-by-simple-workspace', 'repos']);
  assert.equal(lstatSync(path.join(view, 'repos')).isSymbolicLink(), true);

  const unmanagedPrimary = path.join(base, 'unmanaged-primary');
  const unmanagedView = primaryViewPath(unmanagedPrimary);
  mkdirSync(unmanagedView, { recursive: true });
  writeFileSync(path.join(unmanagedView, 'keep.txt'), 'keep\n', 'utf8');
  assert.throws(() => removePrimaryView(unmanagedPrimary, workspace), /not managed by simple-workspace/);
  assert.equal(readFileSync(path.join(unmanagedView, 'keep.txt'), 'utf8'), 'keep\n');
});
