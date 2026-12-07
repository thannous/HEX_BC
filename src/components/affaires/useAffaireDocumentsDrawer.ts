"use client";

import { useCallback, useRef, useState } from "react";

import { affaireSectionFromLocation } from "@/lib/affaires/hub-panels";
import { writeRouterHistory } from "@/lib/navigation/router-history";

/** The address's keys that open the documents' drawer on a piece or a filter, with the `#intake` hash. */
const DOCUMENT_LINK_KEYS = ["intakeDocument", "intakeFilter"] as const;

/** The address opens the documents' drawer: a piece's or a filter's deep link, or the dossier's own `#intake`. */
export const addressOpensDocuments = (url: URL) =>
  url.hash === "#intake" || DOCUMENT_LINK_KEYS.some((key) => url.searchParams.has(key));

/**
 * The address once the drawer is left: the piece's link taken out, the section and the overview's tab kept (named, so
 * that the page stays where the drawer opened). Left for an anchor of the page, the address names that anchor; dismissed
 * over a piece opened from the brief, it goes back to the brief. Null when the address holds no document link, as for a
 * drawer opened by a button.
 */
export function dismissedDocumentsAddress(href: string, anchor?: string): { url: URL; toBrief: boolean } | null {
  const url = new URL(href);
  if (!url.searchParams.has("briefBlock") && !addressOpensDocuments(url)) return null;
  const toBrief = anchor === undefined && url.searchParams.has("briefBlock");
  const section = affaireSectionFromLocation(url.searchParams, url.hash);
  for (const key of [...DOCUMENT_LINK_KEYS, "briefBlock", "briefEntry"]) url.searchParams.delete(key);
  if (toBrief || anchor) {
    url.hash = toBrief ? "brief" : anchor!;
  } else {
    if (!url.searchParams.has("view")) url.searchParams.set("view", section);
    url.hash = "";
  }
  return { url, toBrief };
}

/**
 * The affaire's documents' drawer: opened by a button, a link or the page's address; dismissed, it takes its link out
 * of the address (replaced, not pushed), so that a later change of the address (an overview's tab, a reload) never opens
 * it again. Back and Forward onto a piece's entry, and a piece's address opened directly, still open it.
 */
export function useAffaireDocumentsDrawer({ scope, onBriefReturn }: {
  /** The piece or the filter the address names: the drawer's content follows it while open, and keeps it while closing. */
  scope: string;
  onBriefReturn: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState(false);
  const [adding, setAdding] = useState(false);
  const [uploadRequest, setUploadRequest] = useState(0);
  const [shownScope, setShownScope] = useState(scope);
  if (open && shownScope !== scope) setShownScope(scope);
  const returnFocus = useRef<HTMLElement | null>(null);
  const briefReturn = useRef(onBriefReturn);
  briefReturn.current = onBriefReturn;

  const openDocuments = useCallback(() => {
    if (document.activeElement instanceof HTMLElement && !document.activeElement.closest(".affaire-documents-drawer")) {
      returnFocus.current = document.activeElement;
    }
    setRequested(true);
    setAdding(false);
    setOpen(true);
  }, []);
  // The dossier's drawer opened on its upload: « Ajouter des pièces » wherever the page offers it.
  const addDocuments = useCallback(() => {
    openDocuments();
    setAdding(true);
    setUploadRequest((request) => request + 1);
  }, [openDocuments]);
  // Left for another place of the page (an anchor, the DPGF's import) or dismissed: the address keeps no document link.
  const closeDocuments = useCallback((anchor?: string) => {
    setOpen(false);
    const left = dismissedDocumentsAddress(window.location.href, anchor);
    if (left && left.url.href !== window.location.href) writeRouterHistory("replace", left.url);
    return left?.toBrief ?? false;
  }, []);
  const onOpenChange = useCallback((next: boolean) => {
    if (next) setOpen(true);
    else if (closeDocuments()) briefReturn.current();
  }, [closeDocuments]);

  return { open, requested, adding, uploadRequest, scope: shownScope, returnFocus, openDocuments, addDocuments, closeDocuments, onOpenChange };
}
