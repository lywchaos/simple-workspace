export type WorkspaceStatus =
  | 'created'
  | 'active'
  | 'done'
  | 'canceled';

export type RepoRole = 'primary' | 'dependency';
export type WorkspaceMode = 'create' | 'adopt';

export interface RepoDefinition {
  name: string;
  url: string;
  ref?: string;
}

export interface Manifest {
  version: 1;
  workspaceRoot: string;
  repos: RepoDefinition[];
}

export interface WorkspaceStateRepo {
  name: string;
  role: RepoRole;
  path: string;
  url: string;
  branch: string | null;
  ref: string;
}

export interface StateTransition {
  from: WorkspaceStatus | null;
  to: WorkspaceStatus;
  at: string;
}

export interface WorkspaceState {
  version: 1;
  mode: WorkspaceMode;
  task: string;
  status: WorkspaceStatus;
  createdAt: string;
  updatedAt: string;
  history: StateTransition[];
  repos: WorkspaceStateRepo[];
}

export interface RepoStatus {
  name: string;
  role: RepoRole;
  path: string;
  branch: string | null;
  expectedBranch: string | null;
  commit: string | null;
  dirty: boolean | null;
  ahead: number | null;
  behind: number | null;
  exists: boolean;
}

export interface WorkspaceStatusEntry {
  task: string;
  path: string;
  status: WorkspaceStatus;
  updatedAt: string;
  repos: RepoStatus[];
}

export interface StatusData {
  workspaces: WorkspaceStatusEntry[];
}

export interface WorkspaceSummary {
  task: string;
  path: string;
  status: WorkspaceStatus;
  updatedAt: string;
}

export interface RegistryEntry {
  id: string;
  task: string;
  path: string;
  mainRepoRoot: string;
}

export interface Registry {
  version: 1;
  workspaces: RegistryEntry[];
}

export interface ListEntry extends RegistryEntry {
  mode: WorkspaceMode | null;
  status: WorkspaceStatus | null;
  primaryPath: string | null;
  updatedAt: string | null;
  stale: boolean;
  error?: { code: string; message: string };
}

export interface ListData {
  workspaces: ListEntry[];
}
