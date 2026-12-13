"use client";

import { RouteError } from "@/components/layout/error-state";

export default function DashboardAffairesProjectIdPlansError({
  error,
  retry,
}: Readonly<{
  error: Error & { digest?: string };
  retry: () => void;
}>) {
  const retryPage = error?.name === "ChunkLoadError" ? () => window.location.reload() : retry;

  return <RouteError error={error} retry={retryPage} title="Les plans de l’affaire n’ont pas pu être chargés" source="route.affaires.plans" />;
}
