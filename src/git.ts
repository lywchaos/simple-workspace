import { spawnSync } from 'node:child_process';
import { realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SwError } from './errors.ts';
import type { RepoRole, RepoStatus } from './types.ts';

interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface WorktreeRecord {
  path: string;
  head: string;
  branch: string | null;
  prunable: boolean;
  bare: boolean;
}

function withoutTrailingNewline(value: string): string {
  return value.replace(/\r?\n$/, '');
}

function canonicalPath(target: string): string {
  const absolute = path.resolve(target);
  try {
    return realpathSync(absolute);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENAMETOOLONG') return absolute;
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot resolve path ${absolute}: ${message}`, error);
  }
}

function isSameOrInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isPermissionFailure(detail: string): boolean {
  return /permission denied|EACCES|EPERM/i.test(detail);
}

export function buildGitEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const existingSshCommand = source.GIT_SSH_COMMAND;
  let sshCommand: string;
  if (existingSshCommand !== undefined && existingSshCommand.trim().length > 0) {
    sshCommand = existingSshCommand;
  } else if (source.GIT_SSH !== undefined && source.GIT_SSH.trim().length > 0) {
    const variant = source.GIT_SSH_VARIANT?.toLowerCase();
    const batchOption =
      variant === 'plink' || variant === 'putty' || variant === 'tortoiseplink' ? '-batch' : '-o BatchMode=yes';
    sshCommand = `${source.GIT_SSH} ${batchOption}`;
  } else {
    sshCommand = 'ssh -o BatchMode=yes';
  }
  return {
    ...source,
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: sshCommand,
    SSH_ASKPASS_REQUIRE: 'never',
  };
}

function executeGit(args: string[], cwd: string): GitResult {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 10 * 1024 * 1024,
    env: buildGitEnvironment(),
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR') {
      throw new SwError(
        'io_error',
        `cannot access Git working directory ${cwd}: ${result.error.message}`,
        result.error,
      );
    }
    throw new SwError('git_error', `failed to run git ${args.join(' ')}: ${result.error.message}`, result.error);
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function gitFailure(args: string[], result: GitResult): SwError {
  const detail = result.stderr.trim() || `exit status ${result.status ?? 'unknown'}`;
  const code = isPermissionFailure(detail) ? 'io_error' : 'git_error';
  return new SwError(code, `git ${args.join(' ')} failed: ${detail}`);
}

export function runGit(args: string[], cwd: string): string {
  const result = executeGit(args, cwd);
  if (result.status !== 0) throw gitFailure(args, result);
  return withoutTrailingNewline(result.stdout);
}

function parseWorktreeRecords(output: string): WorktreeRecord[] {
  const records: WorktreeRecord[] = [];
  let current: WorktreeRecord | undefined;
  const finish = (): void => {
    if (current !== undefined) records.push(current);
    current = undefined;
  };
  for (const line of output.split(/\r?\n/)) {
    if (line === '') {
      finish();
      continue;
    }
    if (line.startsWith('worktree ')) {
      finish();
      current = { path: line.slice('worktree '.length), head: '', branch: null, prunable: false, bare: false };
    } else if (line.startsWith('HEAD ') && current !== undefined) {
      current.head = line.slice('HEAD '.length);
    } else if (line.startsWith('branch ') && current !== undefined) {
      current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    } else if (line === 'detached' && current !== undefined) {
      current.branch = null;
    } else if (line.startsWith('prunable') && current !== undefined) {
      current.prunable = true;
    } else if (line === 'bare' && current !== undefined) {
      current.bare = true;
    }
  }
  finish();
  return records;
}

export function getWorktreeRecords(startDirectory: string): WorktreeRecord[] {
  const result = executeGit(['worktree', 'list', '--porcelain'], startDirectory);
  if (result.status !== 0) throw gitFailure(['worktree', 'list', '--porcelain'], result);
  return parseWorktreeRecords(result.stdout);
}

export function findMainRepoRoot(startDirectory: string): string {
  let records: WorktreeRecord[];
  try {
    records = getWorktreeRecords(startDirectory);
  } catch (error) {
    if (error instanceof SwError && error.code === 'git_error') {
      throw new SwError('not_in_git_repo', `not inside a Git repository: ${startDirectory}`, error);
    }
    throw error;
  }
  const main = records[0];
  if (main === undefined) {
    throw new SwError('not_in_git_repo', `not inside a Git repository: ${startDirectory}`);
  }
  return canonicalPath(main.path);
}

export function getWorktreeRecord(repoRoot: string, worktreePath: string): WorktreeRecord | undefined {
  const absolutePath = canonicalPath(worktreePath);
  return getWorktreeRecords(repoRoot).find((record) => canonicalPath(record.path) === absolutePath);
}

export function inspectLinkedWorktree(targetPath: string): { mainRoot: string; record: WorktreeRecord } {
  let records: WorktreeRecord[];
  try {
    records = getWorktreeRecords(targetPath);
  } catch (error) {
    if (error instanceof SwError && error.code === 'git_error') {
      throw new SwError('invalid_state', `not a registered Git worktree: ${targetPath}`, error);
    }
    throw error;
  }
  const main = records[0];
  const absolutePath = canonicalPath(targetPath);
  const record = records
    .map((entry) => ({ entry, path: canonicalPath(entry.path) }))
    .filter((candidate) => isSameOrInside(candidate.path, absolutePath))
    .sort((left, right) => right.path.length - left.path.length)[0]?.entry;
  if (
    main === undefined ||
    record === undefined ||
    record.bare ||
    record.prunable ||
    canonicalPath(record.path) === canonicalPath(main.path)
  ) {
    throw new SwError('invalid_state', `target is not a registered linked worktree: ${targetPath}`);
  }
  return { mainRoot: canonicalPath(main.path), record };
}

export function requireWorktreeRegistration(repoRoot: string, worktreePath: string): WorktreeRecord {
  const record = getWorktreeRecord(repoRoot, worktreePath);
  if (record === undefined || record.prunable) {
    throw new SwError('invalid_state', `worktree registration is missing or prunable: ${worktreePath}`);
  }
  return record;
}

export function branchExists(repoRoot: string, branch: string): boolean {
  const result = executeGit(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], repoRoot);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw gitFailure(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], result);
}

export function resolveCommitish(repoRoot: string, ref: string): string {
  try {
    return runGit(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], repoRoot);
  } catch (error) {
    if (error instanceof SwError && error.code === 'git_error') {
      throw new SwError('invalid_ref', `cannot resolve ${ref} to a commit`, error);
    }
    throw error;
  }
}

export function assertBranchName(repoRoot: string, branch: string): void {
  try {
    runGit(['check-ref-format', '--branch', branch], repoRoot);
  } catch (error) {
    if (error instanceof SwError && error.code === 'git_error') {
      throw new SwError('invalid_ref', `invalid Git branch name: ${branch}`, error);
    }
    throw error;
  }
}

function refExists(repoRoot: string, ref: string): boolean {
  const result = executeGit(['show-ref', '--verify', '--quiet', ref], repoRoot);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw gitFailure(['show-ref', '--verify', '--quiet', ref], result);
}

export function createWorktree(repoRoot: string, worktreePath: string, branch: string, base = 'HEAD'): void {
  runGit(['worktree', 'add', '-b', branch, worktreePath, base], repoRoot);
}

export function getWorktreeAdminDirectory(worktreePath: string): string {
  return path.resolve(runGit(['rev-parse', '--absolute-git-dir'], worktreePath));
}

export function supportsWorktreeRepair(repoRoot: string): boolean {
  const result = executeGit(['worktree', '-h'], repoRoot);
  return /\brepair\b/.test(`${result.stdout}\n${result.stderr}`);
}

export function repairWorktreeAfterRename(
  repoRoot: string,
  adminDirectory: string,
  worktreePath: string,
  canRunRepair: boolean,
): void {
  if (canRunRepair) {
    runGit(['worktree', 'repair', worktreePath], repoRoot);
    return;
  }
  try {
    writeFileSync(path.join(adminDirectory, 'gitdir'), `${path.join(worktreePath, '.git')}\n`, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `failed to repair worktree metadata at ${adminDirectory}: ${message}`, error);
  }
}

export function ensureWorktreeRegistered(repoRoot: string, worktreePath: string): WorktreeRecord {
  const existing = getWorktreeRecord(repoRoot, worktreePath);
  if (existing !== undefined && !existing.prunable) return existing;
  let adminDirectory: string;
  try {
    adminDirectory = getWorktreeAdminDirectory(worktreePath);
  } catch (error) {
    if (error instanceof SwError && error.code === 'io_error') throw error;
    throw new SwError('invalid_state', `cannot repair worktree registration: ${worktreePath}`, error);
  }
  try {
    repairWorktreeAfterRename(repoRoot, adminDirectory, worktreePath, supportsWorktreeRepair(repoRoot));
  } catch (error) {
    if (error instanceof SwError && error.code === 'io_error') throw error;
    throw new SwError('invalid_state', `cannot repair worktree registration: ${worktreePath}`, error);
  }
  const repaired = getWorktreeRecord(repoRoot, worktreePath);
  if (repaired === undefined || repaired.prunable) {
    throw new SwError('invalid_state', `worktree registration is missing or prunable: ${worktreePath}`);
  }
  return repaired;
}

export function removeWorktree(repoRoot: string, worktreePath: string): void {
  runGit(['worktree', 'remove', '--force', worktreePath], repoRoot);
}

export function deleteBranchCas(repoRoot: string, branch: string, expectedCommit: string): void {
  runGit(['update-ref', '-d', `refs/heads/${branch}`, expectedCommit], repoRoot);
}

export function cloneRepo(
  source: string,
  destination: string,
  branch: string,
  ref: string | undefined,
  cwd: string,
): string {
  runGit(['clone', '--no-checkout', '--origin', 'origin', '--', source, destination], cwd);
  let selectedRef: string;
  if (ref !== undefined) {
    selectedRef = ref;
  } else {
    try {
      selectedRef = runGit(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], destination).replace(
        /^origin\//,
        '',
      );
    } catch (error) {
      if (error instanceof SwError && error.code === 'git_error') {
        throw new SwError('invalid_ref', 'remote default branch is unavailable: origin/HEAD', error);
      }
      throw error;
    }
  }
  if (!refExists(destination, `refs/remotes/origin/${selectedRef}`)) {
    throw new SwError('invalid_ref', `remote branch does not exist: origin/${selectedRef}`);
  }
  runGit(['checkout', '-B', branch, '--track', `origin/${selectedRef}`], destination);
  return selectedRef;
}

export function getCurrentBranch(repoPath: string): string | null {
  const result = executeGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], repoPath);
  if (result.status === 0) return withoutTrailingNewline(result.stdout);
  if (result.status === 1) return null;
  throw gitFailure(['symbolic-ref', '--quiet', '--short', 'HEAD'], result);
}

export function getRepoStatus(
  repoPath: string,
  name: string,
  role: RepoRole,
  expectedBranch: string | null,
): RepoStatus {
  const absolutePath = path.resolve(repoPath);
  try {
    statSync(absolutePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        name,
        role,
        path: absolutePath,
        branch: null,
        expectedBranch,
        commit: null,
        dirty: null,
        ahead: null,
        behind: null,
        exists: false,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot inspect repository path ${absolutePath}: ${message}`, error);
  }

  const branch = getCurrentBranch(absolutePath);
  const commit = runGit(['rev-parse', '--short', 'HEAD'], absolutePath);
  const porcelain = runGit(['status', '--porcelain', '--untracked-files=all'], absolutePath);
  const dirty = porcelain.length > 0;

  let ahead: number | null = null;
  let behind: number | null = null;
  const upstream = executeGit(['rev-parse', '--verify', '--quiet', '@{upstream}'], absolutePath);
  if (upstream.status === 0) {
    const counts = runGit(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], absolutePath);
    const parts = counts.split(/\s+/);
    const parsedAhead = Number(parts[0]);
    const parsedBehind = Number(parts[1]);
    if (parts.length !== 2 || !Number.isInteger(parsedAhead) || !Number.isInteger(parsedBehind)) {
      throw new SwError('git_error', `git rev-list returned invalid ahead/behind counts: ${counts}`);
    }
    ahead = parsedAhead;
    behind = parsedBehind;
  } else if (upstream.status !== 1) {
    throw gitFailure(['rev-parse', '--verify', '--quiet', '@{upstream}'], upstream);
  }

  return {
    name,
    role,
    path: absolutePath,
    branch,
    expectedBranch,
    commit,
    dirty,
    ahead,
    behind,
    exists: true,
  };
}
