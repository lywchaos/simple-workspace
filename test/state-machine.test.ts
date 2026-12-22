import assert from 'node:assert/strict';
import test from 'node:test';
import { SwError } from '../src/errors.ts';
import { WORKSPACE_STATUSES, applyTransition, canTransition, isWorkspaceStatus } from '../src/state-machine.ts';
import type { WorkspaceState } from '../src/types.ts';

function createdAt(): WorkspaceState {
  return {
    version: 1,
    mode: 'create',
    task: 'auth',
    status: 'created',
    createdAt: '2026-12-21T08:00:00.000Z',
    updatedAt: '2026-12-21T08:00:00.000Z',
    history: [{ from: null, to: 'created', at: '2026-12-21T08:00:00.000Z' }],
    repos: [],
  };
}

test('workspace statuses are limited to the four MVP states', () => {
  assert.deepEqual(WORKSPACE_STATUSES, ['created', 'active', 'done', 'canceled']);
  for (const status of WORKSPACE_STATUSES) assert.equal(isWorkspaceStatus(status), true);
  for (const status of ['paused', 'cleaning', 'cleaned', 'abandoned', null]) {
    assert.equal(isWorkspaceStatus(status), false);
  }
});

test('transition table matches the frozen lifecycle', () => {
  assert.equal(canTransition('created', 'active'), true);
  assert.equal(canTransition('created', 'canceled'), true);
  assert.equal(canTransition('active', 'done'), true);
  assert.equal(canTransition('active', 'canceled'), true);
  assert.equal(canTransition('created', 'done'), false);
  assert.equal(canTransition('active', 'active'), false);
  assert.equal(canTransition('done', 'active'), false);
  assert.equal(canTransition('canceled', 'active'), false);
});

test('applyTransition appends history without mutating the input', () => {
  const state = createdAt();
  const snapshot = structuredClone(state);
  const active = applyTransition(state, 'active', '2026-12-21T08:05:00.000Z');
  assert.deepEqual(state, snapshot);
  assert.equal(active.status, 'active');
  assert.equal(active.updatedAt, '2026-12-21T08:05:00.000Z');
  assert.deepEqual(active.history.at(-1), { from: 'created', to: 'active', at: '2026-12-21T08:05:00.000Z' });
});

test('illegal transitions throw and leave state untouched', () => {
  const state = { ...createdAt(), status: 'done' as const };
  const snapshot = structuredClone(state);
  assert.throws(
    () => applyTransition(state, 'active'),
    (error) =>
      error instanceof SwError && error.code === 'invalid_transition' && error.message.includes('from done to active'),
  );
  assert.deepEqual(state, snapshot);
});
