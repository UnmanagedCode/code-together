// Copied from code-review frontend/src/lib/useMediaQuery.ts; adapted: none
import * as React from 'react';

// A second spelling of Tailwind's `md` breakpoint (cc's own wide layout threshold); it must change with any `--breakpoint-md` override.
export const WIDE_QUERY = '(min-width: 48rem)';

/** Whether the media query matches; re-renders when it starts or stops matching. */
export function useMediaQuery(query: string): boolean {
  const subscribe = React.useCallback((onChange: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return React.useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
