#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SwError, toSwError } from './errors.ts';
import { findMainRepoRoot } from './git.ts';
import { addRepoToManifest, initManifest, readManifest } from './manifest.ts';
import { readRegistry } from './registry.ts';
import type { ListData, ListEntry, WorkspaceStatus } from './types.ts';
import {
  adoptWorkspace,
  cloneRepoIntoWorkspace,
  createWorkspace,
  getStatus,
  readWorkspaceState,
  transitionWorkspace,
} from './workspace.ts';

const VERSION = '0.1.0';

type CommandName = 'init' | 'add' | 'create' | 'adopt' | 'clone' | 'status' | 'list' | 'start' | 'done' | 'cancel';

interface ParsedCommand {
  command: CommandName;
  positionals: string[];
  options: Map<string, string>;
}

const COMMAND_USAGE: Record<CommandName, string> = {
  init: 'init',
  add: 'add <name> <url> [--ref <branch>]',
  create: 'create <task> [--base <ref>]',
  adopt: 'adopt [path] [--name <task>]',
  clone: 'clone <task> <repo> [--ref <branch>]',
  status: 'status [task]',
  list: 'list',
  start: 'start <task>',
  done: 'done <task>',
  cancel: 'cancel <task>',
};

const ALLOWED_OPTIONS: Record<CommandName, ReadonlySet<string>> = {
  init: new Set(),
  add: new Set(['--ref']),
  create: new Set(['--base']),
  adopt: new Set(['--name']),
  clone: new Set(['--ref']),
  status: new Set(),
  list: new Set(),
  start: new Set(),
  done: new Set(),
  cancel: new Set(),
};

const POSITIONAL_COUNTS: Record<CommandName, readonly [number, number]> = {
  init: [0, 0],
  add: [2, 2],
  create: [1, 1],
  adopt: [0, 1],
  clone: [2, 2],
  status: [0, 1],
  list: [0, 0],
  start: [1, 1],
  done: [1, 1],
  cancel: [1, 1],
};

function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(COMMAND_USAGE, value);
}

function usageError(message: string): never {
  throw new SwError('usage_error', message);
}

function parseCommand(args: string[]): ParsedCommand {
  const [command, ...rest] = args;
  if (command === undefined) usageError('missing command; run sw --help');
  if (!isCommandName(command)) usageError(`unknown command: ${command}`);
  const positionals: string[] = [];
  const options = new Map<string, string>();
  let parseOptions = true;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (parseOptions && argument === '--') {
      parseOptions = false;
      continue;
    }
    if (parseOptions && argument.startsWith('--')) {
      const equalsIndex = argument.indexOf('=');
      const name = equalsIndex === -1 ? argument : argument.slice(0, equalsIndex);
      if (!ALLOWED_OPTIONS[command].has(name)) usageError(`unknown option for ${command}: ${name}`);
      if (options.has(name)) usageError(`duplicate option: ${name}`);
      const value = equalsIndex === -1 ? rest[++index] : argument.slice(equalsIndex + 1);
      if (value === undefined || value.length === 0) usageError(`missing value for ${name}`);
      options.set(name, value);
      continue;
    }
    if (parseOptions && argument.startsWith('-')) usageError(`unknown option: ${argument}`);
    positionals.push(argument);
  }
  const [minimum, maximum] = POSITIONAL_COUNTS[command];
  if (positionals.length < minimum || positionals.length > maximum) {
    usageError(`usage: sw ${COMMAND_USAGE[command]}`);
  }
  return { command, positionals, options };
}

function helpText(command?: CommandName): string {
  if (command !== undefined) {
    return `usage: sw ${COMMAND_USAGE[command]}\n\nUse --json before or after the command for JSON output.\n`;
  }
  return `simple-workspace ${VERSION}\n\nUsage: sw [--json] <command> [options]\n\nCommands:\n  ${Object.values(COMMAND_USAGE).join('\n  ')}\n\nOptions:\n  --json       Emit JSON output\n  --help       Show help\n  --version    Show version\n\nExit codes: 0 success, 1 runtime failure, 2 usage error\n`;
}

function writeJson(stream: NodeJS.WriteStream, value: unknown): void {
  stream.write(`${JSON.stringify(value)}\n`);
}

function writeStatusText(stream: NodeJS.WriteStream, workspaces: ReturnType<typeof getStatus>['workspaces']): void {
  if (workspaces.length === 0) {
    stream.write('No workspaces.\n');
    return;
  }
  for (const workspace of workspaces) {
    stream.write(`${workspace.task}\t${workspace.status}\t${workspace.path}\n`);
    for (const repo of workspace.repos) {
      const branch = repo.branch ?? 'detached';
      const cleanliness = repo.dirty === null ? 'missing' : repo.dirty ? 'dirty' : 'clean';
      stream.write(
        `  ${repo.name}\t${branch}\texpected=${repo.expectedBranch ?? '-'}\t${repo.commit ?? '-'}\t${cleanliness}\n`,
      );
    }
  }
}

