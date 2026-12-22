import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveGitSource } from '../../src/workspace.ts';

test('resolveGitSource preserves remote and scp-like URLs verbatim', () => {
  const remoteUrls = [
    'localhost:/path/repo',
    'host:path/repo',
    'user@host:path/repo',
    'ssh://host/path/repo',
    'git://host/repo.git',
    'https://example.com/repo.git',
    'file:///tmp/repo',
    'custom+scheme://host/repo',
  ];
  for (const url of remoteUrls) assert.equal(resolveGitSource('/main', url), url);
});

test('resolveGitSource resolves local paths against the main repository', () => {
  const cases: Array<[string, string]> = [
    ['repo', '/main/repo'],
    ['./repo', '/main/repo'],
    ['../local repo', '/local repo'],
    ['nested/repo', '/main/nested/repo'],
    ['/absolute/repo', '/absolute/repo'],
    ['./repo:name', '/main/repo:name'],
    ['dir/repo:name', '/main/dir/repo:name'],
  ];
  for (const [input, expected] of cases) assert.equal(resolveGitSource('/main', input), expected);
});

test('resolveGitSource treats Windows drive paths as local paths', () => {
  for (const input of ['C:\\repo', 'C:/repo']) {
    assert.equal(resolveGitSource('/main', input), path.resolve('/main', input));
  }
});
