import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import {
  getRegistryPath,
  makeRegistryEntry,
  readRegistry,
  upsertRegistryEntry,
  writeRegistry,
} from '../../src/registry.ts';
import { createGitFixture, createTempDir } from './helpers.ts';

function expectCode(action: () => unknown, code: SwError['code']): void {
  assert.throws(action, (error) => error instanceof SwError && error.code === code);
}

test('readRegistry treats a missing override home as empty', (t) => {
  const base = createTempDir(t, 'sw registry ');
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  assert.deepEqual(readRegistry(env), { version: 1, workspaces: [] });
});

test('registry upsert is idempotent and atomic writes leave no temp file', (t) => {
  const { main, workspaceRoot } = createGitFixture(t);
  const base = createTempDir(t, 'sw registry ');
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  const workspacePath = path.join(workspaceRoot, 'auth');
  const entry = makeRegistryEntry(main, 'auth', workspacePath);
  upsertRegistryEntry(entry, env);
  upsertRegistryEntry(entry, env);
  assert.deepEqual(readRegistry(env).workspaces, [entry]);
  assert.deepEqual(
    readdirSync(path.dirname(getRegistryPath(env))).filter((name) => name.includes('.tmp')),
    [],
  );
});

test('readRegistry reports corrupt JSON as invalid_state', (t) => {
  const { main, workspaceRoot } = createGitFixture(t);
  const base = createTempDir(t, 'sw registry ');
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  const entry = makeRegistryEntry(main, 'auth', path.join(workspaceRoot, 'auth'));
  writeRegistry({ version: 1, workspaces: [entry] }, env);
  writeFileSync(getRegistryPath(env), '{broken', 'utf8');
  expectCode(() => readRegistry(env), 'invalid_state');
});

test('registry upsert rejects path and id conflicts without overwriting', (t) => {
  const { main, workspaceRoot } = createGitFixture(t);
  const base = createTempDir(t, 'sw registry ');
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  const entry = makeRegistryEntry(main, 'auth', path.join(workspaceRoot, 'auth'));
  upsertRegistryEntry(entry, env);
  expectCode(() => upsertRegistryEntry({ ...entry, path: path.join(base, 'other') }, env), 'invalid_state');
  expectCode(
    () => upsertRegistryEntry(makeRegistryEntry(path.join(base, 'other-main'), 'auth', entry.path), env),
    'invalid_state',
  );
  assert.deepEqual(readRegistry(env).workspaces, [entry]);
  assert.match(readFileSync(getRegistryPath(env), 'utf8'), /"version": 1/);
});
