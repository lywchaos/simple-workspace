import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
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

function runCli(cwd: string, ...args: string[]): CliResult {
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    env: TEST_ENV,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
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

interface TestRegistry {
  version: number;
  workspaces: Array<{ id: string; task: string; path: string; mainRepoRoot: string }>;
}

function readTestRegistry(): TestRegistry {
  return JSON.parse(readFileSync(path.join(TEST_HOME, 'registry.json'), 'utf8')) as {
    version: number;
    workspaces: Array<{ id: string; task: string; path: string; mainRepoRoot: string }>;
  };
}

function addLinkedWorktree(repo: string, worktree: string, branch: string): void {
  runGit(repo, 'worktree', 'add', '-b', branch, worktree, 'HEAD');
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
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  const mainPath = path.join(workspaceDirectory, 'main');
  const apiPath = path.join(workspaceDirectory, 'repos', 'api');
  assertPrimaryView(mainPath, workspaceDirectory);

  const repeatedCreate = success<{ workspace: WorkspaceStatusEntry; created: boolean }>(
    runCli(fixture.main, '--json', 'create', 'auth', '--base', 'HEAD'),
  );
  assert.equal(repeatedCreate.created, false);
  assert.equal(repeatedCreate.workspace.status, 'created');
  let registry = readTestRegistry();
  assert.equal(registry.workspaces.length, 1);
  assert.equal(registry.workspaces[0].task, 'auth');
  assert.equal(registry.workspaces[0].path, realpathSync(workspaceDirectory));
  assert.equal(registry.workspaces[0].mainRepoRoot, realpathSync(fixture.main));

  const adminDirectory = runGit(mainPath, 'rev-parse', '--absolute-git-dir');
  writeFileSync(path.join(adminDirectory, 'gitdir'), '/missing/worktree/.git\n', 'utf8');
  assert.match(runGit(fixture.main, 'worktree', 'list', '--porcelain'), /prunable/);
  const repaired = success<{ workspace: WorkspaceStatusEntry; created: boolean }>(
    runCli(fixture.main, 'create', 'auth', '--json'),
  );
  assert.equal(repaired.created, false);
  assert.doesNotMatch(runGit(fixture.main, 'worktree', 'list', '--porcelain'), /prunable/);
  assert.equal(repoNamed(repaired.workspace, 'main').exists, true);
  assertPrimaryView(mainPath, workspaceDirectory);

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
  assert.equal(existsSync(path.join(primaryViewPath(mainPath), 'repos', 'api', 'README.md')), true);
  assert.equal(runGit(path.join(primaryViewPath(mainPath), 'repos', 'api'), 'branch', '--show-current'), 'ws/auth/api');
  success(runCli(fixture.main, 'create', 'auth', '--json'));
  registry = readTestRegistry();
  assert.equal(registry.workspaces.length, 1);
  assertPrimaryView(mainPath, workspaceDirectory);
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
  assertPrimaryView(worktree, path.join(fixture.workspaceRoot, 'auth'));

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
  assert.equal(existsSync(path.join(primaryViewPath(worktree), 'repos', 'api', 'README.md')), true);
  assert.equal(success<StatusData>(runCli(worktree, 'status', 'auth', '--json')).workspaces[0].task, 'auth');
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

test('adopted primary loss is observable while done and cancel remain Git-independent', (t) => {
  const fixture = createFixture(t);
  success(runCli(fixture.main, 'init', '--json'));
  success(runCli(fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  const doneWorktree = path.join(fixture.base, 'done-worktree');
  addLinkedWorktree(fixture.main, doneWorktree, 'feature/done');
  success(runCli(fixture.main, 'adopt', doneWorktree, '--name', 'done-task', '--json'));
  success(runCli(fixture.main, 'start', 'done-task', '--json'));
  success(runCli(fixture.main, 'clone', 'done-task', 'api', '--json'));
  rmSync(doneWorktree, { recursive: true, force: true });
  assert.equal(repoNamed(statusEntry(fixture, 'done-task'), 'main').exists, false);
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'done-task');
  assert.equal(existsSync(path.join(workspaceDirectory, 'repos', 'api', 'README.md')), true);
  assert.equal(existsSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')), true);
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