function listWorkspaces(): ListData {
  const registry = readRegistry();
  const workspaces: ListEntry[] = registry.workspaces.map((entry) => {
    try {
      const state = readWorkspaceState(entry.path, false);
      if (state.task !== entry.task) {
        throw new SwError('invalid_state', `registry task ${entry.task} does not match sidecar task ${state.task}`);
      }
      const primary = state.repos.find((repo) => repo.role === 'primary');
      const primaryPath =
        primary === undefined
          ? null
          : path.isAbsolute(primary.path)
            ? primary.path
            : path.join(entry.path, primary.path);
      return {
        ...entry,
        mode: state.mode,
        status: state.status,
        primaryPath,
        updatedAt: state.updatedAt,
        stale: false,
      };
    } catch (error) {
      const staleError = toSwError(error);
      return {
        ...entry,
        mode: null,
        status: null,
        primaryPath: null,
        updatedAt: null,
        stale: true,
        error: { code: staleError.code, message: staleError.message },
      };
    }
  });
  workspaces.sort(
    (left, right) =>
      left.task.localeCompare(right.task) ||
      left.mainRepoRoot.localeCompare(right.mainRepoRoot) ||
      left.path.localeCompare(right.path),
  );
  return { workspaces };
}

function writeListText(stream: NodeJS.WriteStream, workspaces: ListEntry[]): void {
  if (workspaces.length === 0) {
    stream.write('No workspaces.\n');
    return;
  }
  for (const workspace of workspaces) {
    const suffix = workspace.stale
      ? `stale\t${workspace.error?.code ?? 'invalid_state'}: ${workspace.error?.message ?? ''}`
      : 'ok';
    stream.write(
      `${workspace.task}\t${workspace.mode ?? '-'}\t${workspace.status ?? '-'}\t${workspace.primaryPath ?? '-'}\t${suffix}\n`,
    );
  }
}

export function main(
  args: string[],
  cwd: string = process.cwd(),
  stdout: NodeJS.WriteStream = process.stdout,
  stderr: NodeJS.WriteStream = process.stderr,
): number {
  const json = args.includes('--json');
  const filtered = args.filter((argument) => argument !== '--json');
  try {
    if (filtered.includes('--version')) {
      stdout.write(`${VERSION}\n`);
      return 0;
    }
    if (filtered.includes('--help') || filtered.includes('-h')) {
      const candidate = filtered.find((argument) => isCommandName(argument));
      stdout.write(helpText(candidate));
      return 0;
    }
    const parsed = parseCommand(filtered);
    if (parsed.command === 'list') {
      const result = listWorkspaces();
      if (json) writeJson(stdout, { ok: true, data: result });
      else writeListText(stdout, result.workspaces);
      return 0;
    }
    const mainRepoRoot = findMainRepoRoot(cwd);
    let data: unknown;
    let text = '';
    switch (parsed.command) {
      case 'init': {
        const result = initManifest(mainRepoRoot);
        data = { manifest: result.path, created: result.created };
        text = result.created ? `initialized ${result.path}\n` : `manifest already exists: ${result.path}\n`;
        break;
      }
      case 'add': {
        const result = addRepoToManifest(
          mainRepoRoot,
          parsed.positionals[0],
          parsed.positionals[1],
          parsed.options.get('--ref'),
        );
        data = { manifest: result.path, repo: result.repo };
        text = `added ${result.repo.name} to ${result.path}\n`;
        break;
      }
      case 'create': {
        const result = createWorkspace(
          mainRepoRoot,
          cwd,
          readManifest(mainRepoRoot),
          parsed.positionals[0],
          parsed.options.get('--base'),
        );
        data = result;
        text = result.created
          ? `created workspace ${result.workspace.task} at ${result.workspace.path}\n`
          : `workspace already exists: ${result.workspace.path}\n`;
        break;
      }
      case 'adopt': {
        const result = adoptWorkspace(
          mainRepoRoot,
          readManifest(mainRepoRoot),
          path.resolve(cwd, parsed.positionals[0] ?? '.'),
          parsed.options.get('--name'),
        );
        data = result;
        text = result.adopted
          ? `adopted ${result.workspace.task} at ${result.workspace.path}\n`
          : `workspace already adopted: ${result.workspace.path}\n`;
        break;
      }
      case 'clone': {
        const result = cloneRepoIntoWorkspace(
          mainRepoRoot,
          readManifest(mainRepoRoot),
          parsed.positionals[0],
          parsed.positionals[1],
          parsed.options.get('--ref'),
        );
        data = result;
        text = result.cloned
          ? `cloned ${parsed.positionals[1]} into ${result.workspace.task}\n`
          : `repository already cloned: ${parsed.positionals[1]}\n`;
        break;
      }
      case 'status': {
        const result = getStatus(mainRepoRoot, readManifest(mainRepoRoot), parsed.positionals[0]);
        data = result;
        if (json) break;
        writeStatusText(stdout, result.workspaces);
        return 0;
      }
      case 'start':
      case 'done':
      case 'cancel': {
        const target: WorkspaceStatus =
          parsed.command === 'start' ? 'active' : parsed.command === 'done' ? 'done' : 'canceled';
        const workspace = transitionWorkspace(mainRepoRoot, readManifest(mainRepoRoot), parsed.positionals[0], target);
        data = { workspace };
        text = `${workspace.task} is now ${workspace.status}\n`;
        break;
      }
    }
    if (json) writeJson(stdout, { ok: true, data });
    else stdout.write(text);
    return 0;
  } catch (error) {
    const swError = toSwError(error);
    if (json) writeJson(stderr, { ok: false, error: { code: swError.code, message: swError.message } });
    else stderr.write(`sw: ${swError.message}\n`);
    return swError.exitCode;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
