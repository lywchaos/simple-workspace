import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import { branchExists, getWorktreeRecords } from '../../src/git.ts';
import { readRegistry } from '../../src/registry.ts';
import type { Manifest, Registry, RepoDefinition } from '../../src/types.ts';
import { adoptWorkspace, cloneRepoIntoWorkspace, createWorkspace } from '../../src/workspace.ts';
import {
  TEST_ENV,
  createGitFixture,
  runGit,
  useTestEnvironment,
  type GitFixture,
  type TestEnvironment,
} from './helpers.ts';

const REAL_GIT = locateRealGit();

function locateRealGit(): string {
  const located = spawnSync('which', ['git'], { encoding: 'utf8', env: TEST_ENV });
  if (located.error) throw located.error;
  assert.equal(located.status, 0, located.stderr);
  return located.stdout.trim();
}

function installGitWrapper(base: string, directory: string, body: string[]): string {
  const bin = path.join(base, directory);
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'git'), ['#!/bin/sh', ...body, 'exec "$REAL_GIT" "$@"', ''].join('\n'), { mode: 0o755 });
  return bin;
}

function useGitWrapper(environment: TestEnvironment, bin: string, values: NodeJS.ProcessEnv = {}): void {
  environment.set({
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    REAL_GIT,
    ...values,
  });
}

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

function registryEntryCount(registryHome: string): number {
  const registry = JSON.parse(readFileSync(path.join(registryHome, 'registry.json'), 'utf8')) as Registry;
  return registry.workspaces.length;
}

function assertPrimaryView(primary: string, workspaceDirectory: string): void {
  const view = path.join(primary, '.simple-workspace');
  assert.equal(lstatSync(view).isDirectory(), true);
  assert.equal(lstatSync(path.join(view, 'repos')).isSymbolicLink(), true);
  assert.equal(realpathSync(path.join(view, 'repos')), realpathSync(path.join(workspaceDirectory, 'repos')));
  assert.equal(lstatSync(path.join(view, 'state.json')).isSymbolicLink(), true);
  assert.equal(
    realpathSync(path.join(view, 'state.json')),
    realpathSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')),
  );
}

function assertNoPrimaryView(primary: string): void {
  assert.equal(existsSync(path.join(primary, '.simple-workspace')), false);
}

test('create removes a branch created by a failed worktree add', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const bin = installGitWrapper(fixture.base, 'branch-only-bin', [
    'if [ "$1" = "worktree" ] && [ "$2" = "add" ] && [ "$3" = "-b" ]; then',
    '  "$REAL_GIT" branch "$4" "$6" || exit 1',
    '  echo "forced worktree path failure" >&2',
    '  exit 1',
    'fi',
  ]);
  useGitWrapper(environment, bin);

  const error = expectSwError(() => createWorkspace(fixture.main, fixture.main, manifest, 'branch-only'), 'git_error');
  assert.match(error.message, /forced worktree path failure/);
  assert.equal(branchExists(fixture.main, 'ws/branch-only/main'), false);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'branch-only')), false);
  assert.deepEqual(temporaryEntries(fixture.workspaceRoot, '.branch-only.tmp-'), []);
  assert.equal(
    getWorktreeRecords(fixture.main).some((record) => record.path.includes('branch-only')),
    false,
  );
  assert.equal(readRegistry({ SIMPLE_WORKSPACE_HOME: environment.registryHome }).workspaces.length, 0);
});

test('create rolls back worktree, branch, and temporary state after repair failure', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const marker = path.join(fixture.base, 'repair-failed');
  const bin = installGitWrapper(fixture.base, 'repair-bin', [
    'if [ "$1" = "worktree" ] && [ "$2" = "repair" ] && [ ! -f "$FAIL_MARKER" ]; then',
    '  : > "$FAIL_MARKER"',
    '  echo "forced repair failure" >&2',
    '  exit 1',
    'fi',
  ]);
  useGitWrapper(environment, bin, { FAIL_MARKER: marker });

  const error = expectSwError(
    () => createWorkspace(fixture.main, fixture.main, manifest, 'repair-retry'),
    'invalid_state',
  );
  assert.match(error.message, /cannot repair worktree registration/);
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'repair-retry')), false);
  assert.equal(branchExists(fixture.main, 'ws/repair-retry/main'), false);
  assert.deepEqual(temporaryEntries(fixture.workspaceRoot, '.repair-retry.tmp-'), []);
  assert.equal(
    getWorktreeRecords(fixture.main).some((record) => record.path.includes('repair-retry')),
    false,
  );
  assert.equal(readRegistry({ SIMPLE_WORKSPACE_HOME: environment.registryHome }).workspaces.length, 0);
});

