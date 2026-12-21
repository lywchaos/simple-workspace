export type SwErrorCode =
  | 'usage_error'
  | 'not_in_git_repo'
  | 'manifest_not_found'
  | 'invalid_manifest'
  | 'invalid_task'
  | 'invalid_ref'
  | 'repo_exists'
  | 'repo_not_found'
  | 'workspace_exists'
  | 'workspace_not_found'
  | 'invalid_state'
  | 'invalid_transition'
  | 'branch_exists'
  | 'git_error'
  | 'io_error'
  | 'rollback_failed';

const USAGE_ERROR_CODES = new Set<SwErrorCode>(['usage_error']);

export class SwError extends Error {
  readonly code: SwErrorCode;
  readonly exitCode: number;

  constructor(code: SwErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SwError';
    this.code = code;
    this.exitCode = USAGE_ERROR_CODES.has(code) ? 2 : 1;
  }
}

export function isSwError(error: unknown): error is SwError {
  return error instanceof SwError;
}

export function toSwError(error: unknown, fallbackCode: SwErrorCode = 'io_error'): SwError {
  if (isSwError(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new SwError(fallbackCode, message, error);
}
