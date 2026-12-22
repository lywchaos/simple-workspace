import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SwError } from './errors.ts';
import { isValidName, writeJsonAtomic } from './manifest.ts';
import type { Registry, RegistryEntry } from './types.ts';

const REGISTRY_FILENAME = 'registry.json';
const REGISTRY_FIELDS = new Set(['version', 'workspaces']);
const ENTRY_FIELDS = new Set(['id', 'task', 'path', 'mainRepoRoot']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertKnownFields(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new SwError('invalid_state', `${label} has unknown field: ${key}`);
  }
}

export function getRegistryPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.SIMPLE_WORKSPACE_HOME;
  const home =
    override !== undefined && override.trim().length > 0
      ? path.resolve(override)
      : path.join(os.homedir(), '.simple-workspace');
  return path.join(home, REGISTRY_FILENAME);
}

export function registryId(mainRepoRoot: string, task: string): string {
  return createHash('sha256').update(`${mainRepoRoot}\0${task}`, 'utf8').digest('hex');
}

export function makeRegistryEntry(mainRepoRoot: string, task: string, workspacePath: string): RegistryEntry {
  if (!isValidName(task)) throw new SwError('invalid_state', `invalid registry task: ${task}`);
  if (!path.isAbsolute(workspacePath) || !path.isAbsolute(mainRepoRoot)) {
    throw new SwError('invalid_state', 'registry paths must be absolute');
  }
  if (workspacePath.includes('\0') || mainRepoRoot.includes('\0')) {
    throw new SwError('invalid_state', 'registry paths must not contain NUL');
  }
  return { id: registryId(mainRepoRoot, task), task, path: workspacePath, mainRepoRoot };
}

export function validateRegistry(value: unknown): Registry {
  if (!isRecord(value)) throw new SwError('invalid_state', 'registry must be a JSON object');
  assertKnownFields(value, REGISTRY_FIELDS, 'registry');
  if (value.version !== 1) throw new SwError('invalid_state', 'registry.version must be 1');
  if (!Array.isArray(value.workspaces)) throw new SwError('invalid_state', 'registry.workspaces must be an array');
  const ids = new Set<string>();
  const paths = new Set<string>();
  const workspaces: RegistryEntry[] = value.workspaces.map((entry, index) => {
    if (!isRecord(entry)) throw new SwError('invalid_state', `registry.workspaces[${index}] must be an object`);
    assertKnownFields(entry, ENTRY_FIELDS, `registry.workspaces[${index}]`);
    if (typeof entry.id !== 'string' || !/^[0-9a-f]{64}$/.test(entry.id)) {
      throw new SwError('invalid_state', `registry.workspaces[${index}].id must be a full SHA-256 hex`);
    }
    if (!isValidName(entry.task)) throw new SwError('invalid_state', `registry.workspaces[${index}].task is invalid`);
    if (typeof entry.path !== 'string' || !path.isAbsolute(entry.path) || entry.path.includes('\0')) {
      throw new SwError('invalid_state', `registry.workspaces[${index}].path must be an absolute path`);
    }
    if (
      typeof entry.mainRepoRoot !== 'string' ||
      !path.isAbsolute(entry.mainRepoRoot) ||
      entry.mainRepoRoot.includes('\0')
    ) {
      throw new SwError('invalid_state', `registry.workspaces[${index}].mainRepoRoot must be an absolute path`);
    }
    if (entry.id !== registryId(entry.mainRepoRoot, entry.task)) {
      throw new SwError('invalid_state', `registry.workspaces[${index}].id does not match its task and mainRepoRoot`);
    }
    if (ids.has(entry.id)) throw new SwError('invalid_state', `duplicate registry id: ${entry.id}`);
    if (paths.has(entry.path)) throw new SwError('invalid_state', `duplicate registry path: ${entry.path}`);
    ids.add(entry.id);
    paths.add(entry.path);
    return { id: entry.id, task: entry.task, path: entry.path, mainRepoRoot: entry.mainRepoRoot };
  });
  return { version: 1, workspaces };
}

export function readRegistry(env: NodeJS.ProcessEnv = process.env): Registry {
  const registryPath = getRegistryPath(env);
  let text: string;
  try {
    text = readFileSync(registryPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, workspaces: [] };
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot read registry ${registryPath}: ${message}`, error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('invalid_state', `invalid JSON in registry ${registryPath}: ${message}`, error);
  }
  return validateRegistry(parsed);
}

export function writeRegistry(registry: Registry, env: NodeJS.ProcessEnv = process.env): void {
  const validated = validateRegistry(registry);
  const registryPath = getRegistryPath(env);
  try {
    mkdirSync(path.dirname(registryPath), { recursive: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SwError('io_error', `cannot create registry directory ${path.dirname(registryPath)}: ${message}`, error);
  }
  writeJsonAtomic(registryPath, validated);
}

export function upsertRegistryEntry(entry: RegistryEntry, env: NodeJS.ProcessEnv = process.env): Registry {
  const validatedEntry = makeRegistryEntry(entry.mainRepoRoot, entry.task, entry.path);
  if (entry.id !== validatedEntry.id)
    throw new SwError('invalid_state', 'registry entry id does not match its task and mainRepoRoot');
  const registry = readRegistry(env);
  const sameId = registry.workspaces.find((workspace) => workspace.id === entry.id);
  if (sameId !== undefined) {
    if (sameId.path !== entry.path || sameId.mainRepoRoot !== entry.mainRepoRoot || sameId.task !== entry.task) {
      throw new SwError('invalid_state', `registry id already exists with different data: ${entry.id}`);
    }
    return registry;
  }
  if (registry.workspaces.some((workspace) => workspace.path === entry.path)) {
    throw new SwError('invalid_state', `registry path already exists with a different id: ${entry.path}`);
  }
  const updated: Registry = { version: 1, workspaces: [...registry.workspaces, validatedEntry] };
  writeRegistry(updated, env);
  return updated;
}
