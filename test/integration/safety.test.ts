import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { main } from '../../src/cli.ts';
import { SwError } from '../../src/errors.ts';
import { getWorktreeRecords } from '../../src/git.ts';
import { addRepoToManifest, getManifestPath, initManifest, writeManifest } from '../../src/manifest.ts';
import type { Manifest, RepoDefinition, WorkspaceState, WorkspaceStatusEntry } from '../../src/types.ts';
import {
  adoptWorkspace,
  cloneRepoIntoWorkspace,
  createWorkspace,
  getStatus,
  readWorkspaceState,
  transitionWorkspace,
} from '../../src/workspace.ts';
import { createGitFixture, runGit, useTestEnvironment, type GitFixture } from './helpers.ts';

function manifestFor(
  fixture: GitFixture,
  workspaceRoot = path.relative(fixture.main, fixture.workspaceRoot),
  repos: RepoDefinition[] = [],
): Manifest {
  return { version: 1, workspaceRoot, repos };
}

function statePath(workspaceRoot: string, task: string): string {
  return path.join(workspaceRoot, task, '.simple-workspace', 'state.json');
}

function readState(workspaceRoot: string, task: string): WorkspaceState {
  return readWorkspaceState(path.join(workspaceRoot, task));
}

function statusEntry(mainRepoRoot: string, manifest: Manifest, task: string): WorkspaceStatusEntry {
  const data = getStatus(mainRepoRoot, manifest, task);
  assert.equal(data.workspaces.length, 1);
  return data.workspaces[0];
}

function repoNamed(workspace: WorkspaceStatusEntry, name = 'main') {
  const repo = workspace.repos.find((entry) => entry.name === name);
  assert.ok(repo !== undefined, `missing repository status: ${name}`);
  return repo;
}

function expectCode(action: () => unknown, code: SwError['code']): void {
  assert.throws(action, (error) => error instanceof SwError && error.code === code);
}

function addLinkedWorktree(repo: string, worktree: string, branch: string): void {
  runGit(repo, 'worktree', 'add', '-b', branch, worktree, 'HEAD');
}

function runMain(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  let stdout = '';
  let stderr = '';
  const capture = (write: (chunk: string) => void): NodeJS.WriteStream =>
    ({
      write(chunk: string | Uint8Array): boolean {
        write(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      },
    }) as NodeJS.WriteStream;
  const status = main(
    args,
    cwd,
    capture((chunk) => {
      stdout += chunk;
    }),
    capture((chunk) => {
      stderr += chunk;
    }),
  );
  return { status, stdout, stderr };
}

function assertBranchAbsent(repo: string, branch: string): void {
  assert.equal(runGit(repo, 'branch', '--list', branch), '');
}

function skipWhenPermissionsAreNotEnforced(t: test.TestContext): boolean {
  if (process.platform !== 'win32' && process.getuid?.() !== 0) return false;
  t.skip('permission denial requires a non-root POSIX user');
  return true;
}

test('adopt rejects the main worktree', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);

  expectCode(() => adoptWorkspace(fixture.main, manifest, fixture.main, 'main-task'), 'invalid_state');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'main-task')), false);
});

test('adopt rejects an ordinary directory', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const plain = path.join(fixture.base, 'plain');
  mkdirSync(plain);

  expectCode(() => adoptWorkspace(fixture.main, manifestFor(fixture), plain, 'plain-task'), 'invalid_state');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'plain-task')), false);
});

test('adopt rejects a prunable worktree registration', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const worktree = path.join(fixture.base, 'prunable-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/prunable');
  rmSync(worktree, { recursive: true, force: true });
  assert.equal(
    getWorktreeRecords(fixture.main).some((record) => record.prunable),
    true,
  );

  expectCode(() => adoptWorkspace(fixture.main, manifestFor(fixture), worktree, 'prunable-task'), 'invalid_state');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'prunable-task')), false);
});

test('create and adopt reject task mode conflicts in both directions', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  createWorkspace(fixture.main, fixture.main, manifest, 'shared');
  const worktree = path.join(fixture.base, 'shared-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/shared');

  expectCode(() => adoptWorkspace(fixture.main, manifest, worktree, 'shared'), 'invalid_state');
  assert.equal(adoptWorkspace(fixture.main, manifest, worktree, 'adopted').adopted, true);
  expectCode(() => createWorkspace(fixture.main, fixture.main, manifest, 'adopted'), 'invalid_state');
});

