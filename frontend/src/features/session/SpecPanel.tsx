import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Loading } from '@/core/common/States';
import { ApiError } from '@/core/lib/api';
import { errorText } from '@/core/lib/refusals';
import { Markdown } from '@/core/threads/Markdown';
import * as ep from '@/lib/endpoints';
import type { Author, SpecVersion } from '@/lib/types';
import { RowDiff } from '@/features/round/Hunks';
import { useSpecVersion } from '@/state/session';

const byLabel = (a: Author) => (a.kind === 'human' ? 'you' : a.role);

/** An unsaved edit of the spec: its text, the version it was started from, and whether a save found the spec moved on. */
export interface SpecDraft { text: string; base: number; conflict: boolean }

/**
 * The agreed spec: any version, rendered or as its changes from the version before; the current one can be edited
 * (`editable`). The unsaved edit (`draft`) is the caller's, so it outlives this panel being unmounted. A save goes against
 * the version the edit started from: a newer version arriving meanwhile is shown, and the save is refused
 * (SPEC_CONFLICT), keeping the draft; saving after that refusal writes it over the version then current.
 */
export function SpecPanel({ sessionId, spec, editable, draft: edit, onDraft, onChanged }: {
  sessionId: string; spec: SpecVersion; editable: boolean; draft: SpecDraft | null; onDraft: (d: SpecDraft | null) => void; onChanged: () => void;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const [changes, setChanges] = useState(false);
  const [saving, setSaving] = useState(false);
  const draft = edit?.text ?? null;
  const conflict = edit?.conflict ?? false;
  const movedOn = edit !== null && spec.version !== edit.base;
  const v = picked ?? spec.version;
  const past = useSpecVersion(sessionId, v !== spec.version ? v : null);
  const shown = v === spec.version ? spec : past.data?.spec;

  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try {
      // After a refusal the user has seen the version that is current now: the save replaces that one.
      await ep.putSpec(sessionId, { text: draft, base: conflict ? spec.version : edit!.base });
      onDraft(null);
      setPicked(null);
      onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SPEC_CONFLICT') {
        onDraft({ ...edit!, conflict: true });
        onChanged();
      } else toast.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const editing = draft !== null;
  return (
    <section aria-label="Spec" className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Spec</h3>
        <select
          aria-label="Spec version" value={v} disabled={editing} onChange={(e) => setPicked(Number(e.target.value))}
          className="h-7 rounded-md border border-input bg-transparent px-1 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {Array.from({ length: spec.version }, (_, i) => spec.version - i).map((n) => (
            <option key={n} value={n}>v{n}{n === spec.version ? ' (current)' : ''}</option>
          ))}
        </select>
        {editable && !editing && v === spec.version && (
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => onDraft({ text: spec.text, base: spec.version, conflict: false })}>Edit</Button>
        )}
      </div>
      {shown && !editing && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground wrap-anywhere">by {byLabel(shown.by)}{shown.note ? ` · ${shown.note}` : ''}</p>
          {v > 1 && (
            <Button size="sm" variant={changes ? 'secondary' : 'ghost'} aria-pressed={changes} onClick={() => setChanges(!changes)}>Changes since v{v - 1}</Button>
          )}
        </div>
      )}
      {editing ? (
        <div className="flex flex-col gap-2">
          {(conflict || movedOn) && (
            <Alert variant="destructive">
              <AlertDescription>
                {conflict
                  ? <>The spec changed to v{spec.version} while you were editing. Your text is kept: compare it with v{spec.version}, then save to replace it.</>
                  : <>The spec changed to v{spec.version} while you were editing. Your text is kept; saving asks before it replaces v{spec.version}.</>}
              </AlertDescription>
            </Alert>
          )}
          <Textarea aria-label="Spec text" value={draft} onChange={(e) => onDraft({ ...edit!, text: e.target.value })} className="min-h-48 font-mono text-xs" />
          <div className="flex gap-2">
            <Button size="sm" disabled={saving || !draft.trim()} onClick={save}>Save as v{spec.version + 1}</Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => onDraft(null)}>Cancel</Button>
          </div>
        </div>
      ) : !shown ? <Loading label="Loading spec version" rows={3} />
        : changes && shown.diff ? <RowDiff rows={shown.diff} label={`Changes from v${shown.version - 1} to v${shown.version}`} wrap />
          : <div className="text-sm wrap-anywhere"><Markdown body={shown.text} /></div>}
    </section>
  );
}
