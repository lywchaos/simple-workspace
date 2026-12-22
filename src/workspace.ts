import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
} from 'node:fs';
import path from 'node:path';
import { SwError, toSwError } from './errors.ts';
import {
  assertBranchName,
  branchExists,
  cloneRepo,
  createWorktree,
  deleteBranchCas,
  ensureWorktreeRegistered,
  getRepoStatus,
  getWorktreeRecord,
  getWorktreeAdminDirectory,
  inspectLinkedWorktree,
  requireWorktreeRegistration,
  repairWorktreeAfterRename,
  removeWorktree,
  resolveCommitish,
  supportsWorktreeRepair,
} from './git.ts';
import {
  assertRepoName,
  assertTaskName,
  isValidBranchName,
  isValidName,
  resolveWorkspaceRoot,
  writeJsonAtomic,
} from './manifest.ts';
import { ensurePrimaryView } from './primary-view.ts';
import { makeRegistryEntry, upsertRegistryEntry } from './registry.ts';
import { applyTransition, canTransition, isWorkspaceStatus } from './state-machine.ts';
import type {
  Manifest,
  RepoRole,
  StatusData,
  WorkspaceState,
  WorkspaceStateRepo,
  WorkspaceStatus,
  WorkspaceStatusEntry,
  WorkspaceSummary,
} from './types.ts';

const STATE_DIRECTORY = '.simple-workspace';
const STATE_FILENAME = 'state.json';
const STATE_FIELDS = new Set(['version', 'mode', 'task', 'status', 'createdAt', 'updatedAt', 'history', 'repos']);
const HISTORY_FIELDS = new Set(['from', 'to', 'at']);
const STATE_REPO_FIELDS = new Set(['name', 'role', 'path', 'url', 'branch', 'ref']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertKnownFields(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new SwError('invalid_state', `${label} has unknown field: ${key}`);
  }
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function pathExists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENAMETOOLONG') return false;
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot inspect ${target}: ${message}`, error);
  }
}

function isDirectory(target: string): boolean {
  if (!pathExists(target)) return false;
  try {
    return lstatSync(target).isDirectory();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot inspect ${target}: ${message}`, error);
  }
}

function isSameOrInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function assertRealpathWithinWorkspace(workspaceDirectory: string, repoPath: string): void {
  let realWorkspace: string;
  try {
    realWorkspace = realpathSync(workspaceDirectory);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot resolve workspace ${workspaceDirectory}: ${message}`, error);
  }
  try {
    const realRepo = realpathSync(repoPath);
    if (!isSameOrInside(realWorkspace, realRepo)) {
      throw new SwError('invalid_state', `repository path escapes workspace: ${repoPath}`);
    }
  } catch (error) {
    if (error instanceof SwError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot resolve repository path ${repoPath}: ${message}`, error);
  }
}

function getStatePath(workspaceDirectory: string): string {
  return path.join(workspaceDirectory, STATE_DIRECTORY, STATE_FILENAME);
}

function resolveRepoPath(workspaceDirectory: string, repoPath: string): string {
  return path.isAbsolute(repoPath) ? repoPath : path.join(workspaceDirectory, repoPath);
}

