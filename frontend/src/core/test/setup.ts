// Copied from code-review frontend/src/test/setup.ts; adapted: resets only the module state code-together has; imports point into `core/`
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetRoute } from '@/lib/route';
import { resetSse } from '@/core/lib/sse';
import { resetDiffPrefs } from '@/core/state/diffPrefs';
import { resetResources } from '@/core/state/resource';
import { resetDrafts } from '@/core/state/drafts';

afterEach(() => {
  cleanup();
  resetResources();
  resetSse();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete window.ccBridge;
  localStorage.clear();
  resetDiffPrefs();
  resetDrafts();
  history.replaceState(null, '', '?');
  resetRoute();
});