test('status reports a dangling adopted primary symlink as missing', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  const worktree = path.join(fixture.base, 'dangling-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/dangling');
  adoptWorkspace(fixture.main, manifest, worktree, 'dangling');

  rmSync(worktree, { recursive: true, force: true });
  symlinkSync(path.join(fixture.base, 'missing-target'), worktree, 'dir');
  const primary = repoNamed(statusEntry(fixture.main, manifest, 'dangling'));
  assert.equal(primary.exists, false);
  assert.equal(primary.branch, null);
  assert.equal(primary.commit, null);
});

test('adopt defaults the task name to the worktree directory basename', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const worktree = path.join(fixture.base, 'default-task');
  addLinkedWorktree(fixture.main, worktree, 'feature/default-task');

  const adopted = adoptWorkspace(fixture.main, manifestFor(fixture), worktree);
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.workspace.task, 'default-task');
  assert.equal(readState(fixture.workspaceRoot, 'default-task').mode, 'adopt');
});

test('status reports untracked files even when status.showUntrackedFiles is no', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  createWorkspace(fixture.main, fixture.main, manifest, 'untracked');
  const primary = path.join(fixture.workspaceRoot, 'untracked', 'main');
  runGit(primary, 'config', 'status.showUntrackedFiles', 'no');
  writeFileSync(path.join(primary, 'untracked.txt'), 'untracked\n', 'utf8');

  assert.equal(repoNamed(statusEntry(fixture.main, manifest, 'untracked')).dirty, true);
});

test('status maps an unreadable Git index to io_error', (t) => {
  if (skipWhenPermissionsAreNotEnforced(t)) return;
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  createWorkspace(fixture.main, fixture.main, manifest, 'index-permission');
  const primary = path.join(fixture.workspaceRoot, 'index-permission', 'main');
  const indexPath = path.resolve(primary, runGit(primary, 'rev-parse', '--git-path', 'index'));
  const originalMode = statSync(indexPath).mode & 0o777;
  chmodSync(indexPath, 0);
  try {
    expectCode(() => getStatus(fixture.main, manifest, 'index-permission'), 'io_error');
  } finally {
    chmodSync(indexPath, originalMode);
  }
});

test('clone succeeds when the remote default branch matches the target branch', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  runGit(fixture.api, 'checkout', '-q', '-b', 'ws/collision/api');
  initManifest(fixture.main);
  const manifest = manifestFor(fixture, path.relative(fixture.main, fixture.workspaceRoot), [
    { name: 'api', url: path.relative(fixture.main, fixture.api) },
  ]);
  writeManifest(fixture.main, manifest);
  createWorkspace(fixture.main, fixture.main, manifest, 'collision');

  const cloned = cloneRepoIntoWorkspace(fixture.main, manifest, 'collision', 'api');
  assert.equal(cloned.cloned, true);
  assert.equal(
    readState(fixture.workspaceRoot, 'collision').repos.find((repo) => repo.name === 'api')?.ref,
    'ws/collision/api',
  );
  assert.equal(
    runGit(path.join(fixture.workspaceRoot, 'collision', 'repos', 'api'), 'branch', '--show-current'),
    'ws/collision/api',
  );
});

test('workspaceRoot symlinks resolve to one canonical external path', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const realRoot = path.join(fixture.base, 'real workspaces');
  const linkedRoot = path.join(fixture.base, 'linked workspaces');
  mkdirSync(realRoot);
  symlinkSync(realRoot, linkedRoot, 'dir');
  const manifest = manifestFor(fixture, linkedRoot);
  writeManifest(fixture.main, manifest);

  createWorkspace(fixture.main, fixture.main, manifest, 'canonical');
  const workspace = statusEntry(fixture.main, manifest, 'canonical');
  assert.equal(workspace.path, path.join(realpathSync(realRoot), 'canonical'));
  assert.equal(existsSync(path.join(linkedRoot, 'canonical')), true);
});

