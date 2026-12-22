import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { SwError } from './errors.ts';

const VIEW_DIRECTORY = '.simple-workspace';
const MARKER_FILENAME = 'managed-by-simple-workspace';
const MARKER_CONTENT = 'simple-workspace primary view v1\n';
const GITIGNORE_CONTENT = '*\n';

export interface PrimaryViewCleanupResult {
  created: boolean;
  cleanup: () => void;
}

function pathExists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot inspect ${target}: ${message}`, error);
  }
}

function assertPrimaryDirectory(primaryPath: string): void {
  try {
    if (!statSync(primaryPath).isDirectory()) {
      throw new SwError('invalid_state', `primary is not a directory: ${primaryPath}`);
    }
  } catch (error) {
    if (error instanceof SwError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SwError('invalid_state', `primary does not exist: ${primaryPath}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot inspect primary ${primaryPath}: ${message}`, error);
  }
}

function assertViewMarker(viewPath: string): void {
  const markerPath = path.join(viewPath, MARKER_FILENAME);
  if (!pathExists(markerPath)) {
    throw new SwError('invalid_state', `primary view is not managed by simple-workspace: ${viewPath}`);
  }
  const markerStat = lstatSync(markerPath);
  if (markerStat.isSymbolicLink() || !markerStat.isFile() || readFileSync(markerPath, 'utf8') !== MARKER_CONTENT) {
    throw new SwError('invalid_state', `primary view ownership marker is invalid: ${markerPath}`);
  }
}

function assertManagedView(viewPath: string): void {
  const viewStat = lstatSync(viewPath);
  if (viewStat.isSymbolicLink() || !viewStat.isDirectory()) {
    throw new SwError('invalid_state', `primary view must be a real directory: ${viewPath}`);
  }
  assertViewMarker(viewPath);
  const gitignorePath = path.join(viewPath, '.gitignore');
  if (!pathExists(gitignorePath)) {
    throw new SwError('invalid_state', `primary view is missing .gitignore: ${viewPath}`);
  }
  const gitignoreStat = lstatSync(gitignorePath);
  if (
    gitignoreStat.isSymbolicLink() ||
    !gitignoreStat.isFile() ||
    readFileSync(gitignorePath, 'utf8') !== GITIGNORE_CONTENT
  ) {
    throw new SwError('invalid_state', `primary view .gitignore is invalid: ${gitignorePath}`);
  }
}

function assertSymlinkTarget(linkPath: string, expectedTarget: string): boolean {
  if (!pathExists(linkPath)) return false;
  const linkStat = lstatSync(linkPath);
  if (!linkStat.isSymbolicLink()) {
    throw new SwError('invalid_state', `primary view entry must be a symlink: ${linkPath}`);
  }
  let actualTarget: string;
  let resolvedTarget: string;
  try {
    actualTarget = readlinkSync(linkPath);
    resolvedTarget = realpathSync(linkPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SwError('invalid_state', `primary view symlink is dangling: ${linkPath}`);
    }
    throw error;
  }
  const resolvedExpected = realpathSync(expectedTarget);
  if (path.resolve(actualTarget) !== path.resolve(expectedTarget) && resolvedTarget !== resolvedExpected) {
    throw new SwError('invalid_state', `primary view symlink target mismatch: ${linkPath}`);
  }
  return true;
}

function createSymlink(target: string, linkPath: string, type: 'dir' | 'file' | 'junction'): void {
  try {
    symlinkSync(target, linkPath, type);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot create primary view symlink ${linkPath}: ${message}`, error);
  }
}

