// A pooled session keeps the budget copy it loaded when it opened, so a change made elsewhere
// (the web app, an importer) stayed invisible to its reads for as long as the session lived.
// This pulls from the Actual server before a read, at most once per interval.

export const READ_REFRESH_INTERVAL_MS = 30_000;

let last: { syncId: string; at: number } | null = null;

/** Loading a budget already pulls it, so a read right after a load does not pull again. */
export function noteBudgetPulled(syncId: string, now: number = Date.now()): void {
  last = { syncId, at: now };
}

/**
 * Run `pull` unless this budget was pulled within the interval. A failed pull is reported and
 * swallowed: the read still answers from the local copy. The attempt is recorded either way, so
 * an unreachable server is not retried on every call.
 *
 * Call inside the api lock.
 */
export async function refreshIfStale(
  syncId: string,
  pull: () => Promise<unknown>,
  onError: (error: unknown) => void,
  now: number = Date.now(),
): Promise<void> {
  if (last && last.syncId === syncId && now - last.at < READ_REFRESH_INTERVAL_MS) return;
  last = { syncId, at: now };
  try {
    await pull();
  } catch (error) {
    onError(error);
  }
}

export function _resetReadRefreshForTests(): void {
  last = null;
}