function assertStateStorageSafe(workspaceDirectory: string): void {
  if (!pathExists(workspaceDirectory)) return;
  const workspaceStat = lstatSync(workspaceDirectory);
  if (workspaceStat.isSymbolicLink() || !workspaceStat.isDirectory()) {
    throw new SwError('invalid_state', `workspace path must be a real directory: ${workspaceDirectory}`);
  }
  const realWorkspace = realpathSync(workspaceDirectory);
  const stateDirectory = path.join(workspaceDirectory, STATE_DIRECTORY);
  if (pathExists(stateDirectory)) {
    const stateDirectoryStat = lstatSync(stateDirectory);
    if (stateDirectoryStat.isSymbolicLink() || !stateDirectoryStat.isDirectory()) {
      throw new SwError('invalid_state', `state directory must be a real directory: ${stateDirectory}`);
    }
    if (!isSameOrInside(realWorkspace, realpathSync(stateDirectory))) {
      throw new SwError('invalid_state', `state directory escapes workspace: ${stateDirectory}`);
    }
  }
  const statePath = getStatePath(workspaceDirectory);
  if (pathExists(statePath)) {
    const stateStat = lstatSync(statePath);
    if (stateStat.isSymbolicLink() || !stateStat.isFile()) {
      throw new SwError('invalid_state', `state file must be a regular file: ${statePath}`);
    }
    if (!isSameOrInside(realWorkspace, realpathSync(statePath))) {
      throw new SwError('invalid_state', `state file escapes workspace: ${statePath}`);
    }
  }
}

function getWorkspaceSummary(workspaceDirectory: string, state: WorkspaceState): WorkspaceSummary {
  return {
    task: state.task,
    path: path.resolve(workspaceDirectory),
    status: state.status,
    updatedAt: state.updatedAt,
  };
}

