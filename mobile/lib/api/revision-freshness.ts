// Match the existing QualityProvider freshness window for field use.
export const REVISION_STALE_MS = 2 * 60 * 1000;

export function revisionNeedsRefresh(generatedAt: string | null | undefined, now = Date.now()) {
  const fetchedAt = generatedAt ? Date.parse(generatedAt) : NaN;
  return !Number.isFinite(fetchedAt) || now - fetchedAt >= REVISION_STALE_MS;
}

export function createRevisionRefreshGate<T>() {
  const inFlight = new Map<string, Promise<T>>();
  return {
    run(key: string, fetch: () => Promise<T>) {
      const running = inFlight.get(key);
      if (running) return { promise: running, inFlight: true };
      const task = fetch().finally(() => inFlight.delete(key));
      inFlight.set(key, task);
      return { promise: task, inFlight: false };
    },
  };
}