test('adopt resolves linked worktree subdirectories and rejects main worktree subdirectories', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  const worktree = path.join(fixture.base, 'nested-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/nested');
  const nested = path.join(worktree, 'nested', 'directory');
  mkdirSync(nested, { recursive: true });

  assert.equal(adoptWorkspace(fixture.main, manifest, nested, 'nested-task').adopted, true);
  assert.equal(readState(fixture.workspaceRoot, 'nested-task').repos[0].path, realpathSync(worktree));

  const mainNested = path.join(fixture.main, 'nested');
  mkdirSync(mainNested);
  expectCode(() => adoptWorkspace(fixture.main, manifest, mainNested, 'main-nested'), 'invalid_state');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'main-nested')), false);
});

test('CLI adopt resolves nested cwd and defaults the task from the target basename', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const nestedWorktree = path.join(fixture.base, 'nested-cli-worktree');
  addLinkedWorktree(fixture.main, nestedWorktree, 'feature/nested-cli');
  const nestedCwd = path.join(nestedWorktree, 'nested', 'directory');
  mkdirSync(nestedCwd, { recursive: true });

  const fromCwd = runMain(nestedCwd, ['--json', 'adopt', '--name', 'cwd-task']);
  assert.equal(fromCwd.status, 0, fromCwd.stderr);
  const cwdEnvelope = JSON.parse(fromCwd.stdout) as {
    ok: boolean;
    data: { workspace: WorkspaceStatusEntry; adopted: boolean };
  };
  assert.equal(cwdEnvelope.ok, true);
  assert.equal(cwdEnvelope.data.adopted, true);
  assert.equal(cwdEnvelope.data.workspace.task, 'cwd-task');
  assert.equal(readState(fixture.workspaceRoot, 'cwd-task').repos[0].path, realpathSync(nestedWorktree));

  const defaultTaskWorktree = path.join(fixture.base, 'default-cli-task');
  addLinkedWorktree(fixture.main, defaultTaskWorktree, 'feature/default-cli');
  const fromPath = runMain(fixture.main, ['--json', 'adopt', defaultTaskWorktree]);
  assert.equal(fromPath.status, 0, fromPath.stderr);
  const pathEnvelope = JSON.parse(fromPath.stdout) as {
    ok: boolean;
    data: { workspace: WorkspaceStatusEntry; adopted: boolean };
  };
  assert.equal(pathEnvelope.ok, true);
  assert.equal(pathEnvelope.data.adopted, true);
  assert.equal(pathEnvelope.data.workspace.task, 'default-cli-task');
});

test('adopt rejects workspaceRoot inside the adopted primary without dirtying it', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const worktree = path.join(fixture.base, 'unsafe-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/unsafe');
  const unsafeRoot = path.join(worktree, '.simple-workspaces');
  const manifest = manifestFor(fixture, unsafeRoot);
  writeManifest(fixture.main, manifest);
  const before = runGit(worktree, 'status', '--porcelain', '--untracked-files=all');

  expectCode(() => adoptWorkspace(fixture.main, manifest, worktree, 'unsafe'), 'invalid_state');
  assert.equal(runGit(worktree, 'status', '--porcelain', '--untracked-files=all'), before);
  assert.equal(existsSync(unsafeRoot), false);
});

test('adopt rejects a workspaceRoot that contains the adopted primary', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const container = path.join(fixture.base, 'container');
  const worktree = path.join(container, 'contained-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/contained');
  const manifest = manifestFor(fixture, container);
  writeManifest(fixture.main, manifest);
  const before = runGit(worktree, 'status', '--porcelain', '--untracked-files=all');

  expectCode(() => adoptWorkspace(fixture.main, manifest, worktree, 'contained'), 'invalid_state');
  assert.equal(runGit(worktree, 'status', '--porcelain', '--untracked-files=all'), before);
  assert.equal(existsSync(path.join(container, 'contained')), false);
});

test('manifest commands consistently reject a workspaceRoot containing the main repo', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  writeFileSync(
    getManifestPath(fixture.main),
    `${JSON.stringify({ version: 1, workspaceRoot: '..', repos: [] }, null, 2)}\n`,
    'utf8',
  );

  expectCode(() => initManifest(fixture.main), 'invalid_manifest');
  expectCode(
    () => addRepoToManifest(fixture.main, 'api', path.relative(fixture.main, fixture.api)),
    'invalid_manifest',
  );
  expectCode(() => createWorkspace(fixture.main, fixture.main, manifestFor(fixture, '..'), 'auth'), 'invalid_manifest');
  expectCode(() => getStatus(fixture.main, manifestFor(fixture, '..')), 'invalid_manifest');
  assertBranchAbsent(fixture.main, 'ws/auth/main');
});

