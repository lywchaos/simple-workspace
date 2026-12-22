import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import { branchExists, getWorktreeRecords } from '../../src/git.ts';
import { readRegistry } from '../../src/registry.ts';
import type { Manifest, RepoDefinition, WorkspaceState } from '../../src/types.ts';
import { adoptWorkspace, cloneRepoIntoWorkspace, createWorkspace, readWorkspaceState } from '../../src/workspace.ts';
import { commitFile, createGitFixture, runGit, useTestEnvironment, type GitFixture } from './helpers.ts';

function manifestFor(fixture: GitFixture, repos: RepoDefinition[] = []): Manifest {
  return {
    version: 1,
    workspaceRoot: path.relative(fixture.main, fixture.workspaceRoot),
    repos,
  };
}

function statePath(fixture: GitFixture, task: string): string {
  return path.join(fixture.workspaceRoot, task, '.simple-workspace', 'state.json');
}

function readState(fixture: GitFixture, task: string): WorkspaceState {
  return readWorkspaceState(path.join(fixture.workspaceRoot, task));
}

function temporaryEntries(directory: string, prefix: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((name) => name.startsWith(prefix));
}

function expectSwError(action: () => unknown, code: SwError['code']): SwError {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof SwError, `expected SwError ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code);
  return caught;
}

function addLinkedWorktree(repo: string, worktree: string, branch: string): void {
  runGit(repo, 'worktree', 'add', '-b', branch, worktree, 'HEAD');
}

function assertPrimaryView(primary: string, workspaceDirectory: string): void {
  const view = path.join(primary, '.simple-workspace');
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

test('create builds a clean worktree and primary view, then retries idempotently', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const expectedHead = runGit(fixture.main, 'rev-parse', 'HEAD');
  writeFileSync(path.join(fixture.main, 'local-only.txt'), 'not committed\n', 'utf8');
  writeFileSync(path.join(fixture.main, 'README.md'), 'dirty main\n', 'utf8');

  const created = createWorkspace(fixture.main, fixture.main, manifest, 'auth');
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  const primary = path.join(workspaceDirectory, 'main');
  assert.equal(created.created, true);
  assert.equal(created.workspace.status, 'created');
  assert.equal(created.workspace.repos.length, 1);
  assert.equal(created.workspace.repos[0].branch, 'ws/auth/main');
  assert.equal(runGit(primary, 'rev-parse', 'HEAD'), expectedHead);
  assert.equal(existsSync(path.join(primary, 'local-only.txt')), false);
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
  assertPrimaryView(primary, workspaceDirectory);

  const state = readState(fixture, 'auth');
  assert.equal(state.mode, 'create');
  assert.equal(state.repos[0].path, 'main');
  assert.equal(state.repos[0].ref, 'HEAD');
  assert.deepEqual(state.history, [{ from: null, to: 'created', at: state.createdAt }]);
  const registry = readRegistry({ SIMPLE_WORKSPACE_HOME: environment.registryHome });
  assert.equal(registry.workspaces.length, 1);
  assert.equal(registry.workspaces[0].task, 'auth');
  assert.equal(registry.workspaces[0].path, realpathSync(workspaceDirectory));

  const stateBeforeRetry = readFileSync(statePath(fixture, 'auth'), 'utf8');
  const retried = createWorkspace(fixture.main, fixture.main, manifest, 'auth', 'missing-ref');
  assert.equal(retried.created, false);
  assert.equal(runGit(primary, 'rev-parse', 'HEAD'), expectedHead);
  assert.equal(readFileSync(statePath(fixture, 'auth'), 'utf8'), stateBeforeRetry);
  assert.equal(readRegistry({ SIMPLE_WORKSPACE_HOME: environment.registryHome }).workspaces.length, 1);
  assert.equal(getWorktreeRecords(fixture.main).filter((record) => record.path === primary).length, 1);
});

test('create resolves explicit and invocation-worktree bases and keeps them on retry', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const firstCommit = runGit(fixture.main, 'rev-parse', 'HEAD');
  runGit(fixture.main, 'tag', 'v1');
  commitFile(fixture.main, 'second.txt', 'second\n', 'test: second');

  const linked = path.join(fixture.base, 'base worktree');
  addLinkedWorktree(fixture.main, linked, 'feature/base');
  commitFile(linked, 'linked.txt', 'linked\n', 'test: linked');
  const linkedHead = runGit(linked, 'rev-parse', 'HEAD');
  assert.notEqual(linkedHead, runGit(fixture.main, 'rev-parse', 'HEAD'));

  createWorkspace(fixture.main, linked, manifest, 'from-linked');
  const linkedPrimary = path.join(fixture.workspaceRoot, 'from-linked', 'main');
  assert.equal(runGit(linkedPrimary, 'rev-parse', 'HEAD'), linkedHead);
  assert.equal(existsSync(path.join(linkedPrimary, 'linked.txt')), true);

  createWorkspace(fixture.main, fixture.main, manifest, 'from-tag', 'v1');
  const taggedPrimary = path.join(fixture.workspaceRoot, 'from-tag', 'main');
  assert.equal(runGit(taggedPrimary, 'rev-parse', 'HEAD'), firstCommit);
  assert.equal(existsSync(path.join(taggedPrimary, 'second.txt')), false);
  assert.equal(readState(fixture, 'from-tag').repos[0].ref, 'v1');

  const retried = createWorkspace(fixture.main, fixture.main, manifest, 'from-tag', 'main');
  assert.equal(retried.created, false);
  assert.equal(runGit(taggedPrimary, 'rev-parse', 'HEAD'), firstCommit);

  expectSwError(() => createWorkspace(fixture.main, fixture.main, manifest, 'bad-base', 'missing-ref'), 'invalid_ref');
  assert.equal(branchExists(fixture.main, 'ws/bad-base/main'), false);
  assert.deepEqual(temporaryEntries(fixture.workspaceRoot, '.bad-base.tmp-'), []);
});

test('clone selects explicit, manifest, and remote-default refs and retries idempotently', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  runGit(fixture.api, 'branch', '-m', 'main', 'trunk');
  runGit(fixture.api, 'checkout', '-q', '-b', 'release');
  commitFile(fixture.api, 'release.txt', 'release\n', 'test: release');
  runGit(fixture.api, 'checkout', '-q', 'trunk');
  runGit(fixture.api, 'checkout', '-q', '-b', 'feature');
  commitFile(fixture.api, 'feature.txt', 'feature\n', 'test: feature');
  runGit(fixture.api, 'checkout', '-q', 'trunk');
  runGit(fixture.main, 'config', 'clone.defaultRemoteName', 'upstream');

  const apiUrl = path.relative(fixture.main, fixture.api);
  const manifest = manifestFor(fixture, [
    { name: 'api', url: apiUrl },
    { name: 'worker', url: apiUrl, ref: 'release' },
    { name: 'cli', url: apiUrl, ref: 'release' },
  ]);
  createWorkspace(fixture.main, fixture.main, manifest, 'refs');

  assert.equal(cloneRepoIntoWorkspace(fixture.main, manifest, 'refs', 'api').cloned, true);
  assert.equal(cloneRepoIntoWorkspace(fixture.main, manifest, 'refs', 'worker').cloned, true);
  assert.equal(cloneRepoIntoWorkspace(fixture.main, manifest, 'refs', 'cli', 'feature').cloned, true);

  const state = readState(fixture, 'refs');
  assert.equal(state.repos.find((repo) => repo.name === 'api')?.ref, 'trunk');
  assert.equal(state.repos.find((repo) => repo.name === 'worker')?.ref, 'release');
  assert.equal(state.repos.find((repo) => repo.name === 'cli')?.ref, 'feature');
  for (const name of ['api', 'worker', 'cli']) {
    const clone = path.join(fixture.workspaceRoot, 'refs', 'repos', name);
    assert.equal(runGit(clone, 'branch', '--show-current'), `ws/refs/${name}`);
    assert.equal(runGit(clone, 'remote', 'get-url', 'origin'), realpathSync(fixture.api));
  }
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'refs', 'repos', 'worker', 'release.txt')), true);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'refs', 'repos', 'cli', 'feature.txt')), true);

  const stateBeforeRetry = readFileSync(statePath(fixture, 'refs'), 'utf8');
  assert.equal(cloneRepoIntoWorkspace(fixture.main, manifest, 'refs', 'api').cloned, false);
  assert.equal(readFileSync(statePath(fixture, 'refs'), 'utf8'), stateBeforeRetry);
  const withoutApi = { ...manifest, repos: manifest.repos.filter((repo) => repo.name !== 'api') };
  assert.equal(cloneRepoIntoWorkspace(fixture.main, withoutApi, 'refs', 'api').cloned, false);
});

test('adopt registers an existing linked worktree and supports alias and clone retries', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture, [{ name: 'api', url: path.relative(fixture.main, fixture.api) }]);
  const primary = path.join(fixture.base, 'existing worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/auth');
  const worktreeCount = getWorktreeRecords(fixture.main).length;

  const adopted = adoptWorkspace(fixture.main, manifest, primary, 'auth');
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.workspace.status, 'created');
  assert.equal(adopted.workspace.repos.length, 1);
  assert.equal(existsSync(path.join(workspaceDirectory, 'main')), false);
  assert.equal(branchExists(fixture.main, 'ws/auth/main'), false);
  assert.equal(getWorktreeRecords(fixture.main).length, worktreeCount);
  assertPrimaryView(primary, workspaceDirectory);

  const state = readState(fixture, 'auth');
  assert.equal(state.mode, 'adopt');
  assert.equal(state.repos[0].path, realpathSync(primary));
  assert.equal(state.repos[0].url, realpathSync(fixture.main));
  assert.equal(state.repos[0].branch, 'feature/auth');
  assert.equal(state.repos[0].ref, 'feature/auth');

  const alias = adoptWorkspace(fixture.main, manifest, primary, 'alias');
  assert.equal(alias.adopted, false);
  assert.equal(alias.workspace.task, 'auth');
  assert.equal(adoptWorkspace(fixture.main, manifest, primary, 'auth').adopted, false);
  assert.equal(getWorktreeRecords(fixture.main).length, worktreeCount);

  const cloned = cloneRepoIntoWorkspace(fixture.main, manifest, 'auth', 'api');
  assert.equal(cloned.cloned, true);
  assert.equal(cloned.workspace.repos.length, 2);
  assert.equal(runGit(path.join(workspaceDirectory, 'repos', 'api'), 'branch', '--show-current'), 'ws/auth/api');
  assert.equal(getWorktreeRecords(fixture.main).length, worktreeCount);
});

test('create retry repairs a stale worktree registration', (t) => {
  const fixture = createGitFixture(t);
  useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  createWorkspace(fixture.main, fixture.main, manifest, 'created');
  const createdPrimary = path.join(fixture.workspaceRoot, 'created', 'main');
  const createdAdmin = runGit(createdPrimary, 'rev-parse', '--absolute-git-dir');
  writeFileSync(path.join(createdAdmin, 'gitdir'), '/missing/worktree/.git\n', 'utf8');
  assert.equal(
    getWorktreeRecords(fixture.main).some((record) => record.prunable),
    true,
  );

  assert.equal(createWorkspace(fixture.main, fixture.main, manifest, 'created').created, false);
  assert.equal(
    getWorktreeRecords(fixture.main).some((record) => record.prunable),
    false,
  );
  assert.equal(runGit(createdPrimary, 'status', '--porcelain', '--untracked-files=all'), '');
});
