import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import { ensurePrimaryView, removePrimaryView } from '../../src/primary-view.ts';
import { createGitFixture, initRepo, runGit } from './helpers.ts';

const MARKER_CONTENT = 'simple-workspace primary view v1\n';

function expectCode(action: () => unknown, code: SwError['code']): void {
  assert.throws(action, (error) => error instanceof SwError && error.code === code);
}

function setupPrimary(t: test.TestContext): { primary: string; workspaceDirectory: string } {
  const fixture = createGitFixture(t);
  const primary = path.join(fixture.base, 'primary');
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  initRepo(primary);
  mkdirSync(path.join(workspaceDirectory, 'repos'), { recursive: true });
  mkdirSync(path.join(workspaceDirectory, '.simple-workspace'), { recursive: true });
  writeFileSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json'), '{}\n', 'utf8');
  return { primary, workspaceDirectory };
}

function createManagedView(primary: string): string {
  const view = path.join(primary, '.simple-workspace');
  mkdirSync(view);
  writeFileSync(path.join(view, '.gitignore'), '*\n', 'utf8');
  writeFileSync(path.join(view, 'managed-by-simple-workspace'), MARKER_CONTENT, 'utf8');
  return view;
}

function assertPrimaryView(primary: string, workspaceDirectory: string): void {
  const view = path.join(primary, '.simple-workspace');
  assert.equal(lstatSync(view).isDirectory(), true);
  assert.equal(readFileSync(path.join(view, '.gitignore'), 'utf8'), '*\n');
  assert.equal(readFileSync(path.join(view, 'managed-by-simple-workspace'), 'utf8'), MARKER_CONTENT);
  assert.equal(lstatSync(path.join(view, 'repos')).isSymbolicLink(), true);
  assert.equal(realpathSync(path.join(view, 'repos')), realpathSync(path.join(workspaceDirectory, 'repos')));
  assert.equal(lstatSync(path.join(view, 'state.json')).isSymbolicLink(), true);
  assert.equal(
    realpathSync(path.join(view, 'state.json')),
    realpathSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')),
  );
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
}

test('primary view creation is idempotent and cleanup preserves canonical data', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);

  const first = ensurePrimaryView(primary, workspaceDirectory);
  assert.equal(first.created, true);
  assertPrimaryView(primary, workspaceDirectory);

  const second = ensurePrimaryView(primary, workspaceDirectory);
  assert.equal(second.created, false);
  assertPrimaryView(primary, workspaceDirectory);

  first.cleanup();
  assert.equal(existsSync(path.join(primary, '.simple-workspace')), false);
  assert.equal(existsSync(path.join(workspaceDirectory, 'repos')), true);
  assert.equal(existsSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')), true);
  assert.equal(runGit(primary, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('cleanup removes only links added to an existing managed view', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);
  const view = createManagedView(primary);
  const reposLink = path.join(view, 'repos');
  symlinkSync(path.join(workspaceDirectory, 'repos'), reposLink, 'dir');

  const result = ensurePrimaryView(primary, workspaceDirectory);
  assert.equal(result.created, false);
  assert.equal(lstatSync(path.join(view, 'state.json')).isSymbolicLink(), true);
  result.cleanup();

  assert.deepEqual(readdirSync(view).sort(), ['.gitignore', 'managed-by-simple-workspace', 'repos']);
  assert.equal(lstatSync(reposLink).isSymbolicLink(), true);
  assert.equal(realpathSync(reposLink), realpathSync(path.join(workspaceDirectory, 'repos')));
  assert.equal(existsSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')), true);
});

test('primary view rejects unmanaged directories and symlink views without changing them', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);
  const view = path.join(primary, '.simple-workspace');
  mkdirSync(view);
  writeFileSync(path.join(view, 'keep.txt'), 'user data\n', 'utf8');

  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(readFileSync(path.join(view, 'keep.txt'), 'utf8'), 'user data\n');
  assert.deepEqual(readdirSync(view), ['keep.txt']);

  rmSync(view, { recursive: true });
  const outside = path.join(path.dirname(primary), 'outside-view');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'keep.txt'), 'outside data\n', 'utf8');
  symlinkSync(outside, view, 'dir');

  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(lstatSync(view).isSymbolicLink(), true);
  assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'outside data\n');
});

