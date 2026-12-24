"use client";

import { RouteError } from "@/components/layout/error-state";

export default function DashboardMappingsError({
  error,
  retry,
}: Readonly<{
  error: Error & { digest?: string };
  retry: () => void;
}>) {
  return <RouteError error={error} retry={retry} title="Les colonnes de la DPGF n’ont pas pu être chargées" source="route.mappings" />;
}
