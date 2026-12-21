import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../src/errors.ts';
import {
  getRegistryPath,
  makeRegistryEntry,
  readRegistry,
  registryId,
  upsertRegistryEntry,
  validateRegistry,
  writeRegistry,
} from '../src/registry.ts';

function expectCode(action: () => unknown, code: SwError['code']): void {
  assert.throws(action, (error) => error instanceof SwError && error.code === code);
}

test('registry missing is empty and SIMPLE_WORKSPACE_HOME overrides the default', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'sw registry '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  assert.equal(getRegistryPath(env), path.join(base, 'home', 'registry.json'));
  assert.deepEqual(readRegistry(env), { version: 1, workspaces: [] });
});

test('registry ids are full sha256 of mainRepoRoot NUL task and upsert is idempotent', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'sw registry '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  const entry = makeRegistryEntry(path.join(base, 'main'), 'auth', path.join(base, 'workspaces', 'auth'));
  assert.equal(entry.id, registryId(path.join(base, 'main'), 'auth'));
  assert.match(entry.id, /^[0-9a-f]{64}$/);
  upsertRegistryEntry(entry, env);
  upsertRegistryEntry(entry, env);
  assert.deepEqual(readRegistry(env).workspaces, [entry]);
  assert.deepEqual(readdirSync(path.dirname(getRegistryPath(env))).filter((name) => name.includes('.tmp')), []);
});

test('registry rejects corrupt JSON and invalid schema', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'sw registry '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  const entry = makeRegistryEntry(path.join(base, 'main'), 'auth', path.join(base, 'workspaces', 'auth'));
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
  for (const value of invalidValues) expectCode(() => validateRegistry(value), 'invalid_state');

  writeRegistry({ version: 1, workspaces: [entry] }, env);
  writeFileSync(getRegistryPath(env), '{broken', 'utf8');
  expectCode(() => readRegistry(env), 'invalid_state');
});

test('registry upsert rejects path and id conflicts without overwriting', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'sw registry '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { SIMPLE_WORKSPACE_HOME: path.join(base, 'home') };
  const entry = makeRegistryEntry(path.join(base, 'main'), 'auth', path.join(base, 'workspaces', 'auth'));
  upsertRegistryEntry(entry, env);
  expectCode(
    () => upsertRegistryEntry({ ...entry, path: path.join(base, 'other') }, env),
    'invalid_state',
  );
  expectCode(
    () => upsertRegistryEntry(makeRegistryEntry(path.join(base, 'other-main'), 'auth', entry.path), env),
    'invalid_state',
  );
  assert.deepEqual(readRegistry(env).workspaces, [entry]);
  assert.match(readFileSync(getRegistryPath(env), 'utf8'), /"version": 1/);
});
