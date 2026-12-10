import { Columns2Icon, Maximize2Icon, PanelLeftCloseIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Loading } from '@/core/common/States';
import { ApiError } from '@/core/lib/api';
import { errorText } from '@/core/lib/refusals';
import { Markdown } from '@/core/threads/Markdown';
import { ThreadCard } from '@/core/threads/ThreadCard';
import { onLines } from '@/core/lib/ranges';
import { useRoute } from '@/lib/route';
import { useThreads } from '@/state/threads';
import * as ep from '@/lib/endpoints';
import type { Author, SpecVersion } from '@/lib/types';
import { RowDiff } from '@/features/round/Hunks';
import { useSpecVersion } from '@/state/session';
import { SpecSource } from './SpecSource';

const byLabel = (a: Author) => (a.kind === 'human' ? 'you' : a.role);

/** An unsaved edit of the spec: its text, the version it was started from, and whether a save found the spec moved on. */
export interface SpecDraft { text: string; base: number; conflict: boolean }

/** How a version is shown: rendered, its numbered source lines, or its changes from the version before. */
export type SpecView = 'rendered' | 'source' | 'changes';

/**
 * The agreed spec: any version, rendered or as its changes from the version before; the current one can be edited
 * (`editable`). The unsaved edit (`draft`) is the caller's, so it outlives this panel being unmounted. A save goes against
 * the version the edit started from: a newer version arriving meanwhile is shown, and the save is refused
 * (SPEC_CONFLICT), keeping the draft; saving after that refusal writes it over the version then current.
 * Source shows a version's numbered lines; on the current one, its spec threads sit under their lines and selected lines
 * start a new one. The current version lists the spec threads that have no line to sit on (all of them, Rendered).
 * The view (`view`) is the caller's too: it decides the page layout and outlives a remount. Starting an edit shows the
 * rendered spec. `layout`, when given, offers the button that moves the spec between the full window and the left pane.
 * `pane`, when given (the resizable left pane), adds the button that collapses it; `controls` is the id of the element it hides. A new `landing` remounts the listed spec threads, so a repeated jump to one lands on its card again.
 */
export function SpecPanel({ sessionId, spec, editable, draft: edit, onDraft, view, onView, layout, pane, landing = 0, onChanged }: {
  sessionId: string; spec: SpecVersion; editable: boolean; draft: SpecDraft | null; onDraft: (d: SpecDraft | null) => void;
  view: SpecView; onView: (v: SpecView) => void; layout?: { full: boolean; onFull: (full: boolean) => void };
  pane?: { controls: string; onCollapse: () => void }; landing?: number; onChanged: () => void;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const changes = view === 'changes';
  const source = view === 'source';
  const { threads, writable } = useThreads();
  const specThreads = threads.filter((t) => t.anchor.kind === 'spec');
  // A routed spec thread opens the current version: its source, where a live one sits; an outdated one is listed.
  const routed = useRoute().thread;
  const routedSpec = specThreads.find((t) => t.id === routed);
  const routedLive = !!routedSpec && onLines(routedSpec);
  useEffect(() => {
    if (!routedSpec) return;
    setPicked(null);
    if (routedLive) onView('source');
    else if (changes) onView('rendered');
  }, [routed, !!routedSpec, routedLive]);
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
  const current = v === spec.version;
  // Source places the live threads on their lines; the rest (outdated ones) list below it. Rendered lists them all.
  const listed = source && !changes ? specThreads.filter((t) => !onLines(t)) : specThreads;
  return (
    <section aria-label="Spec" className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Spec</h3>
        <select
          aria-label="Spec version" value={v} disabled={editing}
          // v1 has no changes to show (nor a Changes button to leave by).
          onChange={(e) => { const n = Number(e.target.value); setPicked(n); if (n === 1 && changes) onView('rendered'); }}
          className="h-7 rounded-md border border-input bg-transparent px-1 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {Array.from({ length: spec.version }, (_, i) => spec.version - i).map((n) => (
            <option key={n} value={n}>v{n}{n === spec.version ? ' (current)' : ''}</option>
          ))}
        </select>
        <div className="ml-auto flex gap-2">
          {editable && !editing && v === spec.version && (
            <Button size="sm" variant="outline" onClick={() => { onView('rendered'); onDraft({ text: spec.text, base: spec.version, conflict: false }); }}>Edit</Button>
          )}
          {layout && (
            <Button size="sm" variant="outline" onClick={() => layout.onFull(!layout.full)}>
              {layout.full ? <Columns2Icon aria-hidden /> : <Maximize2Icon aria-hidden />}
              {layout.full ? 'Side by side' : 'Full window'}
            </Button>
          )}
          {pane && (
            <Button size="icon-sm" variant="ghost" aria-label="Hide spec panel" aria-expanded aria-controls={pane.controls} onClick={pane.onCollapse}>
              <PanelLeftCloseIcon aria-hidden />
            </Button>
          )}
        </div>
      </div>
      {shown && !editing && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground wrap-anywhere">by {byLabel(shown.by)}{shown.note ? ` · ${shown.note}` : ''}</p>
          <Button size="sm" variant={source ? 'secondary' : 'ghost'} aria-pressed={source} onClick={() => onView(source ? 'rendered' : 'source')}>Source</Button>
          {v > 1 && (
            <Button size="sm" variant={changes ? 'secondary' : 'ghost'} aria-pressed={changes} onClick={() => onView(changes ? 'rendered' : 'changes')}>Changes since v{v - 1}</Button>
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
          : source ? <SpecSource key={shown.version} spec={shown} threads={current ? specThreads : []} commentable={current && writable} />
            : <div className="text-sm wrap-anywhere"><Markdown body={shown.text} /></div>}
      {current && !editing && listed.length > 0 && (
        <section key={landing} aria-label="Spec threads" className="flex flex-col gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">{source ? 'Spec threads without a line' : 'Spec threads'}</h4>
          {/* A live thread routed here lands on its line in Source, so its copy in this list leaves the focus to that one. */}
          {listed.map((t) => <ThreadCard key={t.id} thread={t} showLocation takesFocus={!onLines(t)} />)}
        </section>
      )}
    </section>
  );
}
