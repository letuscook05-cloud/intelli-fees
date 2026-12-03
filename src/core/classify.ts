/**
 * Decides what to do with a failed push. This is the heart of "never lose data":
 *
 *  retry   -> network problem / server down. Keep item pending, STOP this run (we're offline).
 *  auth    -> session expired / not allowed. Keep pending, STOP, ask the user to sign in again.
 *  defer   -> depends on something not on the server yet (FK violation). Keep pending, skip, try next run.
 *  blocked -> will never succeed as-is (e.g. duplicate receipt number from a DIFFERENT payment).
 *             Kept locally and flagged for a human; it never stalls the rest of the queue.
 *
 * Nothing here ever deletes a record.
 */
export type PushResult =
  | { kind: 'ok' }
  | { kind: 'retry'; error: string }
  | { kind: 'auth'; error: string }
  | { kind: 'defer'; error: string }
  | { kind: 'blocked'; error: string };

export interface RemoteError {
  code?: string | null;
  message?: string | null;
  status?: number | null;
}

const NETWORK_RE = /failed to fetch|network|timeout|timed out|abort|load failed|offline|econn|enotfound/i;

export function classifyPushError(err: RemoteError): PushResult {
  const message = err.message || 'Unknown error';
  const code = err.code ?? '';
  const status = err.status ?? 0;

  if (code === '42501' || status === 401 || status === 403 || code === 'PGRST301' || /jwt/i.test(message)) {
    return { kind: 'auth', error: message };
  }
  if (code === '23503') return { kind: 'defer', error: message };
  if (code === '23505') return { kind: 'blocked', error: `Duplicate: ${message}` };
  // Server errors, or a request that never completed (no Postgres code + network-ish message).
  if (status >= 500 || (!code && (status === 0 || NETWORK_RE.test(message)))) {
    return { kind: 'retry', error: message };
  }
  return { kind: 'blocked', error: message };
}
