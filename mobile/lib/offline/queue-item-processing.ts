/** Isolate a single mutation failure so callers can continue the queue. */
export async function processQueueItemIndependently(
  process: () => Promise<void>,
  onFailure: (error: unknown) => Promise<void>,
) {
  try {
    await process();
    return true;
  } catch (error) {
    try {
      await onFailure(error);
    } catch {
      // A status-write failure must not turn one mutation into a queue-wide
      // exception. The original queue row and its local evidence remain.
    }
    return false;
  }
}
