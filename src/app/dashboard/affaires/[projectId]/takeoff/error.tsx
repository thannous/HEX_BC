"use client";

import { RouteError } from "@/components/layout/error-state";

export default function DashboardAffairesProjectIdTakeoffError({
  error,
  retry,
}: Readonly<{
  error: Error & { digest?: string };
  retry: () => void;
}>) {
  // A rejected dynamic import is cached for the lifetime of the page.
  const retryPage = error?.name === "ChunkLoadError" ? () => window.location.reload() : retry;

  return <RouteError error={error} retry={retryPage} title="Les métrés n’ont pas pu être chargés" source="route.affaires.takeoff" />;
}
