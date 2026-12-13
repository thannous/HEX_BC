"use client";

import { useEffect, useRef, useState } from "react";

import { useRouter } from "next/navigation";
import { useOptionalUserContext, type UserProfile } from "@/lib/auth/user-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { offerWorkbookFile } from "./costing-workbook/file-handoff";
import { DownloadIcon } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { controlSurface } from "@/components/ui/input";
import {
  applyMergeOneImport,
  MergeOneFileIssues,
  MergeOneImportPreview,
  mergeOneImportSummary,
  previewMergeOneImport,
  type MergeOneReadFile,
} from "@/components/catalogue/MergeOneImportPreview";
import { MERGEONE_TEMPLATE_URL, type MergeOneImportPreview as MergeOneImportPreviewData, type MergeOneImportResult } from "@/lib/catalogue/mergeone-workbook-contract";
import { MERGEONE_WORKBOOK_MAX_FILE_BYTES } from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneReadIssue } from "@/lib/catalogue/mergeone-workbook-read";
import { cn } from "@/lib/utils";
import {
  normalizedReference,
  type ProductPriceTemplateImportSummary,
  type ProductPriceTemplateIssue,
  type ProductPriceTemplateParseResult,
  type ProductPriceTemplatePreview,
  type ProductTemplateRow,
  type SupplierPriceTemplateRow,
  type TemplateSupplierPricePreview,
  type TemplateUnresolvedName,
} from "@/lib/catalogue/product-price-template-client";

export type ProductPriceTemplateImportProps = {
  open: boolean;
  /** The dialog's title: the products and tariffs pages keep « Importer des produits et tarifs ». */
  title?: string;
  onClose: () => void;
  /**
   * With what the import did, and its batch in the history (the page's banner and filter name it): a file of the
   * « modèle produits et tarifs » (v1 to v3) or a MergeOne workbook.
   */
  onImported: (summary: ProductPriceTemplateImportSummary | MergeOneImportResult) => void | Promise<void>;
};

type TemplateImportResponse<T> = {
  data?: T;
  error?: {
    message?: string;
    details?: unknown;
  };
};

const MAX_FILE_SIZE_BYTES = MERGEONE_WORKBOOK_MAX_FILE_BYTES;
const PREVIEW_ROWS_COUNT = 40;

const currencyFormatter = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
});

function OpenSupplierWorkbook({ file, profile, onClose }: { file: File; profile: UserProfile; onClose: () => void }) {
  const router = useRouter();
  return (
    <div className="space-y-2 rounded-control border border-border p-2">
      <h3 className="font-semibold">Classeur libre · {file.name}</h3>
      <p className="text-sm">Ce fichier ne suit pas le modèle MergeOne. Vérifiez ses colonnes dans l’aperçu des articles.
        Les brouillons et les références fournisseur restent à valider avant de chiffrer.</p>
      <Button type="button" onClick={() => {
        const ticket = offerWorkbookFile(file, profile);
        if (!ticket) return;
        onClose();
        router.push(`/dashboard/products/import-workbook?file=${ticket}`);
      }}>Ouvrir l’aperçu du classeur</Button>
    </div>
  );
}

