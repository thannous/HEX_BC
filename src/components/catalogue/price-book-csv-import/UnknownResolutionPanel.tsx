"use client";

import { Button } from "@/components/ui/button";

type UnknownResolutionPanelProps = {
  unknownSuppliersCount: number;
  unknownProductsCount: number;
  rejectedRowsCount: number;
  isResolving: boolean;
  isCreatingMissing: boolean;
  isSubmitting: boolean;
  areLookupsReady: boolean;
  onResolveAutomatically: () => Promise<void>;
  onCreateMissing: () => Promise<void>;
  onDownloadCorrectionsCsv: () => void;
};

export function UnknownResolutionPanel({
  unknownSuppliersCount,
  unknownProductsCount,
  rejectedRowsCount,
  isResolving,
  isCreatingMissing,
  isSubmitting,
  areLookupsReady,
  onResolveAutomatically,
  onCreateMissing,
  onDownloadCorrectionsCsv,
}: Readonly<UnknownResolutionPanelProps>) {
  const hasUnknowns = unknownSuppliersCount > 0 || unknownProductsCount > 0;

  return (
    <div className="border-t border-border-subtle pt-4">
      <h3 className="text-sm font-semibold text-foreground">Inconnus</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Fournisseurs inconnus : {unknownSuppliersCount} · Produits inconnus : {unknownProductsCount}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="md"
          onClick={() => void onResolveAutomatically()}
          disabled={isCreatingMissing || isSubmitting || !areLookupsReady || !hasUnknowns}
          loading={isResolving}
        >
          Résoudre automatiquement
        </Button>
        <Button
          variant="outline"
          size="md"
          onClick={() => void onCreateMissing()}
          disabled={isResolving || isSubmitting || !areLookupsReady || !hasUnknowns}
          loading={isCreatingMissing}
        >
          Créer les inconnus
        </Button>
        <Button
          variant="outline"
          size="md"
          onClick={onDownloadCorrectionsCsv}
          disabled={rejectedRowsCount === 0}
        >
          Exporter les corrections CSV
        </Button>
      </div>
    </div>
  );
}
