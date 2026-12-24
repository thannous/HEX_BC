"use client";

import { ErrorState } from "@/components/layout/error-state";
import { useScreenErrorReport } from "@/lib/observability/screen-errors";

export default function PortalError({
  error,
  retry,
}: Readonly<{
  error: Error & { digest?: string };
  retry: () => void;
}>) {
  useScreenErrorReport(error, "route.portal");

  return (
    <div className="py-12">
      <ErrorState
        title="Ce devis n’a pas pu être affiché"
        description="Le service est momentanément indisponible. Réessayez dans quelques instants ou contactez votre interlocuteur."
        onRetry={retry}
        digest={error.digest}
      />
    </div>
  );
}
