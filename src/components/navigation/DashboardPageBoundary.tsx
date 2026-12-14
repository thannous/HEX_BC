"use client";

import { usePathname } from "next/navigation";
import { createContext, Suspense, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { addressOpensDocuments } from "@/components/affaires/useAffaireDocumentsDrawer";
import { affaireSectionFromLocation } from "@/lib/affaires/hub-panels";
import { parseAffaireRoute } from "@/lib/affaires/affaire-route";
import { UUID_PATTERN } from "@/lib/value-guards";

const Opening = createContext<((target: URL) => void) | null>(null);

export function useEstimateOpening() {
  return useContext(Opening);
}

function isEstimateDetail(pathname: string) {
  const match = /^\/dashboard\/estimates\/([^/]+)$/.exec(pathname);
  return Boolean(match && UUID_PATTERN.test(match[1]));
}

function estimateOpening(target: URL) {
  if (!isEstimateDetail(target.pathname) || target.search || target.hash) return null;
  const from = new URL(window.location.href);
  if (target.origin !== from.origin || parseAffaireRoute(from.pathname)?.depth !== 0 ||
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

type Page = { pathname: string; key: number; opening: string | null; direct?: boolean };

export function DashboardPageBoundary({ children, dashboard, estimate }: {
  children: ReactNode;
  dashboard: ReactNode;
  estimate: ReactNode;
}) {
  const pathname = usePathname();
  const [page, setPage] = useState<Page>(() => ({
    pathname, key: 0, opening: null,
    direct: isEstimateDetail(pathname),
  }));
  const expectPage = useCallback((opening: string | null) => {
    setPage(current => current.opening === opening ? current : { ...current, opening });
  }, []);
  const track = useCallback((target: URL) => expectPage(estimateOpening(target)), [expectPage]);

  useEffect(() => {
    const cancel = () => expectPage(null);
    window.addEventListener("popstate", cancel, true);
    return () => window.removeEventListener("popstate", cancel, true);
  }, [expectPage]);

  const inEstimates = pathname.startsWith("/dashboard/estimates/");
  if (page.pathname !== pathname) {
    // Only keep the previous page when a tracked link opens the requested
    // estimate. In particular, retire an editor once its save guard has run.
    const newScreen = inEstimates || page.pathname.split("/")[2] !== pathname.split("/")[2];
    const reset = newScreen && page.opening !== pathname;
    setPage({ pathname, key: page.key + (reset ? 1 : 0), opening: null });
  }

  return (
    <Opening value={track}>
      {page.direct ? (
        <InitialEstimate value={estimate}>{children}</InitialEstimate>
      ) : (
        <Suspense key={page.key} fallback={inEstimates ? estimate : dashboard}>
          {children}
        </Suspense>
      )}
    </Opening>
  );
}