test('primary view rejects wrong targets, dangling links, and non-symlink entries', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);
  ensurePrimaryView(primary, workspaceDirectory);
  const view = path.join(primary, '.simple-workspace');
  const reposLink = path.join(view, 'repos');
  const stateLink = path.join(view, 'state.json');
  const wrongTarget = path.join(path.dirname(primary), 'wrong-target');
  mkdirSync(wrongTarget);

  unlinkSync(reposLink);
  symlinkSync(wrongTarget, reposLink, 'dir');
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(readlinkSync(reposLink), wrongTarget);

  unlinkSync(reposLink);
  symlinkSync(path.join(workspaceDirectory, 'repos'), reposLink, 'dir');
  rmSync(stateLink);
  writeFileSync(stateLink, 'user state\n', 'utf8');
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(readFileSync(stateLink, 'utf8'), 'user state\n');

  unlinkSync(stateLink);
  symlinkSync(path.join(workspaceDirectory, 'missing-state.json'), stateLink);
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(lstatSync(stateLink).isSymbolicLink(), true);
});

test('primary view ownership requires a regular marker and gitignore with exact content', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);
  ensurePrimaryView(primary, workspaceDirectory);
  const view = path.join(primary, '.simple-workspace');
  const marker = path.join(view, 'managed-by-simple-workspace');
  const gitignore = path.join(view, '.gitignore');
  const outsideMarker = path.join(workspaceDirectory, 'outside-marker');
  writeFileSync(outsideMarker, MARKER_CONTENT, 'utf8');

  rmSync(marker);
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  writeFileSync(marker, MARKER_CONTENT, 'utf8');

  unlinkSync(marker);
  symlinkSync(outsideMarker, marker);
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  unlinkSync(marker);
  writeFileSync(marker, MARKER_CONTENT, 'utf8');

  writeFileSync(marker, 'not simple-workspace\n', 'utf8');
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  writeFileSync(marker, MARKER_CONTENT, 'utf8');

  rmSync(gitignore);
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  writeFileSync(gitignore, '*\n', 'utf8');

  rmSync(gitignore);
  symlinkSync(outsideMarker, gitignore);
  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  unlinkSync(gitignore);
  writeFileSync(gitignore, '*\n', 'utf8');
  assertPrimaryView(primary, workspaceDirectory);
});

test('primary view rolls back a newly added link when a later entry is invalid', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);
  const view = createManagedView(primary);
  const stateLink = path.join(view, 'state.json');
  writeFileSync(stateLink, 'user state\n', 'utf8');

  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.deepEqual(readdirSync(view).sort(), ['.gitignore', 'managed-by-simple-workspace', 'state.json']);
  assert.equal(readFileSync(stateLink, 'utf8'), 'user state\n');
  assert.equal(existsSync(path.join(workspaceDirectory, 'repos')), true);
});

test('removePrimaryView refuses unmarked directories and wrong link targets', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);
  const view = path.join(primary, '.simple-workspace');
  mkdirSync(view);
  writeFileSync(path.join(view, 'keep.txt'), 'keep\n', 'utf8');
  expectCode(() => removePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(readFileSync(path.join(view, 'keep.txt'), 'utf8'), 'keep\n');

  rmSync(view, { recursive: true });
  ensurePrimaryView(primary, workspaceDirectory);
  const reposLink = path.join(view, 'repos');
  const wrongTarget = path.join(path.dirname(primary), 'wrong-target');
  mkdirSync(wrongTarget);
  unlinkSync(reposLink);
  symlinkSync(wrongTarget, reposLink, 'dir');
  expectCode(() => removePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(lstatSync(reposLink).isSymbolicLink(), true);
  assert.equal(readlinkSync(reposLink), wrongTarget);
});

test('primary view rejects missing canonical repos without creating a view', (t) => {
  const { primary, workspaceDirectory } = setupPrimary(t);
  rmSync(path.join(workspaceDirectory, 'repos'), { recursive: true });

  expectCode(() => ensurePrimaryView(primary, workspaceDirectory), 'invalid_state');
  assert.equal(existsSync(path.join(primary, '.simple-workspace')), false);
});