export function ProductPriceTemplateImport({
  open,
  title = "Importer des produits et tarifs",
  onClose,
  onImported,
}: Readonly<ProductPriceTemplateImportProps>) {
  const profile = useOptionalUserContext()?.profile;
  const [workbook, setWorkbook] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [result, setResult] = useState<ProductPriceTemplateParseResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [preview, setPreview] = useState<ProductPriceTemplatePreview | null>(null);
  const [excludedProducts, setExcludedProducts] = useState<Set<number>>(new Set());
  const [excludedPrices, setExcludedPrices] = useState<Set<number>>(new Set());
  const [ignoreInvalidRows, setIgnoreInvalidRows] = useState(false);
  // A MergeOne workbook (sheet « Lisez-moi »): compared and imported as a whole, without any column mapping.
  const [mergeOneFile, setMergeOneFile] = useState<MergeOneReadFile | null>(null);
  const [mergeOneIssues, setMergeOneIssues] = useState<readonly MergeOneReadIssue[]>([]);
  const [mergeOnePreview, setMergeOnePreview] = useState<MergeOneImportPreviewData | null>(null);

  const isBusy = isReading || isImporting || isCreating;
  const products = result?.products.filter((_, index) => !excludedProducts.has(index)) ?? [];
  const prices = result?.prices.filter((_, index) => !excludedPrices.has(index)) ?? [];
  const canIgnoreInvalidRows = result?.hasBlockingIssues &&
    result.issues.every((issue) => !issue.blocking ||
      (issue.sheet === "Produits" || issue.sheet === "Tarifs fournisseurs") && issue.row !== null && issue.row > 1);
  const excludedInvalidCount = ignoreInvalidRows
    ? new Set(result?.issues.filter((issue) => issue.blocking).map((issue) => `${issue.sheet}:${issue.row}`)).size
    : 0;
  const excludedCount = excludedProducts.size + excludedPrices.size + excludedInvalidCount;
  const canPreview = Boolean(result && (!result.hasBlockingIssues || canIgnoreInvalidRows && ignoreInvalidRows) &&
    products.length + prices.length > 0 && !isBusy);
  const canImport = canPreview && preview !== null && preview.prices.every((price) => price.kind !== "blocked");
  const canCompareMergeOne = Boolean(mergeOneFile && mergeOneIssues.length === 0 && !isBusy);
  const canImportMergeOne = canCompareMergeOne && mergeOnePreview !== null &&
    mergeOnePreview.error_count === 0 && mergeOnePreview.change_count > 0;

  useEffect(() => {
    if (!open) return;
    setFileName(null);
    setResult(null);
    setPreview(null);
    setExcludedProducts(new Set());
    setExcludedPrices(new Set());
    setIgnoreInvalidRows(false);
    setWorkbook(null);
    setMergeOneFile(null);
    setMergeOneIssues([]);
    setMergeOnePreview(null);
    setError(null);
    setSuccess(null);
    setIsReading(false);
    setIsImporting(false);
    setIsCreating(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [open]);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setResult(null);
    setPreview(null);
    setExcludedProducts(new Set());
    setExcludedPrices(new Set());
    setIgnoreInvalidRows(false);
    setWorkbook(null);
    setMergeOneFile(null);
    setMergeOneIssues([]);
    setMergeOnePreview(null);
    setSuccess(null);
    setError(null);

    if (!file) {
      setFileName(null);
      return;
    }

    setFileName(file.name);
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setError("Sélectionnez un fichier au format XLSX.");
      return;
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      setError("Le fichier dépasse la taille maximale de 5 Mo.");
      return;
    }

    setIsReading(true);
    try {
      const buffer = await file.arrayBuffer();
      // Recognised by its sheets and exact headers, never guessed: a MergeOne workbook, an older template, or a refusal.
      const { readMergeOneWorkbook } = await import("@/lib/catalogue/mergeone-workbook-read");
      const recognised = await readMergeOneWorkbook(buffer);
      if (recognised.format === "unknown") {
        // Never reinterpret a template with unsupported version or malformed headers as a supplier price list.
        if (profile?.tenant_id && profile.tenant_role && canAddToCatalogue(profile.tenant_role) &&
          recognised.issues.length === 1 && recognised.issues[0]?.code === "NOT_A_MERGEONE_WORKBOOK") {
          setWorkbook(file);
        } else {
          setMergeOneIssues(recognised.issues);
        }
        return;
      }
      if (recognised.format === "mergeone") {
        setMergeOneFile(recognised);
        setMergeOneIssues(recognised.issues);
        if (recognised.issues.length === 0) setMergeOnePreview(await previewMergeOneImport(recognised, file.name));
        return;
      }
      const { parseProductPriceTemplateWorkbook } = await import(
        "@/lib/catalogue/product-price-template"
      );
      const nextResult = await parseProductPriceTemplateWorkbook(buffer);
      setResult(nextResult);
      if (!nextResult.hasBlockingIssues && nextResult.products.length + nextResult.prices.length > 0) {
        setPreview(await postTemplate<ProductPriceTemplatePreview>("/preview", nextResult.products, nextResult.prices));
      }
    } catch (readError) {
      setError(
        readError instanceof Error
          ? readError.message
          : "Impossible d'analyser le fichier XLSX."
      );
    } finally {
      setIsReading(false);
      // Choosing the same file again (corrected and saved under the same name) fires no change event otherwise.
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function toggleRow(index: number, setExcluded: typeof setExcludedProducts) {
    setPreview(null);
    setError(null);
    setExcluded((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  async function compareSelection() {
    if (!canPreview) return;
    setIsReading(true);
    setError(null);
    try {
      setPreview(await postTemplate<ProductPriceTemplatePreview>("/preview", products, prices));
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : "Impossible de comparer le fichier au catalogue.");
    } finally {
      setIsReading(false);
    }
  }

  /**
   * Creates the suppliers or families the comparison found missing, through the same endpoints (and rights) as the
   * suppliers page and the families settings, then compares the file again: their lines are imported once they exist.
   */
  async function createMissing(kind: keyof ProductPriceTemplatePreview["unresolved"]) {
    if (!preview || !canPreview) return;
    setIsCreating(true);
    setError(null);
    const failures: string[] = [];
    for (const { name } of preview.unresolved[kind]) {
      try {
        const response = await fetch(kind === "suppliers" ? "/api/suppliers" : "/api/catalogue/supply-types", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(kind === "suppliers" ? { action: "create", item: { name } } : { name }),
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as TemplateImportResponse<unknown> | null;
          failures.push(`« ${name} » : ${payload?.error?.message ?? "création refusée"}`);
        }
      } catch {
        failures.push(`« ${name} » : création impossible`);
      }
    }
    setIsCreating(false);
    await compareSelection();
    if (failures.length > 0) {
      setError(`${kind === "suppliers" ? "Fournisseurs" : "Familles"} non créés : ${failures.join(" ; ")}.`);
    }
  }

  async function compareMergeOne() {
    if (!mergeOneFile || !canCompareMergeOne) return;
    setIsReading(true);
    setError(null);
    try {
      setMergeOnePreview(await previewMergeOneImport(mergeOneFile, fileName));
    } catch (previewError) {
      setMergeOnePreview(null);
      setError(previewError instanceof Error ? previewError.message : "Impossible de comparer le classeur au catalogue.");
    } finally {
      setIsReading(false);
    }
  }

  async function importMergeOne() {
    if (!mergeOneFile || !mergeOnePreview || !canImportMergeOne) return;
    setError(null);
    setSuccess(null);
    setIsImporting(true);
    try {
      const summary = await applyMergeOneImport(mergeOneFile, fileName, mergeOnePreview.fingerprint);
      setSuccess(mergeOneImportSummary(summary));
      try {
        await onImported(summary);
      } catch {
        setError("L'import est terminé, mais la liste n'a pas pu être actualisée.");
      }
    } catch (importError) {
      setMergeOnePreview(null);
      setError(importError instanceof Error ? importError.message : "Impossible d’importer le classeur.");
    } finally {
      setIsImporting(false);
    }
  }

  async function importTemplate() {
    if (!canImport || !preview) return;

    setError(null);
    setSuccess(null);
    setIsImporting(true);

    try {
      const summary = await postTemplate<ProductPriceTemplateImportSummary>("", products, prices, preview.fingerprint, fileName);
      setSuccess(
        [
          `${summary.created_products} produit(s) créé(s)`,
          `${summary.updated_products} actualisé(s)`,
          `${summary.created_prices} tarif(s) créé(s)`,
          `${summary.skipped_prices} tarif(s) ignoré(s)`,
          ...(summary.excluded_products > 0 ? [`${summary.excluded_products} produit(s) non importé(s)`] : []),
          ...(summary.excluded_prices > 0 ? [`${summary.excluded_prices} tarif(s) non importé(s)`] : []),
          ...(excludedCount > 0 ? [`${excludedCount} ligne(s) exclue(s)`] : []),
        ].join(" · ")
      );

      try {
        await onImported(summary);
      } catch (refreshError) {
        setError(
          refreshError instanceof Error
            ? `L'import est terminé, mais l'actualisation a échoué : ${refreshError.message}`
            : "L'import est terminé, mais la liste n'a pas pu être actualisée."
        );
      }
    } catch (importError) {
      setPreview(null);
      setError(
        importError instanceof Error
          ? importError.message
          : "Impossible d’importer les produits et les tarifs."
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
        if (!nextOpen && !isBusy) onClose();
      }}
    >
      <DialogContent size="full" className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Importez un classeur MergeOne (export ou modèle vide complété) : il est comparé au catalogue avant tout import.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="gap-6 overflow-y-auto overscroll-contain">
          <section className="rounded-control border border-border bg-surface-subtle p-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">1. Préparer le fichier</h3>
                <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
                  Remplissez les feuilles utiles (Articles, Tarifs fournisseurs, Kits, Lignes de kit) sans modifier
                  leurs en-têtes ni la colonne grisée « ID MergeOne ». Les anciens modèles produits et tarifs
                  (versions 1 à 3) restent acceptés.
                </p>
              </div>
              <a
                href={MERGEONE_TEMPLATE_URL}
                download
                className={buttonVariants({ variant: "secondary", size: "md" })}
              >
                <DownloadIcon aria-hidden="true" />
                Télécharger le modèle vide
              </a>
            </div>
          </section>

          <section className="rounded-control border border-dashed border-border-strong bg-surface p-4">
            <label
              className="block text-sm font-semibold text-foreground"
              htmlFor="product-price-template-file"
            >
              2. Sélectionner le fichier XLSX
            </label>
            <p id="product-price-template-help" className="mb-4 mt-1 text-xs text-muted-foreground">
              Fichier .xlsx uniquement, 5 Mo maximum. Le fichier est contrôlé avant tout import.
            </p>
            <input
              ref={fileInputRef}
              id="product-price-template-file"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              aria-describedby="product-price-template-help"
              disabled={isBusy}
              onChange={handleFileChange}
              className={cn(
                controlSurface,
                "block w-full px-4 py-2 text-sm file:mr-4 file:rounded-control file:border-0 file:bg-primary file:px-4 file:py-2 file:font-medium file:text-primary-foreground hover:file:brightness-105"
              )}
            />
            {fileName ? <p className="mt-2 text-xs text-muted-foreground">Fichier : {fileName}</p> : null}
          </section>

          <div aria-live="polite" className="space-y-4 empty:hidden">
            {isReading ? <ImportProgress label="Analyse du fichier…" value={45} /> : null}
            {isImporting ? <ImportProgress label="Enregistrement dans le catalogue…" value={75} /> : null}
            {isCreating ? <ImportProgress label="Création dans le catalogue…" value={60} /> : null}
            {error ? <Alert variant="danger">{error}</Alert> : null}
            {success ? <Alert variant="success">Import terminé : {success}{mergeOneFile ? "" : "."}</Alert> : null}
          </div>

          {workbook && profile && <OpenSupplierWorkbook file={workbook} profile={profile} onClose={onClose} />}
          {mergeOneIssues.length > 0 ? <MergeOneFileIssues issues={mergeOneIssues} /> : null}
          {mergeOneFile && mergeOneIssues.length === 0 ? <MergeOneImportPreview file={mergeOneFile} preview={mergeOnePreview} /> : null}

          {result ? (
            <div className="space-y-6">
              <TemplatePreview result={result} selectedProducts={products.length} selectedPrices={prices.length}
                invalidRowsExcluded={ignoreInvalidRows} />
              {preview && !success ? (
                <UnresolvedPreview preview={preview} disabled={isBusy} onCreate={createMissing} />
              ) : null}
              {canIgnoreInvalidRows ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={ignoreInvalidRows} disabled={isBusy || Boolean(success)}
                    onChange={(event) => { setIgnoreInvalidRows(event.target.checked); setPreview(null); }} />
                  Exclure les lignes en anomalie
                </label>
              ) : null}
              {result.products.length > 0 ? (
                <ProductsPreview products={result.products} preview={preview} excluded={excludedProducts}
                  disabled={isBusy || Boolean(success)} onToggle={(index) => toggleRow(index, setExcludedProducts)} />
              ) : null}
              {result.prices.length > 0 ? (
                <PricesPreview prices={result.prices} comparison={preview?.prices} excluded={excludedPrices}
                  disabled={isBusy || Boolean(success)} onToggle={(index) => toggleRow(index, setExcludedPrices)} />
              ) : null}
            </div>
          ) : null}
        </DialogBody>

        <DialogFooter className="border-t border-border pt-4">
          <Button variant="outline" size="lg" disabled={isBusy} onClick={onClose}>
            {success ? "Fermer" : "Annuler"}
          </Button>
          {!success && mergeOneFile ? (
            <>
              <Button variant="outline" size="lg" disabled={!canCompareMergeOne} onClick={compareMergeOne}>
                {mergeOnePreview || error ? "Revérifier" : "Comparer au catalogue"}
              </Button>
              <Button size="lg" loading={isImporting} disabled={!canImportMergeOne} onClick={importMergeOne}>
                {"Confirmer l'import"}
              </Button>
            </>
          ) : null}
          {!success && !mergeOneFile ? (
            <>
              {result ? (
                // After a comparison, or its refusal, the catalogue may change elsewhere (a family or a supplier
                // created): the same rows are compared again without choosing the file anew.
                <Button variant="outline" size="lg" disabled={!canPreview} onClick={compareSelection}>
                  {preview || error ? "Revérifier" : "Comparer au catalogue"}
                </Button>
              ) : null}
              <Button size="lg" loading={isImporting} disabled={!canImport} onClick={importTemplate}>
                {"Confirmer l'import"}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TemplatePreview({ result, selectedProducts, selectedPrices, invalidRowsExcluded }: Readonly<{
  result: ProductPriceTemplateParseResult;
  selectedProducts: number;
  selectedPrices: number;
  invalidRowsExcluded: boolean;
}>) {
  return (
    <div className="space-y-6">
      <dl className="grid gap-4 sm:grid-cols-3">
        <SummaryCard label="Produits sélectionnés" value={selectedProducts} tone="success" />
        <SummaryCard label="Tarifs sélectionnés" value={selectedPrices} tone="success" />
        <SummaryCard
          label="Anomalies"
          value={result.issues.length}
          tone={result.hasBlockingIssues ? "danger" : "neutral"}
        />
      </dl>

      {result.version ? (
        <p className="text-xs text-muted-foreground">Version du modèle détectée : {result.version}</p>
      ) : null}
      {result.ignoredExampleRows > 0 ? (
        <p className="text-xs text-muted-foreground">
          {result.ignoredExampleRows === 1
            ? "1 ligne d’exemple du modèle (référence EXEMPLE-) est ignorée."
            : `${result.ignoredExampleRows} lignes d’exemple du modèle (référence EXEMPLE-) sont ignorées.`}
        </p>
      ) : null}

      {result.issues.length > 0 ? <IssuesPreview issues={result.issues} excluded={invalidRowsExcluded} /> : null}
    </div>
  );
}

type RowSelection = {
  excluded: ReadonlySet<number>;
  disabled: boolean;
  onToggle: (index: number) => void;
};

function ProductsPreview({
  products,
  preview,
  excluded,
  disabled,
  onToggle,
}: Readonly<RowSelection & {
  products: ProductTemplateRow[];
  preview: ProductPriceTemplatePreview | null;
}>) {
  const [page, setPage] = useState(0);
  const start = page * PREVIEW_ROWS_COUNT;
  const changes = new Map(preview?.products.map((product) => [normalizedReference(product.reference), product]));
  return (
    <section aria-labelledby="template-products-preview-title" className="space-y-2">
      <h3 id="template-products-preview-title" className="text-sm font-semibold">Aperçu des produits</h3>
      <div className="overflow-x-auto rounded-control border border-border" role="region" tabIndex={0}
        aria-labelledby="template-products-preview-title">
        <table aria-labelledby="template-products-preview-title"
          className="sheet-table w-full min-w-[600px] text-left text-sm">
          <thead className="bg-surface-subtle text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-cell-x py-cell-y">Inclure</th>
              <th scope="col" className="px-cell-x py-cell-y">Produit</th>
              <th scope="col" className="px-cell-x py-cell-y">Changements</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {products.slice(start, start + PREVIEW_ROWS_COUNT).map((product, index) => {
              const rowIndex = start + index;
              const change = changes.get(normalizedReference(product.reference));
              return (
                <tr key={product.reference}>
                  <td className="px-cell-x py-cell-y align-top">
                    <input type="checkbox" aria-label={`Inclure le produit ${product.reference}`}
                      checked={!excluded.has(rowIndex)} disabled={disabled} onChange={() => onToggle(rowIndex)} />
                  </td>
                  <td className="px-cell-x py-cell-y align-top">
                    <div className="font-mono text-xs">{product.reference}</div>
                    <div>{product.designation}</div>
                  </td>
                  <td className="px-cell-x py-cell-y">
                    {change?.kind === "create" ? (
                      <span>Création · {product.unit ?? "u"} · {formatEuro(product.unit_price_cents ?? 0)}</span>
                    ) : null}
                    {change?.kind === "unchanged" ? <span>Aucune modification de l’article</span> : null}
                    {change?.kind === "excluded" ? (
                      <span><span className="font-medium text-warning">Non importé</span> · {change.message}</span>
                    ) : null}
                    {change && change.changes.length > 0 ? (
                      <dl className="grid grid-cols-[max-content_1fr] gap-x-4">
                        {change.changes.map(({ field, before, after }) => (
                          <div key={field} className="contents">
                            <dt className="font-medium">{field}</dt>
                            <dd>{before ?? "—"} → {after ?? "—"}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                    {change?.price_proposal ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Prix de référence proposé {formatEuro(change.price_proposal.proposed_cents)}.
                        {" "}Prix actuel {formatEuro(change.price_proposal.current_cents)}.
                        {" "}À valider depuis la fiche article.
                      </p>
                    ) : null}
                    {!change ? <span>{excluded.has(rowIndex) ? "Exclu" : "En attente de comparaison"}</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <PreviewPages total={products.length} page={page} setPage={setPage} />
    </section>
  );
}

function PricesPreview({ prices, comparison, excluded, disabled, onToggle }: Readonly<RowSelection & {
  prices: SupplierPriceTemplateRow[];
  comparison?: TemplateSupplierPricePreview[];
}>) {
  const [page, setPage] = useState(0);
  const start = page * PREVIEW_ROWS_COUNT;
  const comparisonByRow = new Map<number, TemplateSupplierPricePreview>();
  let comparisonIndex = 0;
  prices.forEach((_, index) => {
    if (!excluded.has(index) && comparison) comparisonByRow.set(index, comparison[comparisonIndex++]);
  });
  return (
    <section aria-labelledby="template-prices-preview-title" className="space-y-2">
      <h3 id="template-prices-preview-title" className="text-sm font-semibold">Aperçu des tarifs fournisseurs</h3>
      <div className="overflow-x-auto rounded-control border border-border" role="region" tabIndex={0}
        aria-labelledby="template-prices-preview-title">
        <table aria-labelledby="template-prices-preview-title"
          className="sheet-table w-full min-w-[700px] text-left text-sm">
          <thead className="bg-surface-subtle text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-cell-x py-cell-y">Inclure</th>
              <th scope="col" className="px-cell-x py-cell-y">Produit</th>
              <th scope="col" className="px-cell-x py-cell-y">Fournisseur</th>
              <th scope="col" className="px-cell-x py-cell-y">Réf. fournisseur</th>
              <th scope="col" className="px-cell-x py-cell-y">Quantité minimale</th>
              <th scope="col" className="px-cell-x py-cell-y text-right">Prix HT</th>
              <th scope="col" className="px-cell-x py-cell-y">Date du prix</th>
              <th scope="col" className="px-cell-x py-cell-y">Résultat prévu</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {prices.slice(start, start + PREVIEW_ROWS_COUNT).map((price, index) => {
              const rowIndex = start + index;
              const change = comparisonByRow.get(rowIndex);
              return (
                <tr key={`${price.product_reference}-${price.supplier_name}-${rowIndex}`}>
                  <td className="px-cell-x py-cell-y">
                    <input type="checkbox" aria-label={`Inclure le tarif ${rowIndex + 1} pour ${price.product_reference}`}
                      checked={!excluded.has(rowIndex)} disabled={disabled} onChange={() => onToggle(rowIndex)} />
                  </td>
                  <td className="px-cell-x py-cell-y font-mono text-xs">{price.product_reference}</td>
                  <td className="px-cell-x py-cell-y">{price.supplier_name}</td>
                  <td className="px-cell-x py-cell-y">{price.supplier_sku ?? "—"}</td>
                  <td className="px-cell-x py-cell-y tabular-nums">{price.min_quantity.toLocaleString("fr-FR")} {price.unit}</td>
                  <td className="px-cell-x py-cell-y text-right tabular-nums">
                    {formatCurrency(price.unit_price_cents, price.currency)}
                    {change?.current_cents != null ? (
                      <div className="text-xs text-muted-foreground">
                        Conservé · {formatCurrency(change.current_cents, price.currency)}{change.current_unit ? ` / ${change.current_unit}` : ""}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-cell-x py-cell-y">{formatDate(price.valid_from)}</td>
                  <td className="max-w-64 px-cell-x py-cell-y">
                    {change ? (
                      <>
                        <span className={change.kind === "blocked" ? "font-medium text-danger"
                          : change.kind === "excluded" ? "font-medium text-warning" : "font-medium"}>
                          {PRICE_OUTCOME_LABELS[change.kind]}
                        </span>
                        {change.message ? <div className="text-xs text-muted-foreground">{change.message}</div> : null}
                      </>
                    ) : excluded.has(rowIndex) ? "Exclu" : "En attente de comparaison"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <PreviewPages total={prices.length} page={page} setPage={setPage} />
    </section>
  );
}

const PRICE_OUTCOME_LABELS: Record<TemplateSupplierPricePreview["kind"], string> = {
  create: "Création",
  skip: "Ignoré",
  excluded: "Non importé",
  blocked: "À corriger ou exclure",
};

/** What the import leaves out, and why, before the confirmation; with the creations that bring those lines back. */
function UnresolvedPreview({ preview, disabled, onCreate }: Readonly<{
  preview: ProductPriceTemplatePreview;
  disabled: boolean;
  onCreate: (kind: keyof ProductPriceTemplatePreview["unresolved"]) => void;
}>) {
  const { suppliers, families } = preview.unresolved;
  if (suppliers.length + families.length === 0) return null;
  const excludedProducts = preview.products.filter(({ kind }) => kind === "excluded").length;
  const excludedPrices = preview.prices.filter(({ kind }) => kind === "excluded").length;
  return (
    <section aria-labelledby="template-unresolved-title"
      className="space-y-2 rounded-control border border-warning-border bg-warning-subtle p-4">
      <h3 id="template-unresolved-title" className="text-sm font-semibold text-warning">Lignes non importées</h3>
      <p className="text-sm text-foreground">
        {excludedProducts} produit(s) et {excludedPrices} tarif(s) ne seront pas importés : le catalogue n’a pas ces
        familles ou ces fournisseurs. Créez-les puis revérifiez, ou confirmez l’import sans ces lignes.
      </p>
      {families.length > 0 ? (
        <UnresolvedNames
          title="Familles absentes du catalogue"
          names={families}
          action={preview.can_create_families ? (
            <Button variant="outline" size="md" disabled={disabled} onClick={() => onCreate("families")}>
              {families.length === 1 ? "Créer la famille manquante" : `Créer les ${families.length} familles manquantes`}
            </Button>
          ) : <p className="text-xs text-muted-foreground">Seul un administrateur peut créer les familles.</p>}
        />
      ) : null}
      {suppliers.length > 0 ? (
        <UnresolvedNames
          title="Fournisseurs absents du catalogue"
          names={suppliers}
          action={preview.can_create_suppliers ? (
            <Button variant="outline" size="md" disabled={disabled} onClick={() => onCreate("suppliers")}>
              {suppliers.length === 1 ? "Créer le fournisseur manquant" : `Créer les ${suppliers.length} fournisseurs manquants`}
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">
              La création de fournisseurs est réservée aux administrateurs et aux ingénieurs.
            </p>
          )}
        />
      ) : null}
    </section>
  );
}

function UnresolvedNames({ title, names, action }: Readonly<{
  title: string;
  names: TemplateUnresolvedName[];
  action: React.ReactNode;
}>) {
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold text-foreground">{title}</h4>
      <ul aria-label={title} className="max-h-40 overflow-auto text-sm text-foreground-secondary">
        {names.map(({ name, product_lines: productLines, price_lines: priceLines }) => (
          <li key={name}>
            <span className="font-medium text-foreground">{name}</span>
            {" — "}
            {[
              productLines > 0 ? `${productLines} produit(s)` : null,
              priceLines > 0 ? `${priceLines} tarif(s)` : null,
            ].filter(Boolean).join(", ")}
          </li>
        ))}
      </ul>
      {action}
    </div>
  );
}

function PreviewPages({ total, page, setPage }: Readonly<{
  total: number;
  page: number;
  setPage: (page: number) => void;
}>) {
  const pages = Math.ceil(total / PREVIEW_ROWS_COUNT);
  if (pages < 2) return null;
  return (
    <div className="flex items-center gap-4">
      <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Précédent</Button>
      <span className="text-sm text-muted-foreground">Page {page + 1} sur {pages}</span>
      <Button variant="outline" size="sm" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>Suivant</Button>
    </div>
  );
}

function IssuesPreview({ issues, excluded }: Readonly<{ issues: ProductPriceTemplateIssue[]; excluded: boolean }>) {
  return (
    <section aria-labelledby="template-issues-title">
      <h3 id="template-issues-title" className="mb-2 text-sm font-semibold text-danger">
        Anomalies détectées
      </h3>
      <div className="relative max-h-48 overflow-auto rounded-control border border-danger-border" role="region" tabIndex={0} aria-label="Anomalies détectées">
        <table
          aria-labelledby="template-issues-title"
          className="sheet-table w-full min-w-[640px] text-left text-sm"
        >
          <thead className="sticky top-0 bg-danger-subtle text-xs text-danger">
            <tr>
              <th scope="col" className="px-cell-x py-cell-y font-semibold">Feuille</th>
              <th scope="col" className="px-cell-x py-cell-y font-semibold">Ligne</th>
              <th scope="col" className="px-cell-x py-cell-y font-semibold">Message</th>
              <th scope="col" className="px-cell-x py-cell-y font-semibold">Niveau</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-danger-border">
            {issues.map((issue, index) => (
              <tr key={`${issue.sheet}-${issue.row ?? "sheet"}-${issue.code}-${index}`}>
                <td className="px-cell-x py-cell-y text-foreground-secondary">{issue.sheet}</td>
                <td className="px-cell-x py-cell-y tabular-nums text-foreground-secondary">{issue.row ?? "—"}</td>
                <td className="px-cell-x py-cell-y text-danger">{issue.message}</td>
                <td className="px-cell-x py-cell-y font-medium text-danger">
                  {issue.blocking ? (excluded ? "Ligne exclue" : "Bloquante") : "À vérifier"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function SummaryCard({
  label,
  value,
  tone,
}: Readonly<{
  label: string;
  value: number;
  tone: "neutral" | "success" | "danger";
}>) {
  const valueClass =
    tone === "success"
      ? "text-success"
      : tone === "danger"
        ? "text-danger"
        : "text-foreground";

  return (
    <div className="rounded-control border border-border bg-surface px-4 py-4">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={`mt-1 text-lg font-semibold ${valueClass}`}>{value}</dd>
    </div>
  );
}

function ImportProgress({ label, value }: Readonly<{ label: string; value: number }>) {
  return (
    <div className="rounded-control border border-info-border bg-info-subtle p-4">
      <div className="mb-2 flex items-center justify-between gap-4 text-xs font-medium text-info">
        <span>{label}</span>
        <span>{value} %</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className="h-2 overflow-hidden rounded-full bg-info-light"
      >
        <div className="h-full rounded-full bg-info transition-all motion-reduce:transition-none" style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

function formatEuro(cents: number) {
  return currencyFormatter.format(cents / 100);
}

function formatCurrency(cents: number, currency: string) {
  try {
    return new Intl.NumberFormat("fr-FR", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} ${currency}`;
  }
}

function formatDate(value: string) {
  const [year, month, day] = value.split("-");
  if (!year || !month || !day) return value;
  return `${day}/${month}/${year}`;
}

async function postTemplate<T>(
  path: "" | "/preview",
  products: ProductTemplateRow[],
  prices: SupplierPriceTemplateRow[],
  previewFingerprint?: string,
  sourceName?: string | null,
): Promise<T> {
  const response = await fetch(`/api/catalogue/template-import${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      products, prices, preview_fingerprint: previewFingerprint,
      ...(sourceName ? { source_name: sourceName.slice(0, 255) } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as TemplateImportResponse<T> | null;
  if (!response.ok || !payload?.data) throw new Error(formatApiError(payload));
  return payload.data;
}

function formatApiError(payload: TemplateImportResponse<unknown> | null) {
  const message = payload?.error?.message ?? "Impossible d’importer les produits et les tarifs.";
  const details = payload?.error?.details;
  if (typeof details === "string" && details.trim()) return `${message} ${details}`;
  return message;
}
