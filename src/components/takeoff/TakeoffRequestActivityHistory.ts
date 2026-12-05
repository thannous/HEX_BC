"use client";

import { useState } from "react";

import { useTakeoffRequestActivity } from "./useTakeoffRequestActivity";

/**
 * The older executions of the affaire, a page at a time (« Plus anciennes », « Plus récentes »), with its analyses
 * launched without a request when the reading card lists them. Held by the page, not by the panel that lists them: the
 * page's next step reads which reading the card shows, and that depends on the page of history in view. A linked
 * request or analysis reads no history.
 */
export function useTakeoffRequestHistory({ viewerKey, projectId, linked, includeStandaloneHistory }: {
  viewerKey: string;
  projectId: string;
  linked: boolean;
  includeStandaloneHistory: boolean;
}) {
  const [pages, setPages] = useState([{ offset: 0, standaloneOffset: 0 }]);
  const { offset, standaloneOffset } = pages[pages.length - 1];
  const read = useTakeoffRequestActivity({
    viewerKey, projectId, view: "history", offset, poll: false, enabled: !linked, includeStandaloneHistory, standaloneOffset,
  });
  return { read, pages, setPages, offset, standaloneOffset };
}

export type TakeoffRequestHistory = ReturnType<typeof useTakeoffRequestHistory>;
