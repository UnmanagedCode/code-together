import { Refusal } from './core/refusals.js';

/** The longest spec text a version may hold, in characters. */
export const MAX_SPEC_CHARS = 50_000;

/** `text` as a spec version's text: a non-blank string of at most MAX_SPEC_CHARS, else INVALID_ARGUMENT or BODY_TOO_LARGE. */
export function checkSpec(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Refusal('INVALID_ARGUMENT', 'spec must be a non-blank string');
  if (text.length > MAX_SPEC_CHARS) throw new Refusal('BODY_TOO_LARGE', `spec is ${text.length} characters; the limit is ${MAX_SPEC_CHARS}`);
  return text;
}

/** The current spec version of a session. */
export const currentSpec = (session) => session.spec[session.spec.length - 1];
