import { SwError } from './errors.ts';
import type { WorkspaceState, WorkspaceStatus } from './types.ts';

export const WORKSPACE_STATUSES = ['created', 'active', 'done', 'canceled'] as const;

export const TRANSITIONS: Record<WorkspaceStatus, readonly WorkspaceStatus[]> = {
  created: ['active', 'canceled'],
  active: ['done', 'canceled'],
  done: [],
  canceled: [],
};

export function isWorkspaceStatus(value: unknown): value is WorkspaceStatus {
  return typeof value === 'string' && (WORKSPACE_STATUSES as readonly string[]).includes(value);
}

export function canTransition(from: WorkspaceStatus, to: WorkspaceStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: WorkspaceStatus, to: WorkspaceStatus, task: string): void {
  if (!canTransition(from, to)) {
    throw new SwError('invalid_transition', `cannot transition workspace ${task} from ${from} to ${to}`);
  }
}

export function applyTransition(
  state: WorkspaceState,
  to: WorkspaceStatus,
  at = new Date().toISOString(),
): WorkspaceState {
  assertTransition(state.status, to, state.task);
  return {
    ...state,
    status: to,
    updatedAt: at,
    history: [...state.history, { from: state.status, to, at }],
  };
}
