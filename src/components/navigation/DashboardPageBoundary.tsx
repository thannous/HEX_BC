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

function estimateOpening(target: URL) {
  const match = /^\/dashboard\/estimates\/([^/]+)$/.exec(target.pathname);
  if (!match || !UUID_PATTERN.test(match[1]) || target.search || target.hash) return null;
  const from = new URL(window.location.href);
  if (target.origin !== from.origin || parseAffaireRoute(from.pathname)?.depth !== 0 ||
      from.searchParams.get("view") === "documents" || addressOpensDocuments(from)) return null;
  const section = affaireSectionFromLocation(from.searchParams, from.hash);
  return section === "overview" || section === "estimate" ? target.pathname : null;
}

type Page = { pathname: string; key: number; opening: string | null };

export function DashboardPageBoundary({ children, dashboard, estimate }: {
  children: ReactNode;
  dashboard: ReactNode;
  estimate: ReactNode;
}) {
  const pathname = usePathname();
  const [page, setPage] = useState<Page>({ pathname, key: 0, opening: null });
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
      <Suspense key={page.key} fallback={inEstimates ? estimate : dashboard}>
        {children}
      </Suspense>
    </Opening>
  );
}
