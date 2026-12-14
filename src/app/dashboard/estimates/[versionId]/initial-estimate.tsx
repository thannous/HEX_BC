import type { ReactElement } from "react";

import { InitialEstimateBoundary } from "@/components/navigation/DashboardPageBoundary";

/** Render a fast initial response in one pass. A slow read, or a known
 * large document, must not hold back the shell and its progress indicator.
 * The hint cannot authorize, replace or delay the actual response. */
export async function renderInitialEstimate(content: Promise<ReactElement>, large?: Promise<boolean>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 200); });
    const first: Promise<ReactElement | null>[] = [content, timeout];
    if (large) first.push(large.then(value => value ? null : content, () => content));
    const initial = await Promise.race(first);
    // Keep the root stable across refreshes so unsaved input survives.
    return <InitialEstimateBoundary stream={!initial}>{initial ?? content}</InitialEstimateBoundary>;
  } finally {
    clearTimeout(timer);
  }
}
