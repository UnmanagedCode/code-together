// Copied from code-review frontend/src/lib/bridge.ts; adapted: the bridge interface and `getBridge` only
export interface BridgeSession { sessionId: string; project: string; worktree: string | null }
export type BridgeResult = { ok: true } | { ok: false; code: string };
export interface CcBridge {
  session: BridgeSession | null | undefined;
  onSession(fn: (s: BridgeSession | null) => void): () => void;
  openSession(sessionId: string): Promise<BridgeResult>;
  sendPrompt(sessionId: string, text: string): Promise<BridgeResult>;
}
declare global { interface Window { ccBridge?: CcBridge } }

/** Read on each call, never cached: the bridge is absent standalone and appears only when embedded. */
export const getBridge = (): CcBridge | undefined => window.ccBridge;
