import { api } from '@/core/lib/api';
import type { Side } from '@/core/lib/types';
import type { Choice, DiffResponse, FileLines, Recap, RoundHistory, SessionDetail, SessionSummary, SpecVersion, Submission, Thread, ThreadAnchorInput, ViewName } from './types';

/** Every backend call the UI makes, one function per route (see docs/protocol.md). */
const query = (params: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};
const base = (id: string) => `api/sessions/${encodeURIComponent(id)}`;

export const sessions = (status: 'open' | 'all') => api<{ ok: true; sessions: SessionSummary[] }>(`api/sessions${query({ status })}`);
export const session = (id: string) => api<SessionDetail>(base(id));
export const diff = (id: string, p: { view: ViewName; path?: string; commit?: string }) => api<DiffResponse>(`${base(id)}/diff${query(p)}`);
export const fileLines = (id: string, p: { view: ViewName; path: string; side: Side; start: number; end: number; commit?: string }) =>
  api<FileLines>(`${base(id)}/file${query(p)}`);

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
export const specVersion = (id: string, v: number) => api<{ ok: true; spec: SpecVersion }>(`${base(id)}/spec/${v}`);
export const putSpec = (id: string, body: { text: string; base: number }) =>
  api<{ ok: true; spec: { version: number; at: string; unchanged: boolean } }>(`${base(id)}/spec`, json('PUT', body));
type VerdictReply = { ok: true; proposal: { id: string; verdict: 'approved' | 'rejected' | null; accepted: string[] } };
export const putVerdict = (id: string, pid: string, verdict: 'approved' | 'rejected' | null) =>
  api<VerdictReply>(`${base(id)}/proposals/${encodeURIComponent(pid)}/verdict`, json('PUT', { verdict }));
export const putAccepted = (id: string, pid: string, body: { hunks: string[]; accepted: boolean }) =>
  api<VerdictReply>(`${base(id)}/proposals/${encodeURIComponent(pid)}/accepted`, json('PUT', body));

type ThreadReply = { ok: true; thread: Thread };
/** A human message's answer: its thread, and the update it composed while the worker works (else null). */
type MessageReply = ThreadReply & { update: Submission | null };
const thread = (id: string, tid: string) => `${base(id)}/threads/${encodeURIComponent(tid)}`;
export const createThread = (id: string, body: { anchor: ThreadAnchorInput; body: string }) => api<MessageReply>(`${base(id)}/threads`, json('POST', body));
export const postMessage = (id: string, tid: string, body: string) => api<MessageReply>(`${thread(id, tid)}/messages`, json('POST', { body }));
export const patchThread = (id: string, tid: string, status: Thread['status']) => api<ThreadReply>(thread(id, tid), json('PATCH', { status }));

export interface SubmitInput { choice: Choice; note?: string }
export const previewSubmission = (id: string, body: { choice: Choice }) => api<{ ok: true; recap: Recap }>(`${base(id)}/submissions/preview`, json('POST', body));
export const checkResend = (id: string, sid: string) => api<{ ok: true; submission: Submission }>(`${base(id)}/submissions/${encodeURIComponent(sid)}/check`, json('POST', {}));
export const compose = (id: string, body: SubmitInput) => api<{ ok: true; submission: Submission }>(`${base(id)}/submissions`, json('POST', body));
export const submissionResult = (id: string, sid: string, body: { ok: boolean; code?: string }) =>
  api<{ ok: true; submission: Submission }>(`${base(id)}/submissions/${encodeURIComponent(sid)}/result`, json('POST', body));
export const roundHistory = (id: string, n: number) => api<RoundHistory>(`${base(id)}/rounds/${n}`);
