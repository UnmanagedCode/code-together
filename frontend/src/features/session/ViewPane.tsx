import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, ErrorState, Loading } from '@/core/common/States';
import { FileDiff } from '@/core/diff/FileDiff';
import type { FileEntry, Hunk } from '@/core/lib/types';
import { useMediaQuery, WIDE_QUERY } from '@/core/lib/useMediaQuery';
import { useFileDiff } from '@/core/state/fileDiff';
import { openFileLink } from '@/lib/openLink';
import { navigate, type Route } from '@/lib/route';
import type { SessionDetail, SessionSummary, ViewName } from '@/lib/types';
import { useCommitFiles } from '@/state/session';
import { useThreads } from '@/state/threads';
import { HunkLink } from '@/features/round/HunkLink';
import { CommitList } from './CommitList';
import { FileList } from './FileList';
import { buildTree, firstFile } from './fileTree';

/** The views shown as a file list beside the open file's diff (Round has its own pane). */
export type FileView = Exclude<ViewName, 'round'>;

const EMPTY: Record<FileView, string> = {
  staged: 'Nothing staged',
  whole: 'No changes against the base branch',
};
const LIST_LABEL: Record<FileView, string> = { staged: 'Staged files', whole: 'Whole worktree files' };

/**
 * The open file's diff. Whole worktree outside a commit shows the working tree, so it carries the file's line threads,
 * takes new ones and offers Open in editor on files the working tree still has, and on each of their hunks the lines to open; Staged and a commit show neither.
 */
function OpenFile({ session, view, commit, entry, onBack }: { session: SessionSummary; view: FileView; commit?: string; entry: FileEntry; onBack?: () => void }) {
  const diff = useFileDiff({ sessionId: session.id, view, commit, path: entry.path, sig: entry.sig });
  const { threads, writable } = useThreads();
  const worktree = view === 'whole' && !commit;
  const mine = useMemo(() => (worktree ? threads.filter((t) => t.anchor.kind === 'lines' && t.anchor.file === entry.path) : []), [worktree, threads, entry.path]);
  const link = worktree && entry.status !== 'deleted' ? openFileLink({ project: session.project, worktree: session.worktree, path: entry.path }) : null;
  const hunkLink = link ? (hunk: Hunk) => <HunkLink editor={{ project: session.project, worktree: session.worktree }} file={entry.path} status={entry.status} hunk={hunk} /> : undefined;
  const extra = (
    <>
      {commit && <Badge variant="info">commit {commit.slice(0, 7)} · read-only</Badge>}
      {link && <Button asChild variant="ghost" size="sm"><a href={link}>Open in editor</a></Button>}
    </>
  );
  return <FileDiff diff={diff} onBack={onBack} extra={extra} hunkExtra={hunkLink} threads={mine} commentable={worktree && writable} chipPlace={worktree ? {} : undefined} />;
}

/**
 * One view of the session: its file list (and in Whole worktree the commits) beside the open file's diff; on a phone the
 * list, or the open file with a way back. The collapsed folders of the list are the caller's (`collapsed`).
 */
export function ViewPane({ detail, view, route, collapsed, onCollapsedChange }: {
  detail: SessionDetail; view: FileView; route: Route; collapsed: ReadonlySet<string>; onCollapsedChange: (next: ReadonlySet<string>) => void;
}) {
  const wide = useMediaQuery(WIDE_QUERY);
  const listing = detail.views![view];
  const commit = view === 'whole' ? route.commit : undefined;
  const commitFiles = useCommitFiles(detail.session.id, commit);
  const files: FileEntry[] | undefined = commit ? commitFiles.data?.files : listing.files;
  const commits = view === 'whole' ? detail.views!.whole.commits : null;

  // On a wide screen the default is the tree's top file, the first row of the list.
  const top = useMemo(() => (files ? firstFile(buildTree(files)) : undefined), [files]);
  const chosen = route.file ?? (wide ? top : undefined);
  const entry = files?.find((f) => f.path === chosen);
  const list = (
    <>
      {commits && commits.length > 0 && <CommitList commits={commits} selected={commit} />}
      {commit && commitFiles.error ? <ErrorState error={commitFiles.error} onRetry={() => commitFiles.reload()} />
        : !files ? <Loading label="Loading files" />
          : files.length ? <FileList files={files} selected={chosen} reveal={route.file} label={LIST_LABEL[view]} collapsed={collapsed} onCollapsedChange={onCollapsedChange} />
            : <Empty title={commit ? 'This commit changes no files' : EMPTY[view]} />}
    </>
  );
  const diff = !files ? null
    : entry ? <OpenFile key={`${commit}\0${entry.path}`} session={detail.session} view={view} commit={commit} entry={entry} onBack={wide ? undefined : () => navigate({ file: undefined })} />
      : chosen ? <Empty title="That file is no longer in this view" />
        : files.length ? <Empty title="Select a file to see its changes" /> : null;

  if (!wide) return <div className="min-h-0 flex-1 overflow-auto">{route.file ? diff : list}</div>;
  return (
    <div className="flex min-h-0 flex-1">
      <div className="w-64 shrink-0 overflow-auto border-r">{list}</div>
      <div className="min-w-0 flex-1 overflow-auto">{diff}</div>
    </div>
  );
}
