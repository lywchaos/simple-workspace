import assert from 'node:assert/strict';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import {
  DEFAULT_WORKSPACE_ROOT,
  assertRepoName,
  assertTaskName,
  isValidBranchName,
  isValidName,
  validateManifest,
} from '../../src/manifest.ts';

function expectInvalidManifest(value: unknown, label?: string): void {
  assert.throws(
    () => validateManifest(value),
    (error) => error instanceof SwError && error.code === 'invalid_manifest',
    label,
  );
}

test('task names use the shared lowercase name syntax', () => {
  const validNames = ['a', '0', 'api', 'worker-1', 'worker_2', 'a'.repeat(63)];
  for (const name of validNames) {
    assert.equal(isValidName(name), true, JSON.stringify(name));
    assert.doesNotThrow(() => assertTaskName(name), JSON.stringify(name));
  }

  const invalidNames: unknown[] = [
    '',
    'Api',
    '_api',
    '-api',
    '.api',
    'api.name',
    'api/name',
    'api name',
    'a'.repeat(64),
    null,
    undefined,
    1,
    {},
    [],
  ];
  for (const name of invalidNames) {
    assert.equal(isValidName(name), false, JSON.stringify(name));
    assert.throws(
      () => assertTaskName(name as string),
      (error) => error instanceof SwError && error.code === 'invalid_task',
      JSON.stringify(name),
    );
  }
});

test('repository names use the task syntax and reserve main', () => {
  assert.doesNotThrow(() => assertTaskName('main'));
  assert.throws(
    () => assertRepoName('main'),
    (error) => error instanceof SwError && error.code === 'invalid_manifest',
  );
  for (const name of ['api', 'worker-1', 'worker_2']) assert.doesNotThrow(() => assertRepoName(name));
  for (const name of ['Api', '_api', '../api', 'a'.repeat(64)]) {
    assert.throws(
      () => assertRepoName(name),
      (error) => error instanceof SwError && error.code === 'invalid_manifest',
      name,
    );
  }
});

test('branch names accept normal refs and reject Git metacharacters and invalid components', () => {
  const validRefs = ['main', 'feature/new-view', 'release_1.2', 'a', ']', 'feature/fix]'];
  for (const ref of validRefs) {
    assert.equal(isValidBranchName(ref), true, JSON.stringify(ref));
  }

  const invalidRefs: unknown[] = [
    null,
    undefined,
    1,
    {},
    [],
    '',
    '@',
    'HEAD',
    '-feature',
    '/feature',
    'feature/',
    'feature//nested',
    '.',
    '..',
    'feature/.hidden',
    'feature/./nested',
    'feature/../nested',
    'feature/end.',
    'feature/end.lock',
    'feature/end.lock/nested',
    'bad..ref',
    'bad@{ref',
    'bad ref',
    'bad\tref',
    'bad\nref',
    'bad\0ref',
    'bad\x1fref',
    'bad\x7fref',
    'bad~ref',
    'bad^ref',
    'bad:ref',
    'bad?ref',
    'bad*ref',
    'bad[ref',
    'bad\\ref',
  ];
  for (const ref of invalidRefs) {
    assert.equal(isValidBranchName(ref), false, JSON.stringify(ref));
  }
});

test('validateManifest applies defaults and returns fresh objects without filesystem access', () => {
  const input = {
    version: 1,
    repos: [
      { name: 'api', url: '../api' },
      { name: 'worker', url: 'ssh://example.com/worker.git', ref: 'feature/new-view' },
    ],
  };
  const snapshot = structuredClone(input);

  const manifest = validateManifest(input);

  assert.deepEqual(manifest, {
    version: 1,
    workspaceRoot: DEFAULT_WORKSPACE_ROOT,
    repos: [
      { name: 'api', url: '../api' },
      { name: 'worker', url: 'ssh://example.com/worker.git', ref: 'feature/new-view' },
    ],
  });
  assert.deepEqual(input, snapshot);
  assert.notEqual(manifest, input);
  assert.notEqual(manifest.repos, input.repos);
  assert.notEqual(manifest.repos[0], input.repos[0]);
  assert.equal(Object.hasOwn(manifest.repos[0], 'ref'), false);
  assert.equal(manifest.repos[1].ref, 'feature/new-view');
});

test('validateManifest leaves workspaceRoot path resolution to callers with a main repo root', () => {
  for (const workspaceRoot of ['.', '..', 'workspaces', '/tmp/workspaces']) {
    const manifest = validateManifest({ version: 1, workspaceRoot, repos: [] });
    assert.equal(manifest.workspaceRoot, workspaceRoot);
  }
});

test('validateManifest rejects invalid top-level schema values', () => {
  const invalidValues: unknown[] = [
    undefined,
    null,
    [],
    'manifest',
    1,
    { version: 1 },
    { version: 1, repos: {} },
    { version: 2, repos: [] },
    { version: '1', repos: [] },
    { repos: [] },
    { version: 1, repos: [], extra: true },
    { version: 1, repos: [], workspaceRoot: null },
    { version: 1, repos: [], workspaceRoot: 1 },
    { version: 1, repos: [], workspaceRoot: '' },
    { version: 1, repos: [], workspaceRoot: '   ' },
    { version: 1, repos: [], workspaceRoot: 'bad\0root' },
  ];
  for (const value of invalidValues) expectInvalidManifest(value, JSON.stringify(value));
});

test('validateManifest rejects invalid repository entries and duplicate names', () => {
  const invalidValues: Array<[string, unknown]> = [
    ['non-object entry', { version: 1, repos: [null] }],
    ['array entry', { version: 1, repos: [[]] }],
    ['unknown repository field', { version: 1, repos: [{ name: 'api', url: '../api', extra: true }] }],
    ['missing name', { version: 1, repos: [{ url: '../api' }] }],
    ['reserved name', { version: 1, repos: [{ name: 'main', url: '../api' }] }],
    ['uppercase name', { version: 1, repos: [{ name: 'Api', url: '../api' }] }],
    ['path-like name', { version: 1, repos: [{ name: '../api', url: '../api' }] }],
    ['long name', { version: 1, repos: [{ name: 'a'.repeat(64), url: '../api' }] }],
    ['missing url', { version: 1, repos: [{ name: 'api' }] }],
    ['non-string url', { version: 1, repos: [{ name: 'api', url: 1 }] }],
    ['empty url', { version: 1, repos: [{ name: 'api', url: '' }] }],
    ['blank url', { version: 1, repos: [{ name: 'api', url: '   ' }] }],
    ['NUL url', { version: 1, repos: [{ name: 'api', url: '../bad\0repo' }] }],
    ['invalid ref', { version: 1, repos: [{ name: 'api', url: '../api', ref: 'bad..ref' }] }],
    ['undefined ref', { version: 1, repos: [{ name: 'api', url: '../api', ref: undefined }] }],
    [
      'duplicate names',
      {
        version: 1,
        repos: [
          { name: 'api', url: '../api' },
          { name: 'api', url: '../other' },
        ],
      },
    ],
  ];
  for (const [label, value] of invalidValues) expectInvalidManifest(value, label);
});
