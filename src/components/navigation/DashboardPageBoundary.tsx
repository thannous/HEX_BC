"use client";

import { usePathname } from "next/navigation";
import { createContext, Suspense, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { addressOpensDocuments } from "@/components/affaires/useAffaireDocumentsDrawer";
import { affaireSectionFromLocation } from "@/lib/affaires/hub-panels";
import { parseAffaireRoute } from "@/lib/affaires/affaire-route";
import { UUID_PATTERN } from "@/lib/value-guards";

const Opening = createContext<((target: URL) => boolean) | null>(null);

export function useEstimateOpening() {
  return useContext(Opening);
}

function isEstimateDetail(pathname: string) {
  const match = /^\/dashboard\/estimates\/([^/]+)$/.exec(pathname);
  return Boolean(match && UUID_PATTERN.test(match[1]));
}

function isEstimateEditor(pathname: string) {
  return pathname.endsWith("/edit") && isEstimateDetail(pathname.slice(0, -"/edit".length));
}

function estimateOpening(target: URL) {
  if (target.search || target.hash) return null;
  const from = new URL(window.location.href);
  if (target.origin !== from.origin) return null;

  const editor = isEstimateEditor(target.pathname);
  if (editor && target.pathname === from.pathname + "/edit" && !from.search && !from.hash) {
    return target.pathname;
  }
  if ((!editor && !isEstimateDetail(target.pathname)) || parseAffaireRoute(from.pathname)?.depth !== 0 ||
      from.searchParams.get("view") === "documents" || addressOpensDocuments(from)) return null;
  const section = affaireSectionFromLocation(from.searchParams, from.hash);
  return section === "overview" || section === "estimate" ? target.pathname : null;
}

const InitialEstimate = createContext<ReactNode>(null);

// The first HTML response has no previous page to keep on screen. Only a
// large or slow estimate needs a separate shell. Transitions keep their outer boundary.
export function InitialEstimateBoundary({ children, stream }: { children: ReactNode; stream: boolean }) {
  const fallback = useContext(InitialEstimate);
  // A refresh can cross the time threshold. Changing the tree then would
  // remount the delivery form and discard an unsent message.
  const [firstStream] = useState(stream);
  return fallback && firstStream ? <Suspense fallback={fallback}>{children}</Suspense> : children;
}

type Page = { pathname: string; key: number; opening: string | null; initialPath?: string };

export function DashboardPageBoundary({ children, dashboard, estimate }: {
  children: ReactNode;
  dashboard: ReactNode;
  estimate: ReactNode;
}) {
  const pathname = usePathname();
  const [page, setPage] = useState<Page>(() => ({
    pathname, key: 0, opening: null,
    // The editor renders its own accessible skeleton until the first read.
    initialPath: isEstimateDetail(pathname) || isEstimateEditor(pathname) ? pathname : undefined,
  }));
  const expectPage = useCallback((opening: string | null) => {
    setPage(current => current.opening === opening ? current : { ...current, opening });
  }, []);
  const track = useCallback((target: URL) => {
    const opening = estimateOpening(target);
    expectPage(opening);
    return opening?.endsWith("/edit") === true;
  }, [expectPage]);

  useEffect(() => {
    const cancel = () => expectPage(null);
    window.addEventListener("popstate", cancel, true);
    return () => window.removeEventListener("popstate", cancel, true);
  }, [expectPage]);

  const inEstimates = pathname.startsWith("/dashboard/estimates/");
  if (page.pathname !== pathname) {
    // Only keep the previous page when a tracked link opens the requested
    // version. A separate loading boundary on the editor would commit the
    // placeholder first and defer mounting the grid even after its code arrived.
    // Always retire the editor on exit once its save guard has run.
    const newScreen = inEstimates || page.pathname.split("/")[2] !== pathname.split("/")[2];
    const reset = newScreen && page.opening !== pathname;
    setPage({
      pathname, key: page.key + (reset ? 1 : 0), opening: null,
      initialPath: reset ? undefined : page.initialPath,
    });
  }

  return (
    <Opening value={track}>
      {page.initialPath ? (
        <InitialEstimate value={page.initialPath === pathname ? estimate : null}>{children}</InitialEstimate>
      ) : (
        <Suspense key={page.key} fallback={inEstimates ? estimate : dashboard}>
          {children}
        </Suspense>
      )}
    </Opening>
  );
}
