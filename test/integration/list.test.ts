import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { main } from '../../src/cli.ts';
import { registryId } from '../../src/registry.ts';
import type { ListData, ListEntry, Registry } from '../../src/types.ts';
import { createGitFixture } from './helpers.ts';
import type { GitFixture } from './helpers.ts';

interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string };
}

interface CliFixture extends GitFixture {
  registryHome: string;
}

function captureStream(): { stream: NodeJS.WriteStream; read: () => string } {
  let text = '';
  const stream = {
    write(chunk: string | Uint8Array): boolean {
      text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    },
  } as NodeJS.WriteStream;
  return { stream, read: () => text };
}

function createCliFixture(t: test.TestContext): CliFixture {
  const fixture = createGitFixture(t);
  const registryHome = path.join(fixture.base, 'registry-home');
  mkdirSync(registryHome, { recursive: true });
  return { ...fixture, registryHome };
}

function runCli(fixture: CliFixture, cwd: string, ...args: string[]): CliResult {
  const stdout = captureStream();
  const stderr = captureStream();
  const previousHome = process.env.SIMPLE_WORKSPACE_HOME;
  process.env.SIMPLE_WORKSPACE_HOME = fixture.registryHome;
  try {
    const status = main(args, cwd, stdout.stream, stderr.stream);
    return { status, stdout: stdout.read(), stderr: stderr.read() };
  } finally {
    if (previousHome === undefined) delete process.env.SIMPLE_WORKSPACE_HOME;
    else process.env.SIMPLE_WORKSPACE_HOME = previousHome;
  }
}

function success<T>(result: CliResult): T {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const envelope = JSON.parse(result.stdout) as Envelope<T>;
  assert.equal(envelope.ok, true);
  assert.ok(envelope.data !== undefined);
  return envelope.data;
}

function failure(result: CliResult, code: string): void {
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.equal(result.stdout, '');
  const envelope = JSON.parse(result.stderr) as Envelope<never>;
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error?.code, code);
  assert.equal(envelope.data, undefined);
}

function statePath(fixture: GitFixture, task: string): string {
  return path.join(fixture.workspaceRoot, task, '.simple-workspace', 'state.json');
}

function list(fixture: CliFixture, cwd: string): ListData {
  return success<ListData>(runCli(fixture, cwd, 'list', '--json'));
}

function workspace(listed: ListData, task: string): ListEntry {
  const entry = listed.workspaces.find((candidate) => candidate.task === task);
  assert.ok(entry !== undefined, `missing list entry for ${task}`);
  return entry;
}

function assertStale(entry: ListEntry): void {
  assert.equal(entry.stale, true);
  assert.equal(entry.mode, null);
  assert.equal(entry.status, null);
  assert.equal(entry.primaryPath, null);
  assert.equal(entry.updatedAt, null);
  assert.equal(entry.error?.code, 'invalid_state');
}

test('list marks missing and corrupt sidecars stale without blocking valid entries', (t) => {
  const fixture = createCliFixture(t);
  success(runCli(fixture, fixture.main, 'init', '--json'));
  for (const task of ['missing', 'corrupt', 'valid']) {
    success(runCli(fixture, fixture.main, 'create', task, '--json'));
  }
  rmSync(statePath(fixture, 'missing'));
  writeFileSync(statePath(fixture, 'corrupt'), '{broken', 'utf8');

  const nonGit = path.join(fixture.base, 'list cwd');
  mkdirSync(nonGit);
  const listed = list(fixture, nonGit);

  assert.deepEqual(
    listed.workspaces.map((entry) => entry.task),
    ['corrupt', 'missing', 'valid'],
  );
  for (const task of ['corrupt', 'missing']) assertStale(workspace(listed, task));
  const valid = workspace(listed, 'valid');
  assert.equal(valid.stale, false);
  assert.equal(valid.mode, 'create');
  assert.equal(valid.status, 'created');
});

test('list does not inspect repository paths or require Git access', (t) => {
  const fixture = createCliFixture(t);
  success(runCli(fixture, fixture.main, 'init', '--json'));
  success(runCli(fixture, fixture.main, 'add', 'api', path.relative(fixture.main, fixture.api), '--json'));
  success(runCli(fixture, fixture.main, 'create', 'auth', '--json'));
  success(runCli(fixture, fixture.main, 'clone', 'auth', 'api', '--json'));

  const repos = path.join(fixture.workspaceRoot, 'auth', 'repos');
  chmodSync(repos, 0);
  try {
    const nonGit = path.join(fixture.base, 'list without repo access');
    mkdirSync(nonGit);
    const listed = list(fixture, nonGit);
    assert.equal(listed.workspaces.length, 1);
    const entry = workspace(listed, 'auth');
    assert.equal(entry.stale, false);
    assert.equal(entry.status, 'created');
  } finally {
    chmodSync(repos, 0o755);
  }
});

test('list surfaces a corrupt registry as a top-level invalid_state error', (t) => {
  const fixture = createCliFixture(t);
  writeFileSync(path.join(fixture.registryHome, 'registry.json'), '{broken', 'utf8');

  failure(runCli(fixture, fixture.base, 'list', '--json'), 'invalid_state');
});

test('list marks registry and sidecar task identity mismatches stale', (t) => {
  const fixture = createCliFixture(t);
  success(runCli(fixture, fixture.main, 'init', '--json'));
  success(runCli(fixture, fixture.main, 'create', 'auth', '--json'));

  const registryPath = path.join(fixture.registryHome, 'registry.json');
  const registry = JSON.parse(readFileSync(registryPath, 'utf8')) as Registry;
  const [entry] = registry.workspaces;
  assert.ok(entry !== undefined);
  entry.task = 'other';
  entry.id = registryId(entry.mainRepoRoot, 'other');
  writeFileSync(registryPath, JSON.stringify(registry), 'utf8');

  const listed = list(fixture, fixture.base);
  assert.equal(listed.workspaces.length, 1);
  assertStale(workspace(listed, 'other'));
});
