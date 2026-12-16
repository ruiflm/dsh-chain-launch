// Lifecycle cleanup core, driven only through grouped public sessionController methods.
// Caller must own sessionId and must never pass a production/original target session here.
export class LifecycleError extends Error {
  constructor(code) { super(`LIFECYCLE_DENIED ${code}`); this.name = 'ChainLifecycleError'; this.code = code; }
}
const deny = (code) => { throw new LifecycleError(code); };
function queueId(item) { return typeof item === 'string' ? item : (item?.itemId ?? item?.id ?? null); }
export async function cleanupTemporarySession(sessionController, sessionId, options = {}) {
  const sc = sessionController;
  if (!sc || typeof sc.state !== 'function' || typeof sc.cancel !== 'function' || typeof sc.updateQueue !== 'function') deny('API_UNAVAILABLE');
  if (typeof sessionId !== 'string' || !sessionId.startsWith('session-lab-') && options.allowNonLab !== true) deny('OWNERSHIP_NOT_PROVEN');
  const waitMs = options.waitTimeoutMs ?? 10000;
  let state = await sc.state({ sessionId }, AbortSignal.timeout(waitMs));
  if (state.running) {
    await sc.cancel({ sessionId });
    const waited = await sc.wait({ sessionId, timeoutMs: waitMs }, AbortSignal.timeout(waitMs + 1000));
    if (waited?.reason !== 'idle' || waited?.state?.running) deny('WAIT_NOT_IDLE');
    state = waited.state;
  }
  const removed = [];
  for (let pass = 0; pass < 32; pass++) {
    const queue = Array.isArray(state?.queue) ? state.queue : [];
    if (queue.length === 0) {
      if (state.running) deny('STILL_RUNNING');
      return { sessionId, running: false, queueCount: 0, removed };
    }
    for (const item of queue) {
      const itemId = queueId(item);
      if (!itemId) deny('QUEUE_ITEM_ID_UNAVAILABLE');
      await sc.updateQueue({ sessionId, itemId, action: { kind: 'remove' } });
      removed.push(itemId);
    }
    state = await sc.state({ sessionId }, AbortSignal.timeout(waitMs));
  }
  deny('QUEUE_NOT_EMPTY');
}
export async function disposeHandle(handle, { drain, parent } = {}) {
  if (!handle || typeof handle.dispose !== 'function') deny('HANDLE_UNAVAILABLE');
  await handle.dispose();
  if (typeof drain === 'function' && parent) await drain([parent]);
  return { disposed: true };
}