function removeViewLink(linkPath: string, expectedTarget: string): void {
  if (!pathExists(linkPath)) return;
  assertSymlinkTarget(linkPath, expectedTarget);
  try {
    rmSync(linkPath, { recursive: true, force: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot remove primary view symlink ${linkPath}: ${message}`, error);
  }
}

function removePrimaryViewEntries(
  primaryPath: string,
  workspaceDirectory: string,
  repos: boolean,
  state: boolean,
): void {
  if (!repos && !state) return;
  const viewPath = path.join(primaryPath, VIEW_DIRECTORY);
  if (!pathExists(viewPath)) return;
  assertManagedView(viewPath);
  if (repos) removeViewLink(path.join(viewPath, 'repos'), path.join(workspaceDirectory, 'repos'));
  if (state)
    removeViewLink(path.join(viewPath, 'state.json'), path.join(workspaceDirectory, VIEW_DIRECTORY, 'state.json'));
}

export function ensurePrimaryView(primaryPath: string, workspaceDirectory: string): PrimaryViewCleanupResult {
  assertPrimaryDirectory(primaryPath);
  const canonicalRepos = path.join(workspaceDirectory, 'repos');
  const canonicalState = path.join(workspaceDirectory, VIEW_DIRECTORY, 'state.json');
  try {
    if (!statSync(canonicalRepos).isDirectory()) {
      throw new SwError('invalid_state', `canonical repos path is not a directory: ${canonicalRepos}`);
    }
  } catch (error) {
    if (error instanceof SwError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SwError('invalid_state', `canonical repos path is missing: ${canonicalRepos}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot inspect canonical repos ${canonicalRepos}: ${message}`, error);
  }

  const viewPath = path.join(primaryPath, VIEW_DIRECTORY);
  const created = !pathExists(viewPath);
  let createdReposLink = false;
  let createdStateLink = false;
  const cleanup = (): void => {
    if (created) {
      removePrimaryView(primaryPath, workspaceDirectory);
      return;
    }
    removePrimaryViewEntries(primaryPath, workspaceDirectory, createdReposLink, createdStateLink);
  };
  try {
    if (created) {
      mkdirSync(viewPath);
      writeFileSync(path.join(viewPath, '.gitignore'), GITIGNORE_CONTENT, { encoding: 'utf8', flag: 'wx' });
      writeFileSync(path.join(viewPath, MARKER_FILENAME), MARKER_CONTENT, { encoding: 'utf8', flag: 'wx' });
    } else {
      assertManagedView(viewPath);
    }

    const reposLink = path.join(viewPath, 'repos');
    if (!assertSymlinkTarget(reposLink, canonicalRepos)) {
      createSymlink(canonicalRepos, reposLink, process.platform === 'win32' ? 'junction' : 'dir');
      createdReposLink = true;
    }
    const stateLink = path.join(viewPath, 'state.json');
    if (!assertSymlinkTarget(stateLink, canonicalState)) {
      createSymlink(canonicalState, stateLink, 'file');
      createdStateLink = true;
    }
    return { created, cleanup };
  } catch (error) {
    if (created) {
      try {
        rmSync(viewPath, { recursive: true, force: true });
      } catch (cleanupError) {
        const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
        throw new SwError(
          'io_error',
          `${error instanceof Error ? error.message : String(error)}; failed to clean partial primary view: ${viewPath}: ${message}`,
          error,
        );
      }
    } else {
      try {
        removePrimaryViewEntries(primaryPath, workspaceDirectory, createdReposLink, createdStateLink);
      } catch (cleanupError) {
        const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
        throw new SwError(
          'io_error',
          `${error instanceof Error ? error.message : String(error)}; failed to clean partial primary view entries: ${viewPath}: ${message}`,
          error,
        );
      }
    }
    throw error;
  }
}

export function removePrimaryView(primaryPath: string, workspaceDirectory: string): void {
  const viewPath = path.join(primaryPath, VIEW_DIRECTORY);
  if (!pathExists(viewPath)) return;
  const viewStat = lstatSync(viewPath);
  if (viewStat.isSymbolicLink() || !viewStat.isDirectory()) {
    throw new SwError('invalid_state', `refusing to remove non-directory primary view: ${viewPath}`);
  }
  assertViewMarker(viewPath);
  const reposLink = path.join(viewPath, 'repos');
  if (pathExists(reposLink)) assertSymlinkTarget(reposLink, path.join(workspaceDirectory, 'repos'));
  const stateLink = path.join(viewPath, 'state.json');
  if (pathExists(stateLink))
    assertSymlinkTarget(stateLink, path.join(workspaceDirectory, VIEW_DIRECTORY, 'state.json'));
  try {
    rmSync(viewPath, { recursive: true, force: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot remove primary view ${viewPath}: ${message}`, error);
  }
}