function validateState(
  value: unknown,
  workspaceDirectory: string,
  expectedTask: string,
  checkRepoPaths: boolean,
): WorkspaceState {
  if (!isRecord(value)) throw new SwError('invalid_state', 'state must be a JSON object');
  assertKnownFields(value, STATE_FIELDS, 'state');
  if (value.version !== 1) throw new SwError('invalid_state', 'state.version must be 1');
  if (value.mode !== 'create' && value.mode !== 'adopt') {
    throw new SwError('invalid_state', 'state.mode must be create or adopt');
  }
  const mode = value.mode;
  if (!isValidName(value.task) || value.task !== expectedTask) {
    throw new SwError('invalid_state', `state.task must match workspace directory: ${expectedTask}`);
  }
  if (!isWorkspaceStatus(value.status)) throw new SwError('invalid_state', 'state.status is invalid');
  if (!isIsoTimestamp(value.createdAt) || !isIsoTimestamp(value.updatedAt)) {
    throw new SwError('invalid_state', 'state timestamps must be ISO 8601 strings');
  }
  if (!Array.isArray(value.history) || value.history.length === 0) {
    throw new SwError('invalid_state', 'state.history must be a non-empty array');
  }

  const history = value.history.map((entry, index) => {
    if (!isRecord(entry)) throw new SwError('invalid_state', `state.history[${index}] must be an object`);
    assertKnownFields(entry, HISTORY_FIELDS, `state.history[${index}]`);
    if (entry.from !== null && !isWorkspaceStatus(entry.from)) {
      throw new SwError('invalid_state', `state.history[${index}].from is invalid`);
    }
    if (!isWorkspaceStatus(entry.to) || !isIsoTimestamp(entry.at)) {
      throw new SwError('invalid_state', `state.history[${index}] is invalid`);
    }
    return { from: entry.from, to: entry.to, at: entry.at };
  });
  if (history[0].from !== null || history[0].to !== 'created') {
    throw new SwError('invalid_state', 'state.history must start with null -> created');
  }
  let previousStatus: WorkspaceStatus = history[0].to;
  for (let index = 1; index < history.length; index += 1) {
    const entry = history[index];
    if (entry.from !== previousStatus || !canTransition(previousStatus, entry.to)) {
      throw new SwError('invalid_state', `state.history[${index}] is not a valid transition`);
    }
    previousStatus = entry.to;
  }
  if (previousStatus !== value.status) {
    throw new SwError('invalid_state', 'state.history does not end at state.status');
  }

  if (!Array.isArray(value.repos) || value.repos.length === 0) {
    throw new SwError('invalid_state', 'state.repos must be a non-empty array');
  }
  const names = new Set<string>();
  let primaryCount = 0;
  const repos: WorkspaceStateRepo[] = value.repos.map((entry, index) => {
    if (!isRecord(entry)) throw new SwError('invalid_state', `state.repos[${index}] must be an object`);
    assertKnownFields(entry, STATE_REPO_FIELDS, `state.repos[${index}]`);
    if (!isValidName(entry.name) || names.has(entry.name)) {
      throw new SwError('invalid_state', `state.repos[${index}].name is invalid or duplicated`);
    }
    names.add(entry.name);
    if (entry.role !== 'primary' && entry.role !== 'dependency') {
      throw new SwError('invalid_state', `state.repos[${index}].role is invalid`);
    }
    const role: RepoRole = entry.role;
    if (role === 'primary') {
      primaryCount += 1;
      if (entry.name !== 'main') {
        throw new SwError('invalid_state', 'primary repo must be named main');
      }
      if (mode === 'create') {
        if (entry.path !== 'main' || entry.branch !== `ws/${expectedTask}/main`) {
          throw new SwError('invalid_state', 'create primary must use path main and branch ws/<task>/main');
        }
      } else if (typeof entry.path !== 'string' || !path.isAbsolute(entry.path)) {
        throw new SwError('invalid_state', 'adopt primary path must be absolute');
      }
    } else {
      if (entry.name === 'main' || entry.path !== `repos/${entry.name}`) {
        throw new SwError('invalid_state', `dependency repo ${entry.name} has an invalid path`);
      }
      if (!isValidBranchName(entry.ref)) {
        throw new SwError('invalid_state', `dependency repo ${entry.name} has an invalid ref`);
      }
    }
    if (typeof entry.url !== 'string' || entry.url.trim().length === 0) {
      throw new SwError('invalid_state', `state.repos[${index}].url must be a non-empty string`);
    }
    if (typeof entry.ref !== 'string' || entry.ref.trim().length === 0) {
      throw new SwError('invalid_state', `state.repos[${index}].ref must be a non-empty string`);
    }
    if (role === 'primary' && mode === 'adopt') {
      if (entry.branch !== null && entry.ref !== entry.branch) {
        throw new SwError('invalid_state', 'adopt primary ref must match its branch');
      }
      if (entry.branch === null && !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(entry.ref)) {
        throw new SwError('invalid_state', 'detached adopt primary ref must be a full commit OID');
      }
    }
    if (entry.branch !== null && !isValidBranchName(entry.branch)) {
      throw new SwError('invalid_state', `state.repos[${index}].branch is invalid`);
    }
    if (role === 'dependency' || mode === 'create') {
      const expectedBranch = `ws/${expectedTask}/${entry.name}`;
      if (entry.branch !== expectedBranch) {
        throw new SwError('invalid_state', `state.repos[${index}].branch must be ${expectedBranch}`);
      }
      if (checkRepoPaths) {
        const repoPath = resolveRepoPath(workspaceDirectory, entry.path);
        assertRealpathWithinWorkspace(workspaceDirectory, repoPath);
      }
    }
    return {
      name: entry.name,
      role,
      path: entry.path,
      url: entry.url,
      branch: entry.branch,
      ref: entry.ref,
    };
  });
  if (primaryCount !== 1) throw new SwError('invalid_state', 'state must contain exactly one primary repo');

  return {
    version: 1,
    mode,
    task: value.task,
    status: value.status,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    history,
    repos,
  };
}

