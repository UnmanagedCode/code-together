import type { FileEntry } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { navigate } from '@/lib/route';

const LETTER: Record<FileEntry['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

/** A view's files; choosing one opens it (`file` in the route). */
export function FileList({ files, selected, label }: { files: FileEntry[]; selected: string | undefined; label: string }) {
  return (
    <ul aria-label={label} className="flex flex-col py-1">
      {files.map((f) => (
        <li key={f.path}>
          <button
            type="button" aria-current={f.path === selected || undefined} onClick={() => navigate({ file: f.path })}
            className={cn('flex w-full items-center gap-2 px-3 py-1 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', f.path === selected && 'bg-accent')}
          >
            <span aria-label={f.status} className="w-3 shrink-0 font-mono text-xs text-muted-foreground">{LETTER[f.status]}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-xs" dir="rtl" title={f.path}><bdi dir="ltr">{f.path}</bdi></span>
            <span className="shrink-0 text-xs"><span className="text-success">+{f.additions}</span> <span className="text-destructive">−{f.deletions}</span></span>
          </button>
        </li>
      ))}
    </ul>
  );
}
