// Copied from code-review frontend/src/features/diff/ViewToggle.tsx; adapted: the segment class is inline
import { Button } from '@/components/ui/button';
import type { DiffView } from './useDiffView';

/** A segment whose active one carries the primary tint, keyed by `aria-pressed`. */
const SEGMENT = 'rounded-none first:rounded-l-md last:rounded-r-md aria-pressed:bg-primary/15 aria-pressed:text-accent-foreground aria-pressed:hover:bg-primary/20 dark:aria-pressed:hover:bg-primary/20';

const VIEWS: { value: DiffView; label: string }[] = [{ value: 'inline', label: 'Inline' }, { value: 'split', label: 'Split' }];

/** Inline / Split segmented toggle for the file's diff. */
export function ViewToggle({ view, onChange }: { view: DiffView; onChange: (v: DiffView) => void }) {
  return (
    <div role="group" aria-label="Diff view" className="inline-flex rounded-md border">
      {VIEWS.map((v) => (
        <Button key={v.value} size="sm" variant="ghost" aria-pressed={view === v.value} className={SEGMENT} onClick={() => onChange(v.value)}>
          {v.label}
        </Button>
      ))}
    </div>
  );
}