function readState(
  workspaceDirectory: string,
  expectedTask = path.basename(workspaceDirectory),
  checkRepoPaths = true,
): WorkspaceState {
  assertStateStorageSafe(workspaceDirectory);
  const statePath = getStatePath(workspaceDirectory);
  let text: string;
  try {
    text = readFileSync(statePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SwError('invalid_state', `workspace state not found: ${statePath}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot read workspace state ${statePath}: ${message}`, error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('invalid_state', `invalid JSON in ${statePath}: ${message}`, error);
  }
  return validateState(parsed, workspaceDirectory, expectedTask, checkRepoPaths);
}

function writeState(
  workspaceDirectory: string,
  state: WorkspaceState,
  expectedTask = path.basename(workspaceDirectory),
  checkRepoPaths = true,
): void {
  assertStateStorageSafe(workspaceDirectory);
  writeJsonAtomic(
    getStatePath(workspaceDirectory),
    validateState(state, workspaceDirectory, expectedTask, checkRepoPaths),
  );
}

function buildWorkspaceEntry(workspaceDirectory: string, state: WorkspaceState): WorkspaceStatusEntry {
  return {
    task: state.task,
    path: path.resolve(workspaceDirectory),
    status: state.status,
    updatedAt: state.updatedAt,
    repos: state.repos.map((repo) =>
      getRepoStatus(resolveRepoPath(workspaceDirectory, repo.path), repo.name, repo.role, repo.branch),
    ),
  };
}

function getWorkspaceDirectory(workspaceRoot: string, task: string): string {
  assertTaskName(task);
  return path.join(workspaceRoot, task);
}

function ensureCanonicalRepos(workspaceDirectory: string): void {
  const reposDirectory = path.join(workspaceDirectory, 'repos');
  mkdirSync(reposDirectory, { recursive: true });
  assertRealpathWithinWorkspace(workspaceDirectory, reposDirectory);
}

function registerWorkspace(mainRepoRoot: string, workspaceDirectory: string, task: string): void {
  upsertRegistryEntry(makeRegistryEntry(mainRepoRoot, task, workspaceDirectory));
}

function loadWorkspace(
  workspaceRoot: string,
  task: string,
  checkRepoPaths = true,
): { directory: string; state: WorkspaceState } {
  const directory = getWorkspaceDirectory(workspaceRoot, task);
  if (!pathExists(directory)) throw new SwError('workspace_not_found', `workspace not found: ${task}`);
  return { directory, state: readState(directory, task, checkRepoPaths) };
}

function isRemoteGitUrl(url: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return true;
  if (/^[a-z]:[\\/]/i.test(url)) return false;
  return /^[^/\\]+:.+/.test(url);
}

export function resolveGitSource(mainRepoRoot: string, url: string): string {
  return isRemoteGitUrl(url) ? url : path.resolve(mainRepoRoot, url);
}

function rollbackFailure(original: SwError, message: string, recoveryPath: string): SwError {
  return new SwError(
    'rollback_failed',
    `${original.message}; rollback failed: ${message}; recovery path: ${recoveryPath}`,
    original,
  );
}

export function createWorkspace(
  mainRepoRoot: string,
  invocationDirectory: string,
  manifest: Manifest,
  task: string,
  base?: string,
): { workspace: WorkspaceStatusEntry; created: boolean } {
  assertTaskName(task);
  const workspaceRoot = resolveWorkspaceRoot(mainRepoRoot, manifest.workspaceRoot);
  const finalDirectory = getWorkspaceDirectory(workspaceRoot, task);
  if (pathExists(finalDirectory)) {
    const state = readState(finalDirectory, task);
    if (state.mode !== 'create') {
      throw new SwError('invalid_state', `workspace ${task} uses mode ${state.mode}, not create`);
    }
    try {
      ensureWorktreeRegistered(mainRepoRoot, path.join(finalDirectory, 'main'));
    } catch (error) {
      if (error instanceof SwError && error.code === 'invalid_state') {
        throw new SwError(
          'invalid_state',
          `${error.message}; recovery path: ${path.join(finalDirectory, 'main')}`,
          error,
        );
      }
      throw error;
    }
    const workspace = buildWorkspaceEntry(finalDirectory, state);
    ensureCanonicalRepos(finalDirectory);
    ensurePrimaryView(path.join(finalDirectory, 'main'), finalDirectory);
    registerWorkspace(mainRepoRoot, finalDirectory, task);
    return { workspace, created: false };
  }

  const branch = `ws/${task}/main`;
  assertBranchName(mainRepoRoot, branch);
  if (branchExists(mainRepoRoot, branch)) {
    throw new SwError('branch_exists', `branch already exists: ${branch}; recovery path: ${mainRepoRoot}`);
  }
  const baseCommit = resolveCommitish(invocationDirectory, base ?? 'HEAD');
  const canRunRepair = supportsWorktreeRepair(mainRepoRoot);
  const rootExisted = pathExists(workspaceRoot);
  if (rootExisted && !isDirectory(workspaceRoot)) {
    throw new SwError('io_error', `workspaceRoot is not a directory: ${workspaceRoot}`);
  }
  mkdirSync(workspaceRoot, { recursive: true });
  const temporaryDirectory = mkdtempSync(path.join(workspaceRoot, `.${task}.tmp-`));
  const now = new Date().toISOString();
  const state: WorkspaceState = {
    version: 1,
    mode: 'create',
    task,
    status: 'created',
    createdAt: now,
    updatedAt: now,
    history: [{ from: null, to: 'created', at: now }],
    repos: [{ name: 'main', role: 'primary', path: 'main', url: mainRepoRoot, branch, ref: base ?? 'HEAD' }],
  };

  let worktreeAttempted = false;
  let adminDirectory: string | undefined;
  let published = false;
  try {
    worktreeAttempted = true;
    createWorktree(mainRepoRoot, path.join(temporaryDirectory, 'main'), branch, baseCommit);
    adminDirectory = getWorktreeAdminDirectory(path.join(temporaryDirectory, 'main'));
    mkdirSync(path.join(temporaryDirectory, STATE_DIRECTORY));
    writeState(temporaryDirectory, state, task);
    renameSync(temporaryDirectory, finalDirectory);
    published = true;
    ensureWorktreeRegistered(mainRepoRoot, path.join(finalDirectory, 'main'));
    const publishedState = readState(finalDirectory, task);
    const workspace = buildWorkspaceEntry(finalDirectory, publishedState);
    ensureCanonicalRepos(finalDirectory);
    ensurePrimaryView(path.join(finalDirectory, 'main'), finalDirectory);
    registerWorkspace(mainRepoRoot, finalDirectory, task);
    return { workspace, created: true };
  } catch (error) {
    const original = toSwError(error);
    let recoveryPath = published ? finalDirectory : temporaryDirectory;
    try {
      if (published) {
        renameSync(finalDirectory, temporaryDirectory);
        recoveryPath = temporaryDirectory;
        published = false;
      }
      const temporaryWorktreePath = path.join(temporaryDirectory, 'main');
      const worktreePathExists = pathExists(temporaryWorktreePath);
      if (
        worktreeAttempted &&
        !worktreePathExists &&
        getWorktreeRecord(mainRepoRoot, temporaryWorktreePath) !== undefined
      ) {
        throw new SwError('invalid_state', `worktree registration remains without a path: ${temporaryWorktreePath}`);
      }
      if (worktreeAttempted && worktreePathExists) {
        if (adminDirectory === undefined) {
          adminDirectory = getWorktreeAdminDirectory(temporaryWorktreePath);
        }
        repairWorktreeAfterRename(mainRepoRoot, adminDirectory, temporaryWorktreePath, canRunRepair);
        removeWorktree(mainRepoRoot, temporaryWorktreePath);
      }
      if (worktreeAttempted && branchExists(mainRepoRoot, branch)) {
        deleteBranchCas(mainRepoRoot, branch, baseCommit);
      }
      rmSync(temporaryDirectory, { recursive: true, force: false });
      recoveryPath = workspaceRoot;
      if (!rootExisted) {
        try {
          rmdirSync(workspaceRoot);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
        }
      }
    } catch (rollbackError) {
      const message = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      throw rollbackFailure(original, message, recoveryPath);
    }
    throw original;
  }
}

function findAdoptedWorkspace(
  workspaceRoot: string,
  primaryPath: string,
): { directory: string; state: WorkspaceState } | undefined {
  if (!pathExists(workspaceRoot)) return undefined;
  const absolutePrimary = path.resolve(primaryPath);
  const names = readdirSync(workspaceRoot, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const directory = path.join(workspaceRoot, name);
    const state = readState(directory, name);
    const primary = state.repos.find((repo) => repo.role === 'primary');
    if (state.mode === 'adopt' && primary !== undefined && path.resolve(primary.path) === absolutePrimary) {
      return { directory, state };
    }
  }
  return undefined;
}

export function adoptWorkspace(
  mainRepoRoot: string,
  manifest: Manifest,
  targetPath: string,
  task?: string,
): { workspace: WorkspaceStatusEntry; adopted: boolean } {
  const absoluteTarget = path.resolve(targetPath);
  const { mainRoot, record } = inspectLinkedWorktree(absoluteTarget);
  if (path.resolve(mainRoot) !== path.resolve(mainRepoRoot)) {
    throw new SwError('invalid_state', `worktree belongs to a different repository: ${absoluteTarget}`);
  }
  const taskName = task ?? path.basename(record.path);
  assertTaskName(taskName);
  const workspaceRoot = resolveWorkspaceRoot(mainRepoRoot, manifest.workspaceRoot);
  const finalDirectory = getWorkspaceDirectory(workspaceRoot, taskName);
  const realPrimary = realpathSync(record.path);
  if (
    isSameOrInside(realPrimary, workspaceRoot) ||
    isSameOrInside(realPrimary, finalDirectory) ||
    isSameOrInside(workspaceRoot, realPrimary)
  ) {
    throw new SwError('invalid_state', `workspaceRoot and adopted primary must be disjoint: ${workspaceRoot}`);
  }
  if (pathExists(finalDirectory)) {
    const state = readState(finalDirectory, taskName);
    const primary = state.repos.find((repo) => repo.role === 'primary');
    if (state.mode !== 'adopt' || primary === undefined || path.resolve(primary.path) !== path.resolve(record.path)) {
      throw new SwError('invalid_state', `workspace ${taskName} already exists with a different mode or primary`);
    }
    try {
      ensureWorktreeRegistered(mainRepoRoot, record.path);
    } catch (error) {
      if (error instanceof SwError && error.code === 'invalid_state') {
        throw new SwError('invalid_state', `${error.message}; recovery path: ${record.path}`, error);
      }
      throw error;
    }
    const workspace = buildWorkspaceEntry(finalDirectory, state);
    ensureCanonicalRepos(finalDirectory);
    ensurePrimaryView(record.path, finalDirectory);
    registerWorkspace(mainRepoRoot, finalDirectory, taskName);
    return { workspace, adopted: false };
  }

  const existing = findAdoptedWorkspace(workspaceRoot, record.path);
  if (existing !== undefined) {
    try {
      ensureWorktreeRegistered(mainRepoRoot, record.path);
    } catch (error) {
      if (error instanceof SwError && error.code === 'invalid_state') {
        throw new SwError('invalid_state', `${error.message}; recovery path: ${record.path}`, error);
      }
      throw error;
    }
    const workspace = buildWorkspaceEntry(existing.directory, existing.state);
    ensureCanonicalRepos(existing.directory);
    ensurePrimaryView(record.path, existing.directory);
    registerWorkspace(mainRepoRoot, existing.directory, existing.state.task);
    return { workspace, adopted: false };
  }

  const rootExisted = pathExists(workspaceRoot);
  if (rootExisted && !isDirectory(workspaceRoot)) {
    throw new SwError('io_error', `workspaceRoot is not a directory: ${workspaceRoot}`);
  }
  mkdirSync(workspaceRoot, { recursive: true });
  const temporaryDirectory = mkdtempSync(path.join(workspaceRoot, `.${taskName}.tmp-`));
  const now = new Date().toISOString();
  const state: WorkspaceState = {
    version: 1,
    mode: 'adopt',
    task: taskName,
    status: 'created',
    createdAt: now,
    updatedAt: now,
    history: [{ from: null, to: 'created', at: now }],
    repos: [
      {
        name: 'main',
        role: 'primary',
        path: record.path,
        url: mainRepoRoot,
        branch: record.branch,
        ref: record.branch ?? record.head,
      },
    ],
  };
  let published = false;
  let primaryViewCleanup: (() => void) | undefined;
  try {
    mkdirSync(path.join(temporaryDirectory, STATE_DIRECTORY));
    writeState(temporaryDirectory, state, taskName);
    renameSync(temporaryDirectory, finalDirectory);
    published = true;
    requireWorktreeRegistration(mainRepoRoot, record.path);
    const publishedState = readState(finalDirectory, taskName);
    const workspace = buildWorkspaceEntry(finalDirectory, publishedState);
    ensureCanonicalRepos(finalDirectory);
    primaryViewCleanup = ensurePrimaryView(record.path, finalDirectory).cleanup;
    registerWorkspace(mainRepoRoot, finalDirectory, taskName);
    return { workspace, adopted: true };
  } catch (error) {
    const original = toSwError(error);
    let recoveryPath = published ? finalDirectory : temporaryDirectory;
    try {
      if (primaryViewCleanup !== undefined) {
        primaryViewCleanup();
        primaryViewCleanup = undefined;
      }
      if (published) {
        renameSync(finalDirectory, temporaryDirectory);
        recoveryPath = temporaryDirectory;
        published = false;
      }
      rmSync(temporaryDirectory, { recursive: true, force: false });
      recoveryPath = workspaceRoot;
      if (!rootExisted) {
        try {
          rmdirSync(workspaceRoot);
        } catch (cleanupError) {
          if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw cleanupError;
        }
      }
    } catch (rollbackError) {
      const message = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      throw rollbackFailure(original, message, recoveryPath);
    }
    throw original;
  }
}

export function cloneRepoIntoWorkspace(
  mainRepoRoot: string,
  manifest: Manifest,
  task: string,
  repoName: string,
  ref?: string,
): { workspace: WorkspaceStatusEntry; cloned: boolean } {
  assertTaskName(task);
  assertRepoName(repoName);
  const workspaceRoot = resolveWorkspaceRoot(mainRepoRoot, manifest.workspaceRoot);
  const { directory: workspaceDirectory, state } = loadWorkspace(workspaceRoot, task);
  if (state.status === 'done' || state.status === 'canceled') {
    throw new SwError('invalid_transition', `cannot clone into workspace ${task} from ${state.status}`);
  }
  const primary = state.repos.find((repo) => repo.role === 'primary');
  if (primary === undefined) throw new SwError('invalid_state', `workspace ${task} has no primary repo`);
  const primaryPath = resolveRepoPath(workspaceDirectory, primary.path);
  if (!isDirectory(primaryPath)) {
    throw new SwError('invalid_state', `primary worktree is missing: ${primaryPath}`);
  }
  requireWorktreeRegistration(mainRepoRoot, primaryPath);
  const existing = state.repos.find((repo) => repo.name === repoName);
  const reposDirectory = path.join(workspaceDirectory, 'repos');
  const finalRepoPath = path.join(reposDirectory, repoName);
  if (existing !== undefined) {
    if (!isDirectory(finalRepoPath)) {
      throw new SwError('invalid_state', `state records missing repository path: ${finalRepoPath}`);
    }
    return { workspace: buildWorkspaceEntry(workspaceDirectory, state), cloned: false };
  }
  const definition = manifest.repos.find((repo) => repo.name === repoName);
  if (definition === undefined) {
    throw new SwError('repo_not_found', `repository not found in manifest: ${repoName}`);
  }
  if (pathExists(finalRepoPath)) {
    throw new SwError('invalid_state', `repository path exists but is not recorded in state: ${finalRepoPath}`);
  }
  const requestedRef = ref ?? definition.ref;
  if (requestedRef !== undefined) {
    if (!isValidBranchName(requestedRef)) throw new SwError('invalid_ref', `invalid Git branch name: ${requestedRef}`);
    assertBranchName(mainRepoRoot, requestedRef);
  }
  const branch = `ws/${task}/${repoName}`;
  assertBranchName(mainRepoRoot, branch);
  const source = resolveGitSource(mainRepoRoot, definition.url);
  const reposDirectoryExisted = pathExists(reposDirectory);
  if (reposDirectoryExisted && !isDirectory(reposDirectory)) {
    throw new SwError('invalid_state', `repos path is not a directory: ${reposDirectory}`);
  }
  mkdirSync(reposDirectory, { recursive: true });
  assertRealpathWithinWorkspace(workspaceDirectory, reposDirectory);
  const temporaryDirectory = mkdtempSync(path.join(reposDirectory, `.${repoName}.tmp-`));
  let published = false;
  try {
    const selectedRef = cloneRepo(source, temporaryDirectory, branch, requestedRef, mainRepoRoot);
    renameSync(temporaryDirectory, finalRepoPath);
    published = true;
    const now = new Date().toISOString();
    const nextState: WorkspaceState = {
      ...state,
      updatedAt: now,
      repos: [
        ...state.repos,
        {
          name: repoName,
          role: 'dependency',
          path: `repos/${repoName}`,
          url: source,
          branch,
          ref: selectedRef,
        },
      ],
    };
    const workspace = buildWorkspaceEntry(workspaceDirectory, nextState);
    writeState(workspaceDirectory, nextState, task);
    return { workspace, cloned: true };
  } catch (error) {
    const original = toSwError(error);
    let recoveryPath = published ? finalRepoPath : temporaryDirectory;
    try {
      if (published) {
        renameSync(finalRepoPath, temporaryDirectory);
        recoveryPath = temporaryDirectory;
        published = false;
      }
      rmSync(temporaryDirectory, { recursive: true, force: false });
      recoveryPath = reposDirectory;
      if (!reposDirectoryExisted) {
        try {
          rmdirSync(reposDirectory);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
        }
      }
    } catch (rollbackError) {
      const message = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      throw rollbackFailure(original, message, recoveryPath);
    }
    throw original;
  }
}

export function readWorkspaceState(workspaceDirectory: string, checkRepoPaths = true): WorkspaceState {
  return readState(workspaceDirectory, path.basename(workspaceDirectory), checkRepoPaths);
}

export function getStatus(mainRepoRoot: string, manifest: Manifest, task?: string): StatusData {
  const workspaceRoot = resolveWorkspaceRoot(mainRepoRoot, manifest.workspaceRoot);
  if (task !== undefined) {
    const { directory, state } = loadWorkspace(workspaceRoot, task);
    return { workspaces: [buildWorkspaceEntry(directory, state)] };
  }
  if (!pathExists(workspaceRoot)) return { workspaces: [] };
  if (!isDirectory(workspaceRoot)) throw new SwError('io_error', `workspaceRoot is not a directory: ${workspaceRoot}`);
  const entries: WorkspaceStatusEntry[] = [];
  const names = readdirSync(workspaceRoot, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const directory = path.join(workspaceRoot, name);
    const state = readState(directory, name);
    entries.push(buildWorkspaceEntry(directory, state));
  }
  return { workspaces: entries };
}

export function transitionWorkspace(
  mainRepoRoot: string,
  manifest: Manifest,
  task: string,
  target: WorkspaceStatus,
): WorkspaceSummary {
  const workspaceRoot = resolveWorkspaceRoot(mainRepoRoot, manifest.workspaceRoot);
  const { directory, state } = loadWorkspace(workspaceRoot, task, false);
  const nextState = applyTransition(state, target);
  writeState(directory, nextState, task, false);
  return getWorkspaceSummary(directory, nextState);
}
