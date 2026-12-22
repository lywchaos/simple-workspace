import assert from 'node:assert/strict';
import test from 'node:test';
import { SwError, isSwError, toSwError } from '../../src/errors.ts';
import type { SwErrorCode } from '../../src/errors.ts';

const NON_USAGE_CODES: SwErrorCode[] = [
  'not_in_git_repo',
  'manifest_not_found',
  'invalid_manifest',
  'invalid_task',
  'invalid_ref',
  'repo_exists',
  'repo_not_found',
  'workspace_exists',
  'workspace_not_found',
  'invalid_state',
  'invalid_transition',
  'branch_exists',
  'git_error',
  'io_error',
  'rollback_failed',
];

test('SwError maps usage errors to exit code 2 and other domain errors to exit code 1', () => {
  const cause = new Error('root cause');
  const usage = new SwError('usage_error', 'bad usage', cause);
  assert.ok(usage instanceof Error);
  assert.equal(usage.name, 'SwError');
  assert.equal(usage.code, 'usage_error');
  assert.equal(usage.message, 'bad usage');
  assert.equal(usage.exitCode, 2);
  assert.equal(usage.cause, cause);

  for (const code of NON_USAGE_CODES) {
    const error = new SwError(code, 'failure');
    assert.equal(error.code, code);
    assert.equal(error.exitCode, 1, code);
  }
});

test('isSwError recognizes only SwError instances', () => {
  assert.equal(isSwError(new SwError('io_error', 'failure')), true);
  for (const value of [new Error('failure'), { name: 'SwError', code: 'io_error' }, null, undefined, 'io_error']) {
    assert.equal(isSwError(value), false);
  }
});

test('toSwError returns an existing SwError unchanged', () => {
  const original = new SwError('invalid_manifest', 'bad manifest');
  assert.equal(toSwError(original), original);
  assert.equal(toSwError(original, 'git_error'), original);
});

test('toSwError wraps Error values with the default io_error mapping and cause', () => {
  const original = new Error('disk failed');
  const wrapped = toSwError(original);
  assert.ok(wrapped instanceof SwError);
  assert.equal(wrapped.code, 'io_error');
  assert.equal(wrapped.exitCode, 1);
  assert.equal(wrapped.message, 'disk failed');
  assert.equal(wrapped.cause, original);
});

test('toSwError supports custom fallback codes and stringifies non-Error values', () => {
  const wrapped = toSwError(new Error('clone failed'), 'git_error');
  assert.equal(wrapped.code, 'git_error');
  assert.equal(wrapped.exitCode, 1);

  const usage = toSwError('bad command', 'usage_error');
  assert.equal(usage.code, 'usage_error');
  assert.equal(usage.exitCode, 2);
  assert.equal(usage.message, 'bad command');
  assert.equal(usage.cause, 'bad command');

  for (const value of ['failure', 42, false, null, undefined]) {
    const error = toSwError(value);
    assert.equal(error.message, String(value));
    assert.equal(error.cause, value);
  }
});
