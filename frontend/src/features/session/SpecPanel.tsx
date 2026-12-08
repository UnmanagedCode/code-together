import { Markdown } from '@/core/threads/Markdown';
import type { SessionDetail } from '@/lib/types';

/** The agreed spec, current version, rendered read-only. */
export function SpecPanel({ spec }: { spec: SessionDetail['spec'] }) {
  return (
    <section aria-label="Spec" className="flex flex-col gap-2 p-3">
      <h3 className="text-sm font-semibold">Spec <span className="font-normal text-muted-foreground">v{spec.version}</span></h3>
      <div className="text-sm wrap-anywhere"><Markdown body={spec.text} /></div>
    </section>
  );
}