test('create CAS rollback preserves a branch whose tip changed during the transaction', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const baseCommit = runGit(fixture.main, 'rev-parse', 'HEAD');
  const marker = path.join(fixture.base, 'cas-failed');
  const bin = installGitWrapper(fixture.base, 'cas-bin', [
    'if [ "$1" = "worktree" ] && [ "$2" = "repair" ] && [ ! -f "$CAS_MARKER" ]; then',
    '  : > "$CAS_MARKER"',
    '  "$REAL_GIT" -C "$3" -c user.email=test@example.com -c user.name=Test -c core.hooksPath=/dev/null commit --allow-empty -qm "test: unique"',
    '  echo "forced repair failure" >&2',
    '  exit 1',
    'fi',
  ]);
  useGitWrapper(environment, bin, { CAS_MARKER: marker });

  const error = expectSwError(() => createWorkspace(fixture.main, fixture.main, manifest, 'cas'), 'rollback_failed');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'cas')), false);
  assert.equal(branchExists(fixture.main, 'ws/cas/main'), true);
  assert.notEqual(runGit(fixture.main, 'rev-parse', 'ws/cas/main'), baseCommit);
  const temporary = temporaryEntries(fixture.workspaceRoot, '.cas.tmp-');
  assert.equal(temporary.length, 1);
  assert.ok(error.message.includes(path.join(fixture.workspaceRoot, temporary[0])));
  assert.equal(readRegistry({ SIMPLE_WORKSPACE_HOME: environment.registryHome }).workspaces.length, 0);
});

test('clone validation and source failures remove temporary clones and preserve state', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture, [
    { name: 'api', url: path.relative(fixture.main, fixture.api) },
    { name: 'bad', url: '../missing repo' },
  ]);
  createWorkspace(fixture.main, fixture.main, manifest, 'rollback');
  const before = readFileSync(statePath(fixture, 'rollback'), 'utf8');
  const reposDirectory = path.join(fixture.workspaceRoot, 'rollback', 'repos');

  expectSwError(
    () => cloneRepoIntoWorkspace(fixture.main, manifest, 'rollback', 'api', 'missing-branch'),
    'invalid_ref',
  );
  assert.equal(readFileSync(statePath(fixture, 'rollback'), 'utf8'), before);
  assert.equal(existsSync(path.join(reposDirectory, 'api')), false);
  assert.deepEqual(temporaryEntries(reposDirectory, '.api.tmp-'), []);

  expectSwError(() => cloneRepoIntoWorkspace(fixture.main, manifest, 'rollback', 'bad'), 'git_error');
  assert.equal(readFileSync(statePath(fixture, 'rollback'), 'utf8'), before);
  assert.equal(existsSync(path.join(reposDirectory, 'bad')), false);
  assert.deepEqual(temporaryEntries(reposDirectory, '.bad.tmp-'), []);
  assert.deepEqual(readdirSync(reposDirectory), []);
  assert.equal(readRegistry({ SIMPLE_WORKSPACE_HOME: environment.registryHome }).workspaces.length, 1);
});

test('clone rollback failure reports the restored temporary path and preserves state', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture, [{ name: 'api', url: path.relative(fixture.main, fixture.api) }]);
  createWorkspace(fixture.main, fixture.main, manifest, 'auth');
  const before = readFileSync(statePath(fixture, 'auth'), 'utf8');
  const reposDirectory = path.join(fixture.workspaceRoot, 'auth', 'repos');
  const bin = installGitWrapper(fixture.base, 'clone-rollback-bin', [
    'if [ "$1" = "checkout" ] && [ "$2" = "-B" ]; then',
    '  "$REAL_GIT" "$@" || exit 1',
    '  chmod 000 "$(pwd)"',
    '  exit 0',
    'fi',
  ]);
  useGitWrapper(environment, bin);

  let error: SwError | undefined;
  try {
    error = expectSwError(() => cloneRepoIntoWorkspace(fixture.main, manifest, 'auth', 'api'), 'rollback_failed');
  } finally {
    for (const name of temporaryEntries(reposDirectory, '.api.tmp-')) {
      chmodSync(path.join(reposDirectory, name), 0o755);
    }
  }
  assert.ok(error !== undefined);
  assert.equal(readFileSync(statePath(fixture, 'auth'), 'utf8'), before);
  assert.equal(existsSync(path.join(reposDirectory, 'api')), false);
  const temporary = temporaryEntries(reposDirectory, '.api.tmp-');
  assert.equal(temporary.length, 1);
  assert.ok(error.message.includes(path.join(reposDirectory, temporary[0])));
});

