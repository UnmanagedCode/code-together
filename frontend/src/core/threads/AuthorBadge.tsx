// Copied from code-review frontend/src/features/threads/AuthorBadge.tsx; adapted: code-together's authors (you, the worker, a conductor), named by role with the session id beside an agent's; imports point into `core/`
import { Badge } from '@/components/ui/badge';
import type { Author } from '@/lib/types';

export function AuthorBadge({ author }: { author: Author }) {
  if (author.kind === 'human') return <Badge variant="secondary">You</Badge>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Badge variant={author.role === 'conductor' ? 'plan' : 'info'}>{author.role}</Badge>
      <span className="min-w-0 truncate text-xs text-muted-foreground" title={author.sessionId}>{author.sessionId.slice(0, 8)}</span>
    </span>
  );
}
