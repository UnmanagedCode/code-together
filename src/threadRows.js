import { anchorLabel } from './core/anchor.js';
import { clean } from './core/text.js';

// A thread as the prompts and notices list it. Server-only: `anchorLabel` lives beside Node imports, so this stays out
// of src/prompt.js, which the UI imports.

export const firstLine = (body) => body.split('\n').find((l) => l.trim()) ?? '';
/** Where a thread sits, for the prompt: `on p3`, `on the session`, else its anchor label (`a.js#L2-L4`, `the spec#L5`). */
export const threadPlace = (a) => (a.kind === 'proposal' ? `on ${clean(a.proposalId)}` : a.kind === 'session' ? 'on the session' : clean(anchorLabel(a)));
/** A thread as the prompt lists it: `line` is the first line of its newest human message. */
export function threadRow(t) {
  const human = t.messages.findLast((m) => m.author.kind === 'human');
  return { id: t.id, place: threadPlace(t.anchor), outdated: !!t.outdated, status: t.status, line: firstLine(human.body) };
}
