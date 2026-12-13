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

  return <RouteError error={error} retry={retryPage} title="Le centre des métrés n’a pas pu être chargé" source="route.affaires.takeoff" />;
}
