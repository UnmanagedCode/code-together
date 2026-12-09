// The backend's own renderPrompt (pure, no Node imports): the dialog's prompt preview is rendered from the preview's
// `prompt` input exactly as compose will render it, so typing a note or message never asks the backend again.
import { renderPrompt } from '../../../src/prompt.js';
import type { Choice, Recap } from './types';

/** The prompt compose would send for `recap` with this choice and note, trimmed as compose trims them. */
export function promptText(recap: Recap, choice: Choice, note: string): string {
  const message = choice.mode === 'commit' ? choice.message?.trim() || null : null;
  const body = note.trim();
  return renderPrompt({ ...recap.prompt, choice: { ...choice, message }, note: body ? { id: recap.noteId, body } : null });
}