test('done and cancel succeed when the dependency parent directory is inaccessible', (t) => {
  if (skipWhenPermissionsAreNotEnforced(t)) return;
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture, path.relative(fixture.main, fixture.workspaceRoot), [
    { name: 'api', url: path.relative(fixture.main, fixture.api) },
  ]);
  writeManifest(fixture.main, manifest);
  for (const task of ['done-task', 'cancel-task']) {
    createWorkspace(fixture.main, fixture.main, manifest, task);
    cloneRepoIntoWorkspace(fixture.main, manifest, task, 'api');
    transitionWorkspace(fixture.main, manifest, task, 'active');
  }

  for (const [task, target] of [
    ['done-task', 'done'],
    ['cancel-task', 'canceled'],
  ] as const) {
    const repos = path.join(fixture.workspaceRoot, task, 'repos');
    const originalMode = statSync(repos).mode & 0o777;
    chmodSync(repos, 0);
    try {
      const summary = transitionWorkspace(fixture.main, manifest, task, target);
      assert.equal(summary.status, target);
      assert.equal(Object.hasOwn(summary, 'repos'), false);
    } finally {
      chmodSync(repos, originalMode);
    }
  }
});

test('ordinary files in workspaceRoot do not block status or adopt', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  mkdirSync(fixture.workspaceRoot, { recursive: true });
  writeFileSync(path.join(fixture.workspaceRoot, 'README.md'), 'not a workspace\n', 'utf8');
  assert.deepEqual(getStatus(fixture.main, manifest).workspaces, []);

  const worktree = path.join(fixture.base, 'file-root-worktree');
  addLinkedWorktree(fixture.main, worktree, 'feature/file-root');
  assert.equal(adoptWorkspace(fixture.main, manifest, worktree, 'file-root').adopted, true);
  assert.equal(getStatus(fixture.main, manifest).workspaces.length, 1);
});

test('create rejects existing branches and ordinary workspace directories without replacing them', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  runGit(fixture.main, 'branch', 'ws/blocked/main');

  expectCode(() => createWorkspace(fixture.main, fixture.main, manifest, 'blocked'), 'branch_exists');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'blocked')), false);
  assert.equal(runGit(fixture.main, 'branch', '--list', 'ws/blocked/main'), 'ws/blocked/main');

  const occupied = path.join(fixture.workspaceRoot, 'occupied');
  mkdirSync(occupied, { recursive: true });
  const marker = path.join(occupied, 'keep.txt');
  writeFileSync(marker, 'keep\n', 'utf8');
  expectCode(() => createWorkspace(fixture.main, fixture.main, manifest, 'occupied'), 'invalid_state');
  assert.equal(readFileSync(marker, 'utf8'), 'keep\n');
  assertBranchAbsent(fixture.main, 'ws/occupied/main');
});

test('readWorkspaceState and getStatus map an unreadable state file to io_error', (t) => {
  if (skipWhenPermissionsAreNotEnforced(t)) return;
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  createWorkspace(fixture.main, fixture.main, manifest, 'state-permission');
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'state-permission');
  const file = statePath(fixture.workspaceRoot, 'state-permission');
  const originalMode = statSync(file).mode & 0o777;
  chmodSync(file, 0);
  try {
    expectCode(() => readWorkspaceState(workspaceDirectory), 'io_error');
    expectCode(() => getStatus(fixture.main, manifest, 'state-permission'), 'io_error');
  } finally {
    chmodSync(file, originalMode);
  }
});

test('getStatus maps an inaccessible repository directory to io_error', (t) => {
  if (skipWhenPermissionsAreNotEnforced(t)) return;
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  initManifest(fixture.main);
  const manifest = manifestFor(fixture);
  createWorkspace(fixture.main, fixture.main, manifest, 'repo-permission');
  const primary = path.join(fixture.workspaceRoot, 'repo-permission', 'main');
  const originalMode = statSync(primary).mode & 0o777;
  chmodSync(primary, 0);
  try {
    expectCode(() => getStatus(fixture.main, manifest, 'repo-permission'), 'io_error');
  } finally {
    chmodSync(primary, originalMode);
  }
});
