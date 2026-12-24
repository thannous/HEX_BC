"use client";

import { useEffect, useMemo, useState } from "react";

import { LoadingState } from "@/components/layout/loading-state";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { FilePicker } from "@/components/ui/file-picker";
import { InfoPopover } from "@/components/ui/info-popover";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { productInsertRefusal } from "@/lib/catalogue/product-validation";
import { fetchSupplyTypesWithPreferredSupplier } from "@/lib/catalogue/supplier-items-client";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { decodeTextFile } from "@/lib/text/delimited";
import { pluralCount } from "@/lib/text/plural";

import { parseProductCsv } from "./product-csv";
import type { ProductCsvParseResult } from "./product-csv";

export type ProductCsvImportProps = {
  open: boolean;
  onClose: () => void;
  onImported: () => void | Promise<void>;
};

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

export function ProductCsvImport({ open, onClose, onImported }: Readonly<ProductCsvImportProps>) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ProductCsvParseResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  // The families of the company: the file names them, and is read once they are known.
  const [supplyTypes, setSupplyTypes] = useState<ReadonlyArray<{ id: string; name: string }> | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setSupplyTypes(null);
    fetchSupplyTypesWithPreferredSupplier(controller.signal)
      .then((items) => setSupplyTypes(items))
      .catch((loadError) => {
        if (controller.signal.aborted) return;
        setError(userErrorMessage(loadError, "Les familles n’ont pas pu être chargées."));
      });
    return () => controller.abort();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setResult(null);
    setError(null);
    setSuccess(null);
    setIsReading(false);
    setIsImporting(false);
  }, [open]);

  async function onFileChange(file: File | null) {
    setResult(null);
    setSuccess(null);
    setError(null);

    setFile(file);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".csv")) {
      setError("Sélectionnez un fichier au format CSV.");
      return;
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      setError("Le fichier dépasse la taille maximale de 5 Mo.");
      return;
    }

    setIsReading(true);
    try {
      setResult(parseProductCsv(decodeTextFile(await file.arrayBuffer()).text, supplyTypes ?? []));
    } catch (readError) {
      setError(userErrorMessage(readError, "Impossible de lire le fichier CSV."));
    } finally {
      setIsReading(false);
    }
  }

  async function importProducts() {
    if (!result || result.acceptedRows.length === 0) return;

    setError(null);
    setSuccess(null);
    setIsImporting(true);

    // The generated database type can lag behind additive catalogue migrations.
    const { error: insertError } = await supabase
      .from("products")
      // `family` is the preview's wording of supply_type_id, not a column.
      .insert(result.acceptedRows.map((row) => {
        const columns: Partial<typeof row> = { ...row };
        delete columns.family;
        return columns;
      }) as never);

    if (insertError) {
      setError(productInsertRefusal(insertError, userErrorMessage(insertError, "Les articles n’ont pas pu être importés.", OUTCOME_UNKNOWN_MESSAGE)));
      setIsImporting(false);
      return;
    }

    try {
      await onImported();
      setSuccess(`${pluralCount(result.acceptedRows.length, "article importé", "articles importés")}.`);
    } catch (refreshError) {
      setError(
        userErrorMessage(refreshError, "Les articles sont importés, mais la liste n’a pas pu être actualisée.")
      );
    } finally {
      setIsImporting(false);
    }
  }

  return (
    <Dialog
      closeOnOutsidePress={false}
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isImporting) onClose();
      }}
    >
      <DialogContent size="xl" className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Importer des produits</DialogTitle>
          <DialogDescription className="sr-only">Chargez un CSV séparé par une virgule ou un point-virgule.</DialogDescription>
        </DialogHeader>

        <DialogBody className="gap-4">
          <section className="space-y-2">
            <div className="flex items-center gap-2">
              <FieldLabel htmlFor="product-csv-file">Fichier CSV</FieldLabel>
              <InfoPopover size="sm" label="Colonnes reconnues" title="Colonnes reconnues">
                Référence, famille, type, matière, nuance, dimensions, norme, unité, prix unitaire HT.
              </InfoPopover>
            </div>
            <FilePicker
              id="product-csv-file"
              accept=".csv,text/csv,application/csv,text/plain"
              hint="Désignation obligatoire. 5 Mo maximum."
              disabled={isReading || isImporting || supplyTypes === null}
              file={file}
              onFile={(next) => void onFileChange(next)}
            />
          </section>

          <div aria-live="polite" className="space-y-4 empty:hidden">
            {isReading ? <LoadingState label="Analyse du fichier…" className="justify-start py-0" /> : null}
            {error ? <Alert variant="danger">{error}</Alert> : null}
            {success ? <Alert variant="success">{success}</Alert> : null}
          </div>

          {result ? (
            <>
              <KeyFigureGrid label="Lecture du fichier">
                <KeyFigure label="Lignes valides" value={result.acceptedRows.length.toLocaleString("fr-FR")} />
                <KeyFigure
                  label="Lignes rejetées"
                  value={result.rejectedRows.length.toLocaleString("fr-FR")}
                  tone={result.rejectedRows.length > 0 ? "danger" : "default"}
                />
              </KeyFigureGrid>

              {result.ignoredColumns.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Colonnes ignorées : {result.ignoredColumns.join(", ")}.
                </p>
              ) : null}

              {result.acceptedRows.length > 0 ? (
                <section aria-labelledby="product-csv-preview-title">
                  <div className="mb-2 flex items-baseline justify-between gap-4">
                    <h3 id="product-csv-preview-title" className="text-sm font-semibold text-foreground">
                      Aperçu des lignes valides
                    </h3>
                    {result.acceptedRows.length > 10 ? <span className="text-xs text-muted-foreground">10 premières lignes</span> : null}
                  </div>
                  <div
                    className="relative overflow-x-auto rounded-control border border-border"
                    role="region"
                    aria-label="Aperçu des lignes valides"
                    tabIndex={0}
                  >
                    <table className="sheet-table w-full min-w-[760px] text-left text-sm">
                      <thead className="bg-surface-subtle text-xs text-muted-foreground">
                        <tr>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Référence</th>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Désignation</th>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Famille</th>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Type</th>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Matière / nuance</th>
                          <th scope="col" className="px-cell-x py-cell-y text-right font-semibold">Prix HT</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle">
                        {result.acceptedRows.slice(0, 10).map((row, index) => (
                          <tr key={`${row.reference ?? row.designation}-${index}`}>
                            <td className="px-cell-x py-cell-y font-mono text-xs text-foreground-secondary">{row.reference ?? "—"}</td>
                            <td className="px-cell-x py-cell-y font-medium text-foreground">{row.designation}</td>
                            <td className="px-cell-x py-cell-y text-foreground-secondary">{row.family ?? "—"}</td>
                            <td className="px-cell-x py-cell-y text-foreground-secondary">{row.product_type ?? "—"}</td>
                            <td className="px-cell-x py-cell-y text-foreground-secondary">
                              {[row.material, row.grade].filter(Boolean).join(" · ") || "—"}
                            </td>
                            <td className="px-cell-x py-cell-y text-right tabular-nums text-foreground-secondary">
                              {(row.unit_price_cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} €
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}

              {result.rejectedRows.length > 0 ? (
                <section aria-labelledby="product-csv-rejected-title">
                  <h3 id="product-csv-rejected-title" className="mb-2 text-sm font-semibold text-danger">
                    Lignes rejetées
                  </h3>
                  <div
                    className="relative max-h-40 overflow-auto rounded-control border border-danger-border"
                    role="region"
                    aria-label="Lignes rejetées"
                    tabIndex={0}
                  >
                    <table className="sheet-table w-full text-left text-sm">
                      <thead className="sticky top-0 bg-danger-subtle text-xs text-danger">
                        <tr>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Ligne</th>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Désignation</th>
                          <th scope="col" className="px-cell-x py-cell-y font-semibold">Motif</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-danger-border">
                        {result.rejectedRows.map((row) => (
                          <tr key={row.line}>
                            <td className="px-cell-x py-cell-y tabular-nums text-foreground-secondary">{row.line}</td>
                            <td className="px-cell-x py-cell-y text-foreground-secondary">{row.designation || "—"}</td>
                            <td className="px-cell-x py-cell-y text-danger">{row.reasons.join(" ; ")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </DialogBody>

        <DialogFooter className="border-t border-border pt-4">
          <Button variant="outline" size="lg" disabled={isImporting} onClick={onClose}>
            {success ? "Fermer" : "Annuler"}
          </Button>
          {!success ? (
            <Button
              size="lg"
              loading={isImporting}
              disabled={!result || result.acceptedRows.length === 0 || isReading}
              onClick={importProducts}
            >
              Importer {result?.acceptedRows.length ? `(${result.acceptedRows.length})` : ""}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
