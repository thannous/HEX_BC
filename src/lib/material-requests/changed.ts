"use client";

import { useEffect } from "react";

const EVENT = "mergeone:material-requests-changed";

/**
 * Tells the screens of an affaire that its material requests changed outside of them (TI-744: a request saved from
 * the chatbox), so that a list already shown reads them again.
 */
export function announceMaterialRequestsChanged(projectId: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { projectId } }));
}

/** Calls `reload` when the material requests of `projectId` change outside of the screen that shows them. */
export function useMaterialRequestsChanged(projectId: string, reload: () => void) {
  useEffect(() => {
    const listener = (event: Event) => {
      if ((event as CustomEvent<{ projectId?: string }>).detail?.projectId === projectId) reload();
    };
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
  }, [projectId, reload]);
}
