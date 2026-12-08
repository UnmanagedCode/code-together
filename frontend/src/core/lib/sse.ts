// Copied from code-review frontend/src/lib/sse.ts; adapted: event session, SessionEvent {id, rev}; no SharedWorker hub (one in-tab openSource)
import { openSource } from './sseSource';

/**
 * One EventSource on `api/events` per page load. Opened on the first subscriber and never closed by unsubscribing:
 * the list ↔ session swap unmounts every subscriber before the next mounts, and the page, not a component, owns the stream.
 */
export interface SessionEvent { id: string; rev?: number }

let make: (url: string) => EventSource = (url) => new EventSource(url);
/** Test seam: replace the EventSource factory. */
export const setEventSourceFactory = (f: (url: string) => EventSource): void => { make = f; };

const handlers = new Set<(e: SessionEvent) => void>();
const reconnects = new Set<() => void>();
let stream: { close: () => void } | null = null;

function ensureOpen() {
  stream ??= openSource('api/events', (url) => make(url), {
    session(data) {
      try {
        const e = JSON.parse(data) as SessionEvent;
        handlers.forEach((h) => h(e));
      } catch { /* a malformed event carries nothing to act on */ }
    },
    reconnect: () => reconnects.forEach((r) => r()),
  });
}

export function subscribe(fn: (e: SessionEvent) => void): () => void {
  handlers.add(fn);
  ensureOpen();
  return () => { handlers.delete(fn); };
}
export function onReconnect(fn: () => void): () => void {
  reconnects.add(fn);
  ensureOpen();
  return () => { reconnects.delete(fn); };
}

/** Test isolation: close the stream and forget every handler. */
export function resetSse(): void {
  stream?.close();
  stream = null;
  handlers.clear();
  reconnects.clear();
}