test('registry write failure rolls back new create and adopt transactions', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const registryHome = path.join(fixture.base, 'registry-home-file');
  writeFileSync(registryHome, 'not a directory\n', 'utf8');
  environment.set({ SIMPLE_WORKSPACE_HOME: registryHome });

  expectSwError(() => createWorkspace(fixture.main, fixture.main, manifest, 'auth'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth')), false);
  assert.equal(branchExists(fixture.main, 'ws/auth/main'), false);
  assert.deepEqual(temporaryEntries(fixture.workspaceRoot, '.auth.tmp-'), []);
  assert.equal(readFileSync(registryHome, 'utf8'), 'not a directory\n');

  const primary = path.join(fixture.base, 'registry failure worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/registry-failure');
  expectSwError(() => adoptWorkspace(fixture.main, manifest, primary, 'adopted'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'adopted')), false);
  assert.deepEqual(temporaryEntries(fixture.workspaceRoot, '.adopted.tmp-'), []);
  assertNoPrimaryView(primary);
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(readFileSync(registryHome, 'utf8'), 'not a directory\n');
});

test('idempotent registration failure preserves existing workspaces and primary views', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  createWorkspace(fixture.main, fixture.main, manifest, 'auth');
  const primary = path.join(fixture.base, 'existing adopt worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/existing-adopt');
  adoptWorkspace(fixture.main, manifest, primary, 'adopted');
  const createdState = readFileSync(statePath(fixture, 'auth'), 'utf8');
  const adoptedState = readFileSync(statePath(fixture, 'adopted'), 'utf8');
  assert.equal(registryEntryCount(environment.registryHome), 2);

  const registryHome = path.join(fixture.base, 'bad-registry-home');
  writeFileSync(registryHome, 'not a directory\n', 'utf8');
  environment.set({ SIMPLE_WORKSPACE_HOME: registryHome });
  expectSwError(() => createWorkspace(fixture.main, fixture.main, manifest, 'auth'), 'io_error');
  expectSwError(() => adoptWorkspace(fixture.main, manifest, primary, 'adopted'), 'io_error');

  assert.equal(readFileSync(statePath(fixture, 'auth'), 'utf8'), createdState);
  assert.equal(readFileSync(statePath(fixture, 'adopted'), 'utf8'), adoptedState);
  assertPrimaryView(path.join(fixture.workspaceRoot, 'auth', 'main'), path.join(fixture.workspaceRoot, 'auth'));
  assertPrimaryView(primary, path.join(fixture.workspaceRoot, 'adopted'));
  assert.equal(registryEntryCount(environment.registryHome), 2);
});

test('create rollback reports workspaceRoot when optional parent cleanup is denied', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const marker = path.join(fixture.base, 'cleanup-repair-failed');
  const bin = installGitWrapper(fixture.base, 'create-cleanup-bin', [
    'if [ "$1" = "worktree" ] && [ "$2" = "repair" ] && [ ! -f "$FAIL_MARKER" ]; then',
    '  : > "$FAIL_MARKER"',
    '  chmod 0555 "$(dirname "$WORKSPACE_ROOT")"',
    '  echo "forced repair failure" >&2',
    '  exit 1',
    'fi',
  ]);
  useGitWrapper(environment, bin, {
    FAIL_MARKER: marker,
    WORKSPACE_ROOT: fixture.workspaceRoot,
  });
  const parent = realpathSync(fixture.base);

  let error: SwError | undefined;
  try {
    error = expectSwError(() => createWorkspace(fixture.main, fixture.main, manifest, 'cleanup'), 'rollback_failed');
  } finally {
    chmodSync(parent, 0o755);
  }
  assert.ok(error !== undefined);
  const workspaceRoot = realpathSync(fixture.workspaceRoot);
  assert.ok(error.message.includes(workspaceRoot));
  assert.equal(existsSync(path.join(workspaceRoot, 'cleanup')), false);
  assert.deepEqual(temporaryEntries(workspaceRoot, '.cleanup.tmp-'), []);
  assert.deepEqual(readdirSync(workspaceRoot), []);
  assert.equal(branchExists(fixture.main, 'ws/cleanup/main'), false);
});

