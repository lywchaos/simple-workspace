import assert from 'node:assert/strict';
import test from 'node:test';
import { SwError } from '../../src/errors.ts';
import {
  WORKSPACE_STATUSES,
  applyTransition,
  assertTransition,
  canTransition,
  isWorkspaceStatus,
} from '../../src/state-machine.ts';
import type { WorkspaceState, WorkspaceStatus } from '../../src/types.ts';

const TRANSITION_MATRIX: Record<WorkspaceStatus, readonly WorkspaceStatus[]> = {
  created: ['active', 'canceled'],
  active: ['done', 'canceled'],
  done: [],
  canceled: [],
};

function stateAt(status: WorkspaceStatus): WorkspaceState {
  const createdAt = '2026-12-21T08:00:00.000Z';
  const activeAt = '2026-12-21T08:05:00.000Z';
  const history: WorkspaceState['history'] = [{ from: null, to: 'created', at: createdAt }];
  if (status !== 'created') history.push({ from: 'created', to: 'active', at: activeAt });
  if (status === 'done' || status === 'canceled') {
    history.push({ from: 'active', to: status, at: '2026-12-21T09:00:00.000Z' });
  }

  return {
    version: 1,
    mode: 'create',
    task: 'auth',
    status,
    createdAt,
    updatedAt: history.at(-1)?.at ?? createdAt,
    history,
    repos: [
      {
        name: 'api',
        role: 'dependency',
        path: '/workspaces/auth/repos/api',
        url: '../api',
        branch: 'ws/auth/api',
        ref: 'main',
      },
    ],
  };
}

function isInvalidTransition(error: unknown, from: WorkspaceStatus, to: WorkspaceStatus): boolean {
  return (
    error instanceof SwError &&
    error.code === 'invalid_transition' &&
    error.message.includes('auth') &&
    error.message.includes(`from ${from} to ${to}`)
  );
}

test('workspace statuses are limited to the four MVP states', () => {
  assert.deepEqual(WORKSPACE_STATUSES, ['created', 'active', 'done', 'canceled']);
  for (const status of WORKSPACE_STATUSES) assert.equal(isWorkspaceStatus(status), true);
  for (const value of ['paused', 'cleaning', 'cleaned', 'abandoned', '', null, undefined, 1]) {
    assert.equal(isWorkspaceStatus(value), false);
  }
});

test('canTransition implements the complete 4x4 lifecycle matrix', () => {
  for (const from of WORKSPACE_STATUSES) {
    for (const to of WORKSPACE_STATUSES) {
      assert.equal(canTransition(from, to), TRANSITION_MATRIX[from].includes(to), `${from} -> ${to}`);
    }
  }
});

test('assertTransition accepts exactly the matrix entries and reports every rejected transition', () => {
  for (const from of WORKSPACE_STATUSES) {
    for (const to of WORKSPACE_STATUSES) {
      const action = (): void => assertTransition(from, to, 'auth');
      if (TRANSITION_MATRIX[from].includes(to)) {
        assert.doesNotThrow(action, `${from} -> ${to}`);
      } else {
        assert.throws(action, (error) => isInvalidTransition(error, from, to), `${from} -> ${to}`);
      }
    }
  }
});

test('applyTransition returns a new state and history for every legal transition', () => {
  const at = '2026-12-21T10:00:00.000Z';
  for (const from of WORKSPACE_STATUSES) {
    for (const to of TRANSITION_MATRIX[from]) {
      const state = stateAt(from);
      const snapshot = structuredClone(state);
      Object.freeze(state.history);
      Object.freeze(state);

      const next = applyTransition(state, to, at);

      assert.deepEqual(state, snapshot, `input mutated for ${from} -> ${to}`);
      assert.notEqual(next, state, `state reused for ${from} -> ${to}`);
      assert.notEqual(next.history, state.history, `history reused for ${from} -> ${to}`);
      assert.deepEqual(next, {
        ...snapshot,
        status: to,
        updatedAt: at,
        history: [...snapshot.history, { from, to, at }],
      });
    }
  }
});

test('applyTransition rejects every illegal matrix entry without mutating state', () => {
  const at = '2026-12-21T10:00:00.000Z';
  for (const from of WORKSPACE_STATUSES) {
    for (const to of WORKSPACE_STATUSES) {
      if (TRANSITION_MATRIX[from].includes(to)) continue;
      const state = stateAt(from);
      const snapshot = structuredClone(state);
      Object.freeze(state.history);
      Object.freeze(state);

      assert.throws(
        () => applyTransition(state, to, at),
        (error) => isInvalidTransition(error, from, to),
        `${from} -> ${to}`,
      );
      assert.deepEqual(state, snapshot, `input mutated for rejected ${from} -> ${to}`);
    }
  }
});
