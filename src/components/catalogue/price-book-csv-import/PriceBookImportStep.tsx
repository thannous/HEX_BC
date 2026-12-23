"use client";

import type { ImportSummary } from "@/components/catalogue/price-book-csv-import/types";
import { formatNumber } from "@/components/catalogue/price-book-csv-import/utils";
import { Button } from "@/components/ui/button";

type PriceBookImportStepProps = {
  canSubmit: boolean;
  isSubmitting: boolean;
  isResolving: boolean;
  isCreatingMissing: boolean;
  /** Some rows still need a correction: the import leaves them out. */
  correctionsLeft: boolean;
  importSummary: ImportSummary | null;
  onSubmitImport: () => Promise<void>;
};

export function PriceBookImportStep({
  canSubmit,
  isSubmitting,
  isResolving,
  isCreatingMissing,
  correctionsLeft,
  importSummary,
  onSubmitImport,
}: Readonly<PriceBookImportStepProps>) {
  return (
    <div className="border-t border-border-subtle pt-4">
      <h3 className="text-sm font-semibold text-foreground">Import</h3>
      {correctionsLeft ? (
        <p className="mt-1 text-xs text-muted-foreground">Les lignes à corriger ne seront pas importées.</p>
      ) : null}

      <div className="mt-4">
        <Button
          variant="primary"
          size="md"
          onClick={() => void onSubmitImport()}
          disabled={!canSubmit || isResolving || isCreatingMissing}
          loading={isSubmitting}
        >
          Importer les lignes prêtes
        </Button>
      </div>

      {importSummary ? (
        <p className="mt-4 text-xs text-foreground-secondary" role="status">
          Importées : {formatNumber(importSummary.imported)} · Ignorées (hors périmètre) :{" "}
          {formatNumber(importSummary.ignored)} · À corriger : {formatNumber(importSummary.toFix)} ·
          Déjà existantes : {formatNumber(importSummary.duplicatesSkipped)}
        </p>
      ) : null}
    </div>
  );
}
