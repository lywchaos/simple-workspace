import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../src/errors.ts';
import {
  addRepoToManifest,
  getManifestPath,
  initManifest,
  isValidBranchName,
  readManifest,
  resolveWorkspaceRoot,
  validateManifest,
  writeManifest,
} from '../src/manifest.ts';

function expectCode(action: () => unknown, code: SwError['code']): void {
  assert.throws(action, (error) => error instanceof SwError && error.code === code);
}

test('init creates the default manifest and is idempotent', (t) => {
  const mainRoot = mkdtempSync(path.join(tmpdir(), 'sw manifest '));
  t.after(() => rmSync(mainRoot, { recursive: true, force: true }));

  const first = initManifest(mainRoot);
  assert.equal(first.created, true);
  assert.equal(first.manifest.workspaceRoot, '../simple-workspaces');
  assert.deepEqual(first.manifest.repos, []);
  assert.equal(first.path, getManifestPath(mainRoot));
  assert.match(readFileSync(first.path, 'utf8'), /"version": 1/);

  const second = initManifest(mainRoot);
  assert.equal(second.created, false);
  assert.deepEqual(second.manifest, first.manifest);
});

test('add appends a repo, preserves optional ref, and rejects duplicates', (t) => {
  const mainRoot = mkdtempSync(path.join(tmpdir(), 'sw manifest '));
  t.after(() => rmSync(mainRoot, { recursive: true, force: true }));
  initManifest(mainRoot);

  addRepoToManifest(mainRoot, 'api', 'git@example.com:api.git', 'release');
  addRepoToManifest(mainRoot, 'worker', '../worker repo');
  const manifest = readManifest(mainRoot);
  assert.deepEqual(manifest.repos, [
    { name: 'api', url: 'git@example.com:api.git', ref: 'release' },
    { name: 'worker', url: '../worker repo' },
  ]);
  expectCode(() => addRepoToManifest(mainRoot, 'api', '../other'), 'repo_exists');
  assert.deepEqual(readManifest(mainRoot), manifest);
});

test('branch names reject Git metacharacters and control characters', () => {
  const invalidRefs = ['[', '\\', ':', '~', '^', '?', '*', ' ', '\0', '\t', '\x1f', '\x7f'];
  for (const ref of invalidRefs) {
    assert.equal(isValidBranchName(ref), false, `expected ${JSON.stringify(ref)} to be rejected`);
  }

  const validRefs = ['main', 'feature/new-view', 'release_1.2', ']', 'feature/fix]'];
  for (const ref of validRefs) {
    assert.equal(isValidBranchName(ref), true, `expected ${JSON.stringify(ref)} to be accepted`);
  }
});

test('manifest validation rejects unknown fields and invalid values', (t) => {
  const mainRoot = mkdtempSync(path.join(tmpdir(), 'sw manifest '));
  t.after(() => rmSync(mainRoot, { recursive: true, force: true }));
  const valid = { version: 1, repos: [] };
  assert.deepEqual(validateManifest(valid, mainRoot), { version: 1, workspaceRoot: '../simple-workspaces', repos: [] });

  const invalidValues: unknown[] = [
    null,
    [],
    { version: 2, repos: [] },
    { version: 1 },
    { version: 1, repos: [], extra: true },
    { version: 1, workspaceRoot: '', repos: [] },
    { version: 1, workspaceRoot: '../bad\0root', repos: [] },
    { version: 1, workspaceRoot: '.', repos: [] },
    { version: 1, workspaceRoot: '..', repos: [] },
    { version: 1, workspaceRoot: 'workspaces', repos: [] },
    { version: 1, repos: [{ name: 'main', url: '../main' }] },
    { version: 1, repos: [{ name: 'Api', url: '../api' }] },
    { version: 1, repos: [{ name: '_api', url: '../api' }] },
    { version: 1, repos: [{ name: '../api', url: '../api' }] },
    { version: 1, repos: [{ name: 'a'.repeat(64), url: '../api' }] },
    { version: 1, repos: [{ name: 'api', url: '   ' }] },
    { version: 1, repos: [{ name: 'api', url: '../bad\0repo' }] },
    { version: 1, repos: [{ name: 'api', url: '../api', ref: 'bad..ref' }] },
    { version: 1, repos: [{ name: 'api', url: '../api', extra: true }] },
    {
      version: 1,
      repos: [
        { name: 'api', url: '../api' },
        { name: 'api', url: '../other' },
      ],
    },
  ];
  for (const value of invalidValues) expectCode(() => validateManifest(value, mainRoot), 'invalid_manifest');
});

test('workspaceRoot is checked after realpath resolution', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'sw manifest realpath '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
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
  const mainRoot = mkdtempSync(path.join(tmpdir(), 'sw manifest io '));
  t.after(() => rmSync(mainRoot, { recursive: true, force: true }));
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
