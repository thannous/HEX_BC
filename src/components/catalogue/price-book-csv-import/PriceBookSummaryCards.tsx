"use client";

import type { PriceBookValidationResult } from "@/lib/catalogue/csv-import";

import { formatNumber } from "@/components/catalogue/price-book-csv-import/utils";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";

export function PriceBookSummaryCards({
  validation,
}: Readonly<{
  validation: PriceBookValidationResult;
}>) {
  return (
    <KeyFigureGrid>
      <KeyFigure label="Total détecté" value={formatNumber(validation.totalRows)} />
      <KeyFigure label="Importables" value={formatNumber(validation.acceptedRows)} />
      <KeyFigure label="Ignorées (hors périmètre)" value={formatNumber(validation.ignoredRowsCount)} />
      <KeyFigure
        label="À corriger"
        value={formatNumber(validation.rejectedRowsCount)}
        tone={validation.rejectedRowsCount > 0 ? "danger" : "default"}
      />
    </KeyFigureGrid>
  );
}
