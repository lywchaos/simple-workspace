import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import {
  addRepoToManifest,
  getManifestPath,
  initManifest,
  readManifest,
  resolveWorkspaceRoot,
  validateManifest,
  writeManifest,
} from '../../src/manifest.ts';
import { createGitFixture, createTempDir } from './helpers.ts';

function expectCode(action: () => unknown, code: SwError['code']): void {
  assert.throws(action, (error) => error instanceof SwError && error.code === code);
}

test('init creates the default manifest and is idempotent', (t) => {
  const { main } = createGitFixture(t);

  const first = initManifest(main);
  assert.equal(first.created, true);
  assert.equal(first.manifest.workspaceRoot, '../simple-workspaces');
  assert.deepEqual(first.manifest.repos, []);
  assert.equal(first.path, getManifestPath(main));
  assert.match(readFileSync(first.path, 'utf8'), /"version": 1/);

  const second = initManifest(main);
  assert.equal(second.created, false);
  assert.deepEqual(second.manifest, first.manifest);
});

test('add appends a repo, preserves optional ref, and rejects duplicates', (t) => {
  const { main } = createGitFixture(t);
  initManifest(main);

  addRepoToManifest(main, 'api', 'git@example.com:api.git', 'release');
  addRepoToManifest(main, 'worker', '../worker repo');
  const manifest = readManifest(main);
  assert.deepEqual(manifest.repos, [
    { name: 'api', url: 'git@example.com:api.git', ref: 'release' },
    { name: 'worker', url: '../worker repo' },
  ]);
  expectCode(() => addRepoToManifest(main, 'api', '../other'), 'repo_exists');
  assert.deepEqual(readManifest(main), manifest);
});

test('workspaceRoot is checked after realpath resolution', (t) => {
  const base = createTempDir(t, 'sw manifest realpath ');
  const mainRoot = path.join(base, 'main');
  const outside = path.join(base, 'outside');
  mkdirSync(mainRoot);
  mkdirSync(outside);
  symlinkSync(mainRoot, path.join(outside, 'inside-link'));

  expectCode(
    () => validateManifest({ version: 1, workspaceRoot: '../outside/inside-link', repos: [] }, mainRoot),
    'invalid_manifest',
  );
  assert.equal(
    validateManifest({ version: 1, workspaceRoot: '../outside/workspaces', repos: [] }, mainRoot).workspaceRoot,
    '../outside/workspaces',
  );
  assert.equal(resolveWorkspaceRoot(mainRoot, '../outside/workspaces'), path.join(realpathSync(outside), 'workspaces'));
});

test('read and write failures use stable error codes and atomic writes leave no temp file', (t) => {
  const mainRoot = createTempDir(t, 'sw manifest io ');
  expectCode(() => readManifest(mainRoot), 'manifest_not_found');
  const manifestPath = getManifestPath(mainRoot);
  writeManifest(mainRoot, { version: 1, workspaceRoot: '../simple-workspaces', repos: [] });
  assert.deepEqual(
    readdirSync(mainRoot).filter((name) => name.includes('.tmp')),
    [],
  );

  writeFileSync(manifestPath, '{broken', 'utf8');
  expectCode(() => readManifest(mainRoot), 'invalid_manifest');
});
