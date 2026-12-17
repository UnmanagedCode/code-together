import { MessageSquarePlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ChipContent } from '@/core/lib/bridge';
import { useAddToPrompt } from '@/state/addToPrompt';

const LINK = 'shrink-0 font-sans text-xs text-primary underline-offset-2 hover:underline';

/**
 * Puts code on the worker's prompt as a context chip. `toolbar`: a button for a selection's action row; `link`: a
 * text link for a hunk header, named by `label` ("L6–16 of a.js"). Nothing without a cc that takes chips.
 */
export function AddToPromptButton({ build, label, variant }: { build: () => ChipContent; label?: string; variant: 'toolbar' | 'link' }) {
  const { available, busy, add } = useAddToPrompt();
  if (!available) return null;
  const onClick = () => { void add(build); };
  if (variant === 'link') {
    return <button type="button" aria-label={`Add ${label ?? 'this'} to prompt`} aria-disabled={busy || undefined} onClick={onClick} className={LINK}>Add to prompt</button>;
  }
  return (
    <Button type="button" size="sm" variant="outline" aria-disabled={busy || undefined} onClick={onClick}>
      <MessageSquarePlusIcon />Add to prompt
    </Button>
  );
}
