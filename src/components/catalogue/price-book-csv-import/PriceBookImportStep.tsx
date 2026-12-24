"use client";

import type { ImportSummary } from "@/components/catalogue/price-book-csv-import/types";
import { Button } from "@/components/ui/button";
import { pluralCount } from "@/lib/text/plural";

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
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          variant="primary"
          size="md"
          onClick={() => void onSubmitImport()}
          disabled={!canSubmit || isResolving || isCreatingMissing}
          loading={isSubmitting}
        >
          Importer les lignes prêtes
        </Button>
        {correctionsLeft ? (
          <p className="text-xs text-muted-foreground">Les lignes à corriger ne seront pas importées.</p>
        ) : null}
      </div>

      {importSummary ? (
        // The figures above already count the rows left out: only what the import did is said here.
        <p className="mt-4 text-sm font-medium text-success" role="status">
          Import terminé : {pluralCount(importSummary.imported, "ligne importée", "lignes importées")}
          {importSummary.duplicatesSkipped > 0
            ? `, ${pluralCount(importSummary.duplicatesSkipped, "déjà existante", "déjà existantes")}`
            : null}.
        </p>
      ) : null}
    </div>
  );
}