test('adopt rollback reports workspaceRoot when optional parent cleanup is denied', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const primary = path.join(fixture.base, 'cleanup worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/cleanup');
  const marker = path.join(fixture.base, 'adopt-cleanup-failed');
  const bin = installGitWrapper(fixture.base, 'adopt-cleanup-bin', [
    'if [ "$1" = "worktree" ] && [ "$2" = "list" ] && [ "$(pwd)" = "$MAIN_ROOT" ] && [ ! -f "$FAIL_MARKER" ]; then',
    '  : > "$FAIL_MARKER"',
    '  chmod 0555 "$(dirname "$WORKSPACE_ROOT")"',
    '  echo "forced adopt registration failure" >&2',
    '  exit 1',
    'fi',
  ]);
  useGitWrapper(environment, bin, {
    FAIL_MARKER: marker,
    MAIN_ROOT: realpathSync(fixture.main),
    WORKSPACE_ROOT: fixture.workspaceRoot,
  });
  const parent = realpathSync(fixture.base);

  let error: SwError | undefined;
  try {
    error = expectSwError(() => adoptWorkspace(fixture.main, manifest, primary, 'cleanup'), 'rollback_failed');
  } finally {
    chmodSync(parent, 0o755);
  }
  assert.ok(error !== undefined);
  const workspaceRoot = realpathSync(fixture.workspaceRoot);
  assert.ok(error.message.includes(workspaceRoot));
  assert.equal(existsSync(path.join(workspaceRoot, 'cleanup')), false);
  assert.deepEqual(temporaryEntries(workspaceRoot, '.cleanup.tmp-'), []);
  assert.deepEqual(readdirSync(workspaceRoot), []);
  assertNoPrimaryView(primary);
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('clone rollback reports reposDirectory when optional parent cleanup is denied', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture, [{ name: 'api', url: path.relative(fixture.main, fixture.api) }]);
  createWorkspace(fixture.main, fixture.main, manifest, 'auth');
  const before = readFileSync(statePath(fixture, 'auth'), 'utf8');
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  const stateDirectory = path.join(workspaceDirectory, '.simple-workspace');
  const reposDirectory = path.join(workspaceDirectory, 'repos');
  rmSync(reposDirectory, { recursive: true, force: true });
  const bin = installGitWrapper(fixture.base, 'clone-cleanup-bin', [
    'if [ "$1" = "checkout" ] && [ "$2" = "-B" ]; then',
    '  "$REAL_GIT" "$@" || exit 1',
    '  chmod 0555 "$WORKSPACE_DIR" "$STATE_DIR"',
    '  exit 0',
    'fi',
  ]);
  useGitWrapper(environment, bin, {
    WORKSPACE_DIR: workspaceDirectory,
    STATE_DIR: stateDirectory,
  });

  let error: SwError | undefined;
  try {
    error = expectSwError(() => cloneRepoIntoWorkspace(fixture.main, manifest, 'auth', 'api'), 'rollback_failed');
  } finally {
    chmodSync(workspaceDirectory, 0o755);
    chmodSync(stateDirectory, 0o755);
  }
  assert.ok(error !== undefined);
  assert.equal(readFileSync(statePath(fixture, 'auth'), 'utf8'), before);
  assert.equal(existsSync(path.join(reposDirectory, 'api')), false);
  assert.deepEqual(temporaryEntries(reposDirectory, '.api.tmp-'), []);
  assert.deepEqual(readdirSync(reposDirectory), []);
  assert.ok(error.message.includes(realpathSync(reposDirectory)));
  assert.equal(registryEntryCount(environment.registryHome), 1);
});

test('adopt registry rollback removes only links added to an existing managed view', (t) => {
  const fixture = createGitFixture(t);
  const environment = useTestEnvironment(t, fixture.base);
  const manifest = manifestFor(fixture);
  const primary = path.join(fixture.base, 'partial-view-worktree');
  addLinkedWorktree(fixture.main, primary, 'feature/partial-view');
  const view = path.join(primary, '.simple-workspace');
  mkdirSync(view);
  writeFileSync(path.join(view, '.gitignore'), '*\n', 'utf8');
  writeFileSync(path.join(view, 'managed-by-simple-workspace'), 'simple-workspace primary view v1\n', 'utf8');
  const registryHome = path.join(fixture.base, 'partial-view-registry-file');
  writeFileSync(registryHome, 'not a directory\n', 'utf8');
  environment.set({ SIMPLE_WORKSPACE_HOME: registryHome });

  expectSwError(() => adoptWorkspace(fixture.main, manifest, primary, 'auth'), 'io_error');
  assert.equal(existsSync(path.join(fixture.workspaceRoot, 'auth')), false);
  assert.deepEqual(readdirSync(view).sort(), ['.gitignore', 'managed-by-simple-workspace']);
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
});
