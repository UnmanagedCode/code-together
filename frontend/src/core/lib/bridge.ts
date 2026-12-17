// Copied from code-review frontend/src/lib/bridge.ts; adapted: the bridge interface, `getBridge`, `sendPromptWithin`, and the context chip (`setChip`, `canSetChip`, `setChipWithin`) only
export interface BridgeSession { sessionId: string; project: string; worktree: string | null }
export type BridgeResult = { ok: true } | { ok: false; code: string };
/** A context chip for a session's composer: a short `title` and the markdown `data` it carries. */
export interface ChipContent { title: string; data: string }
export interface CcBridge {
  session: BridgeSession | null | undefined;
  onSession(fn: (s: BridgeSession | null) => void): () => void;
  openSession(sessionId: string): Promise<BridgeResult>;
  sendPrompt(sessionId: string, text: string): Promise<BridgeResult>;
  /** Absent in a cc that has no context chips. */
  setChip?(sessionId: string, chip: ChipContent): Promise<BridgeResult>;
}
declare global { interface Window { ccBridge?: CcBridge } }

/** Read on each call, never cached: the bridge is absent standalone and appears only when embedded. */
export const getBridge = (): CcBridge | undefined => window.ccBridge;

export type SendOutcome = BridgeResult | { timedOut: true };

/** `sendPrompt` with our own deadline: a frame that reloads mid-call loses cc's reply. */
export function sendPromptWithin(bridge: CcBridge, sessionId: string, text: string, ms: number): Promise<SendOutcome> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms);
    bridge.sendPrompt(sessionId, text).then(
      (r) => { clearTimeout(timer); resolve(r); },
      () => { clearTimeout(timer); resolve({ ok: false, code: 'HOST_ERROR' }); },
    );
  });
}

/** Whether this cc takes context chips. Read on each call, like `getBridge`. */
export const canSetChip = (): boolean => typeof window.ccBridge?.setChip === 'function';

/** Our deadline for `setChip`, longer than cc's own 10 s chip bound. */
export const SET_CHIP_TIMEOUT_MS = 15_000;

/** `setChip` with our own deadline; never rejects: a rejection or a malformed answer is `HOST_ERROR`. */
export function setChipWithin(bridge: CcBridge, sessionId: string, chip: ChipContent, ms: number): Promise<SendOutcome> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms);
    const done = (r: SendOutcome) => { clearTimeout(timer); resolve(r); };
    Promise.resolve().then(() => bridge.setChip!(sessionId, chip)).then(
      (r) => done(r && typeof (r as { ok?: unknown }).ok === 'boolean' ? r : { ok: false, code: 'HOST_ERROR' }),
      () => done({ ok: false, code: 'HOST_ERROR' }),
    );
  });
}
