import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SwError } from './errors.ts';
import type { Manifest, RepoDefinition } from './types.ts';

export const MANIFEST_FILENAME = 'simple-workspace.json';
export const DEFAULT_WORKSPACE_ROOT = '../simple-workspaces';

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const MANIFEST_FIELDS = new Set(['version', 'workspaceRoot', 'repos']);
const REPO_FIELDS = new Set(['name', 'url', 'ref']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidManifest(message: string): never {
  throw new SwError('invalid_manifest', message);
}

function assertKnownFields(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalidManifest(`${label} has unknown field: ${key}`);
  }
}

export function isValidName(value: unknown): value is string {
  return typeof value === 'string' && NAME_PATTERN.test(value);
}

export function assertTaskName(task: string): void {
  if (!isValidName(task)) {
    throw new SwError('invalid_task', `invalid task name: ${task}`);
  }
}

export function assertRepoName(name: string): void {
  if (!isValidName(name) || name === 'main') {
    throw new SwError('invalid_manifest', `invalid repository name: ${name}`);
  }
}

export function isValidBranchName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value === '@' || value === 'HEAD') return false;
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.includes('//')) return false;
  // eslint-disable-next-line no-control-regex -- Git 分支名禁止包含 ASCII 控制字符。
  if (value.includes('..') || value.includes('@{') || /[\x00-\x20\x7f~^:?*[\\]/.test(value)) return false;
  if (value.endsWith('.') || value.endsWith('.lock')) return false;
  return value
    .split('/')
    .every(
      (part) => part.length > 0 && part !== '.' && part !== '..' && !part.startsWith('.') && !part.endsWith('.lock'),
    );
}

function isSameOrInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function realpathAllowMissing(target: string): string {
  let current = path.resolve(target);
  const missing: string[] = [];
  while (true) {
    try {
      return path.join(realpathSync(current), ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        const message = error instanceof Error ? error.message : String(error);
        throw new SwError('io_error', `cannot resolve path ${target}: ${message}`, error);
      }
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function resolveWorkspaceRoot(mainRepoRoot: string, workspaceRoot: string): string {
  const resolved = path.resolve(mainRepoRoot, workspaceRoot);
  const realMainRoot = realpathAllowMissing(mainRepoRoot);
  const realWorkspaceRoot = realpathAllowMissing(resolved);
  if (isSameOrInside(realMainRoot, realWorkspaceRoot) || isSameOrInside(realWorkspaceRoot, realMainRoot)) {
    invalidManifest(`workspaceRoot and main repository must be disjoint: ${workspaceRoot}`);
  }
  return realWorkspaceRoot;
}

export function validateManifest(value: unknown, mainRepoRoot?: string): Manifest {
  if (!isRecord(value)) invalidManifest('manifest must be a JSON object');
  assertKnownFields(value, MANIFEST_FIELDS, 'manifest');
  if (value.version !== 1) invalidManifest('manifest.version must be 1');
  if (!Array.isArray(value.repos)) invalidManifest('manifest.repos must be an array');

  const workspaceRoot = value.workspaceRoot === undefined ? DEFAULT_WORKSPACE_ROOT : value.workspaceRoot;
  if (typeof workspaceRoot !== 'string' || workspaceRoot.trim().length === 0 || workspaceRoot.includes('\0')) {
    invalidManifest('manifest.workspaceRoot must be a non-empty string');
  }
  if (mainRepoRoot !== undefined) resolveWorkspaceRoot(mainRepoRoot, workspaceRoot);

  const names = new Set<string>();
  const repos: RepoDefinition[] = value.repos.map((entry, index) => {
    if (!isRecord(entry)) invalidManifest(`manifest.repos[${index}] must be an object`);
    assertKnownFields(entry, REPO_FIELDS, `manifest.repos[${index}]`);
    if (!isValidName(entry.name) || entry.name === 'main') {
      invalidManifest(`invalid repository name at manifest.repos[${index}]`);
    }
    if (names.has(entry.name)) invalidManifest(`duplicate repository name: ${entry.name}`);
    names.add(entry.name);
    if (typeof entry.url !== 'string' || entry.url.trim().length === 0 || entry.url.includes('\0')) {
      invalidManifest(`manifest.repos[${index}].url must be a non-empty string`);
    }
    if (Object.hasOwn(entry, 'ref') && !isValidBranchName(entry.ref)) {
      invalidManifest(`manifest.repos[${index}].ref must be a Git branch name`);
    }
    const repo: RepoDefinition = { name: entry.name, url: entry.url };
    if (Object.hasOwn(entry, 'ref')) repo.ref = entry.ref as string;
    return repo;
  });

  return { version: 1, workspaceRoot, repos };
}

export function getManifestPath(mainRepoRoot: string): string {
  return path.join(mainRepoRoot, MANIFEST_FILENAME);
}

export function readManifest(mainRepoRoot: string): Manifest {
  const manifestPath = getManifestPath(mainRepoRoot);
  let text: string;
  try {
    text = readFileSync(manifestPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SwError('manifest_not_found', `manifest not found: ${manifestPath}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot read manifest ${manifestPath}: ${message}`, error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    invalidManifest(`invalid JSON in ${manifestPath}: ${message}`);
  }
  return validateManifest(parsed, mainRepoRoot);
}

export function writeJsonAtomic(filePath: string, value: unknown): void {
  const directory = path.dirname(filePath);
  const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    renameSync(temporaryPath, filePath);
  } catch (error) {
    try {
      unlinkSync(temporaryPath);
    } catch {
      // The original write error is more useful than a missing temporary file.
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot write ${filePath}: ${message}`, error);
  }
}

export function writeManifest(mainRepoRoot: string, manifest: Manifest): void {
  writeJsonAtomic(getManifestPath(mainRepoRoot), validateManifest(manifest, mainRepoRoot));
}

export function initManifest(mainRepoRoot: string): { manifest: Manifest; path: string; created: boolean } {
  const manifestPath = getManifestPath(mainRepoRoot);
  try {
    return { manifest: readManifest(mainRepoRoot), path: manifestPath, created: false };
  } catch (error) {
    if (!(error instanceof SwError) || error.code !== 'manifest_not_found') throw error;
  }
  const manifest: Manifest = { version: 1, workspaceRoot: DEFAULT_WORKSPACE_ROOT, repos: [] };
  writeManifest(mainRepoRoot, manifest);
  return { manifest, path: manifestPath, created: true };
}

export function addRepoToManifest(
  mainRepoRoot: string,
  name: string,
  url: string,
  ref?: string,
): { manifest: Manifest; path: string; repo: RepoDefinition } {
  assertRepoName(name);
  if (ref !== undefined && !isValidBranchName(ref)) {
    invalidManifest(`invalid Git branch name: ${ref}`);
  }
  const manifest = readManifest(mainRepoRoot);
  if (manifest.repos.some((repo) => repo.name === name)) {
    throw new SwError('repo_exists', `repository already exists in manifest: ${name}`);
  }
  const repo: RepoDefinition = { name, url };
  if (ref !== undefined) repo.ref = ref;
  const updated: Manifest = { ...manifest, repos: [...manifest.repos, repo] };
  writeManifest(mainRepoRoot, updated);
  return { manifest: updated, path: getManifestPath(mainRepoRoot), repo };
}
