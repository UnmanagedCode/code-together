import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { toast } from 'sonner';
import { errorText } from '@/core/lib/refusals';
import * as ep from '@/lib/endpoints';
import type { SessionSummary, Submission, Thread, ThreadAnchorInput } from '@/lib/types';
import { useUpdateDelivery } from './updates';

/**
 * The open session's threads and the human's thread writes, for every component that shows a thread. A write that
 * succeeds reloads the session (its SSE event would too) and answers true; a refusal is a toast and answers false. A
 * comment that composed an update (written while the worker works) is handed to its delivery (`useUpdateDelivery`).
 */
export interface ThreadsCtx {
  session: SessionSummary;
  threads: Thread[];
  /** False once the session is closed: cards show no reply box or controls, and no grid selects lines. */
  writable: boolean;
  create: (anchor: ThreadAnchorInput, body: string) => Promise<boolean>;
  reply: (threadId: string, body: string) => Promise<boolean>;
  setStatus: (threadId: string, status: Thread['status']) => Promise<boolean>;
}

const Ctx = createContext<ThreadsCtx | null>(null);

export function ThreadsProvider({ session, threads, onChanged, children }: { session: SessionSummary; threads: Thread[]; onChanged: () => void; children: ReactNode }) {
  const delivery = useUpdateDelivery(session.id, onChanged);
  const value = useMemo<ThreadsCtx>(() => {
    const write = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        onChanged();
        return true;
      } catch (e) {
        toast.error(errorText(e));
        return false;
      }
    };
    // The delivery runs on: the comment box is done once the message is stored.
    const comment = (fn: () => Promise<{ update: Submission | null }>) => write(async () => {
      const { update } = await fn();
      if (update) void delivery.deliver(update);
    });
    return {
      session, threads, writable: session.status !== 'closed',
      create: (anchor, body) => comment(() => ep.createThread(session.id, { anchor, body })),
      reply: (tid, body) => comment(() => ep.postMessage(session.id, tid, body)),
      setStatus: (tid, status) => write(() => ep.patchThread(session.id, tid, status)),
    };
  }, [session, threads, onChanged, delivery]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useThreads(): ThreadsCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useThreads outside a ThreadsProvider');
  return ctx;
}
