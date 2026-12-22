import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import { getRegistryPath, makeRegistryEntry, registryId, validateRegistry } from '../../src/registry.ts';

test('registryId is the full SHA-256 of mainRepoRoot NUL task', () => {
  const id = registryId('/repos/main', 'auth');
  assert.equal(id, '61eab3d11eec906049e63a810db9f20612ce2769d5474558022eddc7fe0e3ac4');
  assert.match(id, /^[0-9a-f]{64}$/);
});

test('registryId is deterministic and sensitive to both identity inputs', () => {
  const id = registryId('/repos/main', 'auth');
  assert.equal(registryId('/repos/main', 'auth'), id);
  assert.notEqual(registryId('/repos/main', 'billing'), id);
  assert.notEqual(registryId('/repos/other', 'auth'), id);
});

test('registryId preserves exact input strings instead of normalizing them', () => {
  const id = registryId('/repos/main', 'auth');
  assert.notEqual(registryId('/repos/./main', 'auth'), id);
  assert.notEqual(registryId('/repos/main', ' auth'), id);
  assert.notEqual(registryId('/repos/main', 'auth '), id);
});

test('getRegistryPath uses the default home for missing or blank overrides', () => {
  const expected = path.join(os.homedir(), '.simple-workspace', 'registry.json');
  assert.equal(getRegistryPath({}), expected);
  assert.equal(getRegistryPath({ SIMPLE_WORKSPACE_HOME: '' }), expected);
  assert.equal(getRegistryPath({ SIMPLE_WORKSPACE_HOME: '   ' }), expected);
});

test('getRegistryPath resolves relative overrides against the current directory', () => {
  assert.equal(
    getRegistryPath({ SIMPLE_WORKSPACE_HOME: 'relative-home' }),
    path.resolve('relative-home', 'registry.json'),
  );
});

test('makeRegistryEntry builds an identity from absolute paths', () => {
  const entry = makeRegistryEntry('/repos/main', 'auth', '/workspaces/auth');
  assert.deepEqual(entry, {
    id: registryId('/repos/main', 'auth'),
    task: 'auth',
    path: '/workspaces/auth',
    mainRepoRoot: '/repos/main',
  });
});

test('makeRegistryEntry rejects invalid tasks and unsafe paths', () => {
  const cases: Array<[string, string, string]> = [
    ['Bad', '/workspaces/auth', '/repos/main'],
    ['auth', 'relative', '/repos/main'],
    ['auth', '/workspaces/auth', 'relative'],
    ['auth', '/workspaces/\0auth', '/repos/main'],
    ['auth', '/workspaces/auth', '/repos/\0main'],
  ];
  for (const [task, workspacePath, mainRepoRoot] of cases) {
    assert.throws(
      () => makeRegistryEntry(mainRepoRoot, task, workspacePath),
      (error) => error instanceof SwError && error.code === 'invalid_state',
    );
  }
});

test('validateRegistry returns a fresh validated registry', () => {
  const entry = makeRegistryEntry('/repos/main', 'auth', '/workspaces/auth');
  const input = { version: 1, workspaces: [entry] };
  const registry = validateRegistry(input);
  assert.deepEqual(registry, input);
  assert.notEqual(registry, input);
  assert.notEqual(registry.workspaces, input.workspaces);
  assert.notEqual(registry.workspaces[0], entry);
});

test('validateRegistry rejects schema, identity, and duplicate violations', () => {
  const entry = makeRegistryEntry('/repos/main', 'auth', '/workspaces/auth');
  const invalidValues: unknown[] = [
    null,
    { version: 2, workspaces: [] },
    { version: 1, workspaces: [], extra: true },
    { version: 1, workspaces: [{ ...entry, id: 'bad' }] },
    { version: 1, workspaces: [{ ...entry, id: '0'.repeat(64) }] },
    { version: 1, workspaces: [{ ...entry, path: 'relative' }] },
    { version: 1, workspaces: [{ ...entry, mainRepoRoot: 'relative' }] },
    { version: 1, workspaces: [{ ...entry, extra: true }] },
    { version: 1, workspaces: [entry, entry] },
  ];
  for (const value of invalidValues) {
    assert.throws(
      () => validateRegistry(value),
      (error) => error instanceof SwError && error.code === 'invalid_state',
    );
  }
});
