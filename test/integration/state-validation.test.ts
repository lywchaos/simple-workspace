import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import type { Manifest, WorkspaceState } from '../../src/types.ts';
import { getStatus, readWorkspaceState } from '../../src/workspace.ts';
import { createGitFixture, initRepo, runGit } from './helpers.ts';

const TIMESTAMP = '2026-12-21T08:00:00.000Z';

function expectCode(action: () => unknown, code: SwError['code'], label?: string): void {
  assert.throws(action, (error) => error instanceof SwError && error.code === code, label);
}

function writeStateValue(workspaceDirectory: string, value: unknown): void {
  writeFileSync(
    path.join(workspaceDirectory, '.simple-workspace', 'state.json'),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

function createStateFixture(t: test.TestContext): {
  fixture: ReturnType<typeof createGitFixture>;
  workspaceDirectory: string;
  statePath: string;
  state: WorkspaceState;
} {
  const fixture = createGitFixture(t);
  const workspaceDirectory = path.join(fixture.workspaceRoot, 'auth');
  const stateDirectory = path.join(workspaceDirectory, '.simple-workspace');
  mkdirSync(stateDirectory, { recursive: true });
  initRepo(path.join(workspaceDirectory, 'main'), 'ws/auth/main');
  initRepo(path.join(workspaceDirectory, 'repos', 'api'), 'ws/auth/api');
  const state: WorkspaceState = {
    version: 1,
    mode: 'create',
    task: 'auth',
    status: 'created',
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    history: [{ from: null, to: 'created', at: TIMESTAMP }],
    repos: [
      { name: 'main', role: 'primary', path: 'main', url: '.', branch: 'ws/auth/main', ref: 'main' },
      {
        name: 'api',
        role: 'dependency',
        path: 'repos/api',
        url: '../api repo',
        branch: 'ws/auth/api',
        ref: 'main',
      },
    ],
  };
  const statePath = path.join(stateDirectory, 'state.json');
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return { fixture, workspaceDirectory, statePath, state };
}

test('valid state round-trips and status reads real repository metadata', (t) => {
  const { fixture, workspaceDirectory, state } = createStateFixture(t);
  assert.deepEqual(readWorkspaceState(workspaceDirectory), state);

  const manifest: Manifest = { version: 1, workspaceRoot: fixture.workspaceRoot, repos: [] };
  const status = getStatus(fixture.main, manifest, 'auth');
  assert.equal(status.workspaces.length, 1);
  assert.equal(status.workspaces[0].status, 'created');
  assert.equal(status.workspaces[0].repos.length, 2);
  const main = status.workspaces[0].repos.find((repo) => repo.name === 'main');
  const api = status.workspaces[0].repos.find((repo) => repo.name === 'api');
  assert.ok(main !== undefined);
  assert.ok(api !== undefined);
  assert.equal(main.exists, true);
  assert.equal(main.branch, 'ws/auth/main');
  assert.equal(main.dirty, false);
  assert.equal(api.exists, true);
  assert.equal(api.branch, 'ws/auth/api');
  assert.equal(api.ahead, null);
  assert.equal(api.behind, null);

  rmSync(path.join(workspaceDirectory, 'repos', 'api'), { recursive: true });
  const missing = getStatus(fixture.main, manifest, 'auth').workspaces[0].repos.find((repo) => repo.name === 'api');
  assert.ok(missing !== undefined);
  assert.equal(missing.exists, false);
  assert.equal(missing.branch, null);
  assert.equal(missing.commit, null);
  assert.equal(missing.dirty, null);
  assert.equal(missing.ahead, null);
  assert.equal(missing.behind, null);
  assert.equal(missing.expectedBranch, 'ws/auth/api');
});

test('state validation rejects malformed fields, history, and repository invariants', (t) => {
  const { workspaceDirectory, state } = createStateFixture(t);
  const main = state.repos[0];
  const api = state.repos[1];
  const invalidValues: Array<{ name: string; value: unknown }> = [
    { name: 'null state', value: null },
    { name: 'array state', value: [] },
    { name: 'unknown state field', value: { ...state, extra: true } },
    { name: 'unsupported version', value: { ...state, version: 2 } },
    { name: 'invalid mode', value: { ...state, mode: 'unknown' } },
    { name: 'task mismatch', value: { ...state, task: 'other' } },
    { name: 'invalid status', value: { ...state, status: 'paused' } },
    { name: 'invalid timestamp', value: { ...state, createdAt: 'yesterday' } },
    { name: 'empty history', value: { ...state, history: [] } },
    { name: 'unknown history field', value: { ...state, history: [{ ...state.history[0], extra: true }] } },
    {
      name: 'history must start at creation',
      value: { ...state, history: [{ from: 'active', to: 'created', at: TIMESTAMP }] },
    },
    {
      name: 'illegal history transition',
      value: {
        ...state,
        status: 'done',
        history: [...state.history, { from: 'created', to: 'done', at: TIMESTAMP }],
      },
    },
    { name: 'history must end at current status', value: { ...state, status: 'active' } },
    { name: 'empty repositories', value: { ...state, repos: [] } },
    { name: 'duplicate repository names', value: { ...state, repos: [main, api, api] } },
    { name: 'unknown repository field', value: { ...state, repos: [{ ...main, extra: true }, api] } },
    { name: 'invalid repository role', value: { ...state, repos: [{ ...main, role: 'other' }, api] } },
    { name: 'primary must be named main', value: { ...state, repos: [{ ...main, name: 'api' }, api] } },
    { name: 'missing primary', value: { ...state, repos: [api] } },
    { name: 'create primary path escape', value: { ...state, repos: [{ ...main, path: '../outside' }, api] } },
    { name: 'create primary branch mismatch', value: { ...state, repos: [{ ...main, branch: 'main' }, api] } },
    { name: 'dependency path escape', value: { ...state, repos: [main, { ...api, path: '../outside' }] } },
    { name: 'invalid dependency ref', value: { ...state, repos: [main, { ...api, ref: 'bad..ref' }] } },
    { name: 'empty repository url', value: { ...state, repos: [main, { ...api, url: ' ' }] } },
    { name: 'empty primary ref', value: { ...state, repos: [{ ...main, ref: '' }, api] } },
    { name: 'invalid repository branch', value: { ...state, repos: [main, { ...api, branch: 'bad..branch' }] } },
  ];

  for (const { name, value } of invalidValues) {
    writeStateValue(workspaceDirectory, value);
    expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state', name);
  }
});

test('missing, corrupt, and non-file state use stable error codes', (t) => {
  const { workspaceDirectory, statePath } = createStateFixture(t);

  rmSync(statePath);
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');

  writeFileSync(statePath, '{broken', 'utf8');
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');

  rmSync(statePath);
  mkdirSync(statePath);
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');

  const stateDirectory = path.dirname(statePath);
  rmSync(stateDirectory, { recursive: true });
  writeFileSync(stateDirectory, 'not a directory\n', 'utf8');
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');
});

test('state storage rejects symlinked workspaces, state directories, and state files', (t) => {
  const { fixture, workspaceDirectory, statePath } = createStateFixture(t);
  const stateDirectory = path.dirname(statePath);
  const realStateDirectory = path.join(workspaceDirectory, '.state-real');
  renameSync(stateDirectory, realStateDirectory);
  symlinkSync(realStateDirectory, stateDirectory, 'dir');
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');
  unlinkSync(stateDirectory);
  renameSync(realStateDirectory, stateDirectory);

  const realStateFile = path.join(stateDirectory, 'state.real.json');
  renameSync(statePath, realStateFile);
  symlinkSync(realStateFile, statePath);
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');
  unlinkSync(statePath);
  renameSync(realStateFile, statePath);

  const outside = path.join(fixture.base, 'outside-workspace');
  mkdirSync(outside);
  const linkedWorkspace = path.join(fixture.workspaceRoot, 'linked-auth');
  symlinkSync(outside, linkedWorkspace, 'dir');
  expectCode(() => readWorkspaceState(linkedWorkspace), 'invalid_state');
});

test('repository symlinks cannot escape the workspace', (t) => {
  const { fixture, workspaceDirectory, state } = createStateFixture(t);
  const outside = path.join(fixture.base, 'outside-repo');
  mkdirSync(outside);
  const apiPath = path.join(workspaceDirectory, 'repos', 'api');
  const realApiPath = path.join(workspaceDirectory, 'repos', 'api-real');
  renameSync(apiPath, realApiPath);
  symlinkSync(outside, apiPath, 'dir');
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');
  assert.deepEqual(readWorkspaceState(workspaceDirectory, false), state);
  unlinkSync(apiPath);
  renameSync(realApiPath, apiPath);

  const mainPath = path.join(workspaceDirectory, 'main');
  const realMainPath = path.join(workspaceDirectory, 'main-real');
  renameSync(mainPath, realMainPath);
  symlinkSync(outside, mainPath, 'dir');
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');
});

test('status ignores temporary workspaces but rejects corrupt visible state', (t) => {
  const { fixture, workspaceDirectory } = createStateFixture(t);
  const temporary = path.join(fixture.workspaceRoot, '.ghost.tmp-123');
  mkdirSync(path.join(temporary, '.simple-workspace'), { recursive: true });
  writeFileSync(path.join(temporary, '.simple-workspace', 'state.json'), '{broken', 'utf8');
  const manifest: Manifest = { version: 1, workspaceRoot: fixture.workspaceRoot, repos: [] };
  assert.equal(getStatus(fixture.main, manifest).workspaces.length, 1);
  assert.equal(getStatus(fixture.main, manifest, 'auth').workspaces.length, 1);

  const broken = path.join(fixture.workspaceRoot, 'broken');
  mkdirSync(path.join(broken, '.simple-workspace'), { recursive: true });
  writeFileSync(path.join(broken, '.simple-workspace', 'state.json'), '{broken', 'utf8');
  expectCode(() => getStatus(fixture.main, manifest), 'invalid_state');
  expectCode(() => getStatus(fixture.main, manifest, 'unknown'), 'workspace_not_found');
  assert.equal(existsSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json')), true);
});

test('adopt primary branch and detached ref invariants reject tampering', (t) => {
  const { fixture, workspaceDirectory } = createStateFixture(t);
  rmSync(workspaceDirectory, { recursive: true });
  mkdirSync(path.join(workspaceDirectory, '.simple-workspace'), { recursive: true });
  const worktree = path.join(fixture.base, 'adopted-worktree');
  runGit(fixture.main, 'worktree', 'add', '-q', '-b', 'feature/view', worktree, 'HEAD');
  const state: WorkspaceState = {
    version: 1,
    mode: 'adopt',
    task: 'auth',
    status: 'created',
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    history: [{ from: null, to: 'created', at: TIMESTAMP }],
    repos: [
      {
        name: 'main',
        role: 'primary',
        path: worktree,
        url: '.',
        branch: 'feature/view',
        ref: 'feature/view',
      },
    ],
  };
  writeStateValue(workspaceDirectory, state);
  assert.deepEqual(readWorkspaceState(workspaceDirectory), state);

  writeStateValue(workspaceDirectory, {
    ...state,
    repos: [{ ...state.repos[0], ref: 'feature/other' }],
  });
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');

  runGit(worktree, 'checkout', '-q', '--detach');
  const commit = runGit(worktree, 'rev-parse', 'HEAD');
  const detached: WorkspaceState = {
    ...state,
    repos: [{ ...state.repos[0], branch: null, ref: commit }],
  };
  writeStateValue(workspaceDirectory, detached);
  assert.deepEqual(readWorkspaceState(workspaceDirectory), detached);

  writeStateValue(workspaceDirectory, {
    ...detached,
    repos: [{ ...detached.repos[0], ref: 'deadbeef' }],
  });
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');

  writeStateValue(workspaceDirectory, {
    ...state,
    repos: [{ ...state.repos[0], path: 'relative-worktree' }],
  });
  expectCode(() => readWorkspaceState(workspaceDirectory), 'invalid_state');
  assert.equal(readFileSync(path.join(workspaceDirectory, '.simple-workspace', 'state.json'), 'utf8').length > 0, true);
});
