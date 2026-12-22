import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGitEnvironment } from '../../src/git.ts';

test('buildGitEnvironment adds noninteractive defaults without mutating the source', () => {
  const source: NodeJS.ProcessEnv = { PATH: '/bin', HOME: '/home/test' };
  const snapshot = { ...source };
  Object.freeze(source);

  const env = buildGitEnvironment(source);

  assert.deepEqual(env, {
    PATH: '/bin',
    HOME: '/home/test',
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
    SSH_ASKPASS_REQUIRE: 'never',
  });
  assert.notEqual(env, source);
  assert.deepEqual(source, snapshot);
});

test('buildGitEnvironment preserves an explicit SSH command and overrides interactive settings', () => {
  const source: NodeJS.ProcessEnv = {
    PATH: '/bin',
    GIT_SSH_COMMAND: 'ssh -i /tmp/key -o StrictHostKeyChecking=no',
    GIT_SSH: '/tools/plink',
    GIT_SSH_VARIANT: 'plink',
    GIT_TERMINAL_PROMPT: '1',
    SSH_ASKPASS_REQUIRE: 'always',
  };
  const snapshot = { ...source };
  Object.freeze(source);

  const env = buildGitEnvironment(source);

  assert.equal(env.GIT_SSH_COMMAND, source.GIT_SSH_COMMAND);
  assert.equal(env.GIT_SSH, '/tools/plink');
  assert.equal(env.GIT_SSH_VARIANT, 'plink');
  assert.equal(env.PATH, '/bin');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.SSH_ASKPASS_REQUIRE, 'never');
  assert.deepEqual(source, snapshot);
});

test('buildGitEnvironment falls back from blank SSH commands to GIT_SSH', () => {
  for (const command of ['', '   ']) {
    const env = buildGitEnvironment({
      GIT_SSH_COMMAND: command,
      GIT_SSH: '/tools/plink',
      GIT_SSH_VARIANT: 'putty',
    });
    assert.equal(env.GIT_SSH_COMMAND, '/tools/plink -batch');
  }
});

test('buildGitEnvironment selects batch options from case-insensitive SSH variants', () => {
  const cases: Array<[NodeJS.ProcessEnv, string]> = [
    [{ GIT_SSH: '/tools/ssh' }, '/tools/ssh -o BatchMode=yes'],
    [{ GIT_SSH: '/tools/ssh', GIT_SSH_VARIANT: '' }, '/tools/ssh -o BatchMode=yes'],
    [{ GIT_SSH: '/tools/ssh', GIT_SSH_VARIANT: 'unknown' }, '/tools/ssh -o BatchMode=yes'],
    [{ GIT_SSH: '/tools/plink', GIT_SSH_VARIANT: 'plink' }, '/tools/plink -batch'],
    [{ GIT_SSH: '/tools/plink', GIT_SSH_VARIANT: 'PLINK' }, '/tools/plink -batch'],
    [{ GIT_SSH: '/tools/putty', GIT_SSH_VARIANT: 'PuTTY' }, '/tools/putty -batch'],
    [{ GIT_SSH: '/tools/tortoise', GIT_SSH_VARIANT: 'tortoiseplink' }, '/tools/tortoise -batch'],
  ];
  for (const [source, expected] of cases) assert.equal(buildGitEnvironment(source).GIT_SSH_COMMAND, expected);
});

test('buildGitEnvironment uses the OpenSSH default when both SSH settings are blank', () => {
  for (const source of [{}, { GIT_SSH_COMMAND: ' ', GIT_SSH: '\t' }]) {
    const env = buildGitEnvironment(source);
    assert.equal(env.GIT_SSH_COMMAND, 'ssh -o BatchMode=yes');
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(env.SSH_ASKPASS_REQUIRE, 'never');
  }
});
