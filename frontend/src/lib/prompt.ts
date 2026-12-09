// The backend's own renderPrompt (pure, no Node imports): the dialog's prompt preview is rendered from the preview's
// `prompt` input exactly as compose will render it, so typing a note or message never asks the backend again.
import { gateOf, renderPrompt } from '../../../src/prompt.js';

export { HOLDING_ANCHORS } from '../../../src/prompt.js';
import type { Choice, Gate, Recap } from './types';

/** The prompt compose would send for `recap` with this choice and note, trimmed as compose trims them. */
export function promptText(recap: Recap, choice: Choice, note: string): string {
  const message = choice.mode === 'commit' ? choice.message?.trim() || null : null;
  const body = note.trim();
  return renderPrompt({ ...recap.prompt, choice: { ...choice, message }, note: body ? { id: recap.noteId, body } : null });
}

/** What would hold a submission composed from `recap` with this note for the conductor, as compose decides it (`gateOf`); null: it goes to the worker at once. */
export function heldFor(recap: Recap, note: string): Gate | null {
  const body = note.trim();
  return gateOf(recap.holds, body ? { id: recap.noteId, body } : null);
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A gate's reasons, for the dialog and the held banner. */
export function holdReasons(gate: Gate): string[] {
  return [
    gate.spec ? `your spec change v${gate.spec.from} → v${gate.spec.to}` : '',
    gate.note ? 'your note' : '',
    gate.threads.length ? `${plural(gate.threads.length, 'new comment')}` : '',
  ].filter(Boolean);
}
