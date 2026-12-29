import type { QueuedCapture, TriageNativePlugin } from '../adapters/nativePlugin';

// Capture, startup, resume and background sync can overlap. Never acknowledge
// the native copy until the local store has committed this particular reply.
export function captureSweep(
  queue: Pick<TriageNativePlugin, 'pendingCaptures' | 'acknowledgeCapture'>,
  save: (item: QueuedCapture) => Promise<void>,
  onError: () => void,
): () => Promise<void> {
  let running = false;
  let again = false;
  return async () => {
    again = true;
    if (running) return;
    running = true;
    try {
      while (again) {
        again = false;
        const { items } = await queue.pendingCaptures();
        for (const item of items) {
          await save(item);
          await queue.acknowledgeCapture({ id: item.id });
        }
      }
    } catch {
      // Stop at the first failure. The next wake-up retries the same head.
      onError();
    } finally {
      running = false;
    }
  };
}
