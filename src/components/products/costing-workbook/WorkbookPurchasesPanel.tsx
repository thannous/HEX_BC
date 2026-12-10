"use client";

import { useEffect, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  WORKBOOK_PURCHASE_CODE_HEADERS, WORKBOOK_PURCHASE_HEADERS, WORKBOOK_PURCHASE_SLOT_LABELS, WORKBOOK_PURCHASES_SHEET,
  WORKBOOK_SUPPLIER_PRICES_SHEET,
} from "@/lib/catalogue/costing-workbook-purchases";
import {
  costingWorkbookPurchasesReportSchema,
  type CostingWorkbookPurchaseReason,
  type CostingWorkbookPurchasesReport,
} from "@/lib/catalogue/costing-workbook-purchases-contract";
import { readWorkbookCompanionSheets } from "@/lib/catalogue/costing-workbook-companion-file";
import { COSTING_WORKBOOK_MAX_BODY_BYTES } from "@/lib/catalogue/costing-workbook-contract";
import { CostingWorkbookFileError, type CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";
import { rememberSupplierAlias } from "@/lib/catalogue/import-review-client";
import { catalogueErrorMessage, createCatalogueSupplier } from "@/lib/catalogue/supplier-items-client";
import { requestJsonUncoordinated } from "@/lib/estimates/client-http";
import { formatEUR } from "@/lib/money";

import { formatCount, plural } from "./shared";

/**
 * The dated supplier prices of the costing workbook (« Achats », « Fournisseurs »), beside its articles: read from
 * the file on screen, compared with the catalogue (nothing written), then imported as previewed. A supplier the
 * catalogue does not know is created or associated here, and the comparison runs again.
 */

const ENDPOINT = "/api/catalogue/workbook-import/supplier-prices";
const LISTED = 50;

export const PURCHASE_REASON_LABELS: Record<CostingWorkbookPurchaseReason, string> = {
  price_unreadable: "Prix illisible",
  price_zero: "Prix nul",
  price_below_cent: "Prix inférieur à un centime",
  date_missing: "Prix sans date",
  date_unreadable: "Date illisible",
  currency_not_euro: "Prix dans une autre devise que l’euro",
  not_retained_by_workbook: "Écarté par le classeur (« Report en base »)",
  not_a_supplier: "Ce libellé ne désigne pas un fournisseur",
  supplier_not_found: "Fournisseur inconnu du catalogue",
  ambiguous_supplier: "Plusieurs fournisseurs portent ce nom",
  article_not_found: "Article absent du catalogue",
  ambiguous_article: "Plusieurs articles portent ce code",
  supplier_reference_unknown: "Sans ID : référence fournisseur inconnue du catalogue",
  supplier_reference_ambiguous: "Sans ID : référence fournisseur de plusieurs articles",
  article_unidentified: "Sans ID ni référence fournisseur",
  reference_pending_review: "Référence fournisseur à valider sur la fiche article",
  withdrawn_reference: "Référence fournisseur retirée du catalogue",
};

type Sheets = { purchases?: CostingWorkbookRows; supplierPrices?: CostingWorkbookRows; date1904: boolean };

function filledRows(rows: CostingWorkbookRows | undefined) {
  return rows ? Math.max(rows.filter((cells) => cells.some((cell) => cell !== null && String(cell).trim() !== "")).length - 1, 0) : 0;
}

async function requestPurchases(sheets: Sheets, confirm: boolean, extra: { preview_token?: string; source_name?: string }) {
  const body = JSON.stringify({
    purchases: sheets.purchases, supplier_prices: sheets.supplierPrices, date1904: sheets.date1904 || undefined, confirm, ...extra,
  });
  if (new TextEncoder().encode(body).length > COSTING_WORKBOOK_MAX_BODY_BYTES) {
    throw new Error("Les onglets « Achats » et « Fournisseurs » sont trop lourds pour être envoyés (4 Mo au plus).");
  }
  const data = await requestJsonUncoordinated<unknown>(ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store",
  }, "Les prix du classeur n’ont pas pu être comparés au catalogue.");
  const report = costingWorkbookPurchasesReportSchema.safeParse(data);
  if (!report.success) throw new Error("Réponse inattendue du serveur. Réessayez dans un instant.");
  return report.data;
}

function reasonGroups(entries: CostingWorkbookPurchasesReport["not_imported"]) {
  const groups = new Map<CostingWorkbookPurchaseReason, CostingWorkbookPurchasesReport["not_imported"]>();
  for (const entry of entries) groups.set(entry.reason, [...(groups.get(entry.reason) ?? []), entry]);
  return [...groups].sort((left, right) => right[1].length - left[1].length);
}

export function WorkbookPurchasesPanel({ file, fileName, disabled = false }: Readonly<{ file: File; fileName: string; disabled?: boolean }>) {
  const [sheets, setSheets] = useState<Sheets | null>(null);
  const [report, setReport] = useState<CostingWorkbookPurchasesReport | null>(null);
  const [result, setResult] = useState<CostingWorkbookPurchasesReport | null>(null);
  const [working, setWorking] = useState<"preview" | "import" | "supplier" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setSheets(null);
    setReport(null);
    setResult(null);
    setError(null);
    void (async () => {
      try {
        const read = await readWorkbookCompanionSheets(await file.arrayBuffer(), [
          {
            sheet: WORKBOOK_PURCHASES_SHEET, headers: WORKBOOK_PURCHASE_HEADERS[WORKBOOK_PURCHASES_SHEET],
            codes: WORKBOOK_PURCHASE_CODE_HEADERS[WORKBOOK_PURCHASES_SHEET],
          },
          {
            sheet: WORKBOOK_SUPPLIER_PRICES_SHEET, headers: WORKBOOK_PURCHASE_HEADERS[WORKBOOK_SUPPLIER_PRICES_SHEET],
            codes: WORKBOOK_PURCHASE_CODE_HEADERS[WORKBOOK_SUPPLIER_PRICES_SHEET],
          },
        ]);
        if (!alive) return;
        const purchases = read.sheets.get(WORKBOOK_PURCHASES_SHEET);
        const supplierPrices = read.sheets.get(WORKBOOK_SUPPLIER_PRICES_SHEET);
        setSheets(purchases?.length || supplierPrices?.length ? { purchases, supplierPrices, date1904: read.date1904 } : null);
      } catch (failure) {
        if (!alive) return;
        setSheets(null);
        // A sheet the import refuses (too long) says why; another unreadable sheet leaves the panel out.
        if (failure instanceof CostingWorkbookFileError) setError(failure.message);
      }
    })();
    return () => { alive = false; };
  }, [file]);

  if (!sheets) return error ? <Alert variant="danger">{error}</Alert> : null;

  async function preview(current: Sheets) {
    setWorking("preview");
    setError(null);
    try {
      // The file's name is in each row's note, hence in the preview token: the preview sends it as the import does.
      setReport(await requestPurchases(current, false, { source_name: fileName.slice(0, 255) }));
      setResult(null);
    } catch (failure) {
      setError(catalogueErrorMessage(failure, failure instanceof Error ? failure.message : "Les prix n’ont pas pu être comparés."));
    } finally {
      setWorking(null);
    }
  }

  async function confirm(current: Sheets, token: string) {
    setWorking("import");
    setError(null);
    try {
      const done = await requestPurchases(current, true, { preview_token: token, source_name: fileName.slice(0, 255) });
      setResult(done);
      setReport(null);
    } catch (failure) {
      setError(catalogueErrorMessage(failure, "Les prix n’ont pas pu être enregistrés. Actualisez la comparaison, puis réessayez."));
    } finally {
      setWorking(null);
    }
  }

  async function changeSupplier(action: () => Promise<unknown>, fallback: string) {
    if (!sheets) return;
    setWorking("supplier");
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(catalogueErrorMessage(failure, fallback));
      setWorking(null);
      return;
    }
    await preview(sheets);
  }

  const busy = disabled || working !== null;
  const sources = [
    sheets.purchases ? `« ${WORKBOOK_PURCHASES_SHEET} » (${formatCount(filledRows(sheets.purchases))} ${plural(filledRows(sheets.purchases), "ligne", "lignes")})` : null,
    sheets.supplierPrices ? `« ${WORKBOOK_SUPPLIER_PRICES_SHEET} » (${formatCount(filledRows(sheets.supplierPrices))} ${plural(filledRows(sheets.supplierPrices), "ligne", "lignes")})` : null,
  ].filter(Boolean).join(" et ");
  const rounded = report?.proposed.filter((entry) => entry.rounded_from !== null) ?? [];
  const otherUnit = report?.proposed.filter((entry) => entry.article_unit !== null) ?? [];

  return (
    <section aria-labelledby="workbook-purchases-title" className="mt-8 space-y-4 rounded-control border border-border bg-surface p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1">
          <h2 id="workbook-purchases-title" className="typo-h3">Prix d’achat datés</h2>
          <p className="text-sm text-muted-foreground">
            {`Ce classeur a ${sources === "" ? "des prix fournisseur" : `les onglets ${sources}`}. `}
            Chaque prix daté est rattaché à son article par « ID (nous) », ou par la référence fournisseur que le catalogue connaît déjà.
            Les articles doivent être au catalogue : importez-les d’abord.
          </p>
        </div>
        <Button variant="outline" disabled={busy} loading={working === "preview"} onClick={() => void preview(sheets)}>
          {report ? "Actualiser la comparaison" : "Comparer les prix au catalogue"}
        </Button>
      </div>

      <div aria-live="polite" className="space-y-2 empty:hidden">
        {error ? <Alert variant="danger">{error}</Alert> : null}
        {result ? (
          <Alert variant="success">
            {result.imported === 0
              ? "Aucun prix enregistré : rien de nouveau."
              : `${formatCount(result.imported)} ${plural(result.imported, "prix fournisseur enregistré, avec sa date et son document.", "prix fournisseur enregistrés, avec leur date et leur document.")}`}
          </Alert>
        ) : null}
      </div>

      {report ? (
        <div className="space-y-4">
          {report.missing_headers.map(({ sheet, headers }) => (
            <Alert key={sheet} variant="warning">
              {`L’onglet « ${sheet} » n’a pas les colonnes ${headers.map((header) => `« ${header} »`).join(", ")} : il n’est pas lu.`}
            </Alert>
          ))}
          <ul className="space-y-1 text-sm">
            <li>{`${formatCount(report.to_import)} ${plural(report.to_import, "prix à importer", "prix à importer")}`}</li>
            {report.already_registered > 0 ? <li className="text-muted-foreground">{`${formatCount(report.already_registered)} déjà au catalogue pour la même date, laissés tels quels`}</li> : null}
            {report.duplicates > 0 ? <li className="text-muted-foreground">{`${formatCount(report.duplicates)} en double dans le classeur (même article, fournisseur et date) : le premier est gardé`}</li> : null}
            {report.not_imported.length > 0 ? <li className="text-warning">{`${formatCount(report.not_imported.length)} non importés, détaillés ci-dessous`}</li> : null}
          </ul>

          {report.suppliers_to_resolve.length > 0 ? (
            <div className="space-y-2">
              <h3 className="font-medium">Fournisseurs à créer ou à associer</h3>
              <ul className="divide-y divide-border">
                {report.suppliers_to_resolve.map((entry) => (
                  <li key={entry.label} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
                    <span className="min-w-0 wrap-anywhere">
                      {entry.label}{" "}
                      <span className="text-xs text-muted-foreground">
                        {`· ${formatCount(entry.prices)} ${plural(entry.prices, "prix", "prix")} · ${PURCHASE_REASON_LABELS[entry.reason]}`}
                      </span>
                    </span>
                    <span className="flex flex-wrap gap-2">
                      {entry.candidates.map((candidate) => (
                        <Button key={candidate.id} size="sm" variant="secondary" disabled={busy}
                          aria-label={`Associer ${entry.label} à ${candidate.label}`}
                          onClick={() => void changeSupplier(() => rememberSupplierAlias(candidate.id, entry.label), "Ce nom n’a pas pu être associé au fournisseur.")}>
                          {`C’est ${candidate.label}`}
                        </Button>
                      ))}
                      {entry.reason === "supplier_not_found" ? (
                        <Button size="sm" variant="outline" disabled={busy || entry.label.trim().length > 255}
                          aria-label={`Créer le fournisseur ${entry.label}`}
                          onClick={() => void changeSupplier(() => createCatalogueSupplier(entry.label.trim()), "Le fournisseur n’a pas pu être créé.")}>
                          Créer le fournisseur
                        </Button>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {report.not_suppliers.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {`Ces libellés de la colonne « Fournisseur » ne désignent pas un fournisseur ; leurs prix ne sont pas importés : ${report.not_suppliers
                .map(({ label, prices }) => `« ${label} » (${formatCount(prices)})`).join(", ")}.`}
            </p>
          ) : null}

          {rounded.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer">{`${formatCount(rounded.length)} ${plural(rounded.length, "prix arrondi", "prix arrondis")} au centime`}</summary>
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {rounded.slice(0, LISTED).map((entry) => (
                  <li key={`${entry.sheet}-${entry.row}-${entry.slot}`}>
                    {`${entry.sheet} ligne ${entry.row} · ${entry.article_reference} : ${String(entry.rounded_from).replace(".", ",")} € → ${formatEUR(entry.unit_price_cents)}`}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {otherUnit.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {`${formatCount(otherUnit.length)} ${plural(otherUnit.length, "prix est donné", "prix sont donnés")} dans une autre unité que celle de l’article (par exemple ${otherUnit[0].unit} pour ${otherUnit[0].article_unit}) : ils sont importés dans l’unité du classeur.`}
            </p>
          ) : null}

          {report.proposed.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="data-table">
                <caption className="sr-only">Prix à importer</caption>
                <thead>
                  <tr>
                    <th scope="col">Ligne</th>
                    <th scope="col">Article</th>
                    <th scope="col">Fournisseur</th>
                    <th scope="col" className="text-right">Prix</th>
                    <th scope="col">Date</th>
                    <th scope="col">Document</th>
                  </tr>
                </thead>
                <tbody>
                  {report.proposed.slice(0, LISTED).map((entry) => (
                    <tr key={`${entry.sheet}-${entry.row}-${entry.slot}`}>
                      <td className="whitespace-nowrap text-xs text-muted-foreground">{`${entry.sheet} ${entry.row} · ${WORKBOOK_PURCHASE_SLOT_LABELS[entry.slot]}`}</td>
                      <td className="wrap-anywhere">{`${entry.article_reference} · ${entry.designation}`}</td>
                      <td>{entry.supplier_name}{entry.supplier_sku ? <span className="text-xs text-muted-foreground">{` · ${entry.supplier_sku}`}</span> : null}</td>
                      <td className="whitespace-nowrap text-right">{`${formatEUR(entry.unit_price_cents)} / ${entry.unit}`}</td>
                      <td className="whitespace-nowrap">{entry.valid_from.split("-").reverse().join("/")}</td>
                      <td className="wrap-anywhere text-xs">{entry.document ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {report.proposed.length > LISTED ? (
                <p className="mt-2 text-xs text-muted-foreground">{`Et ${formatCount(report.proposed.length - LISTED)} autres.`}</p>
              ) : null}
            </div>
          ) : null}

          {report.not_imported.length > 0 ? (
            <div className="space-y-2">
              <h3 className="font-medium">Prix non importés</h3>
              {reasonGroups(report.not_imported).map(([reason, entries]) => (
                <details key={reason} className="text-sm">
                  <summary className="cursor-pointer">{`${PURCHASE_REASON_LABELS[reason]} · ${formatCount(entries.length)}`}</summary>
                  <ul className="mt-2 space-y-1 text-muted-foreground">
                    {entries.slice(0, LISTED).map((entry) => (
                      <li key={`${entry.sheet}-${entry.row}-${entry.slot}`} className="wrap-anywhere">
                        {[`${entry.sheet} ligne ${entry.row}`, WORKBOOK_PURCHASE_SLOT_LABELS[entry.slot], entry.article_reference,
                          entry.supplier_label, entry.supplier_sku, entry.value].filter(Boolean).join(" · ")}
                      </li>
                    ))}
                    {entries.length > LISTED ? <li>{`Et ${formatCount(entries.length - LISTED)} autres.`}</li> : null}
                  </ul>
                </details>
              ))}
            </div>
          ) : null}

          {report.preview_token && report.to_import > 0 ? (
            <Button disabled={busy} loading={working === "import"} onClick={() => void confirm(sheets, report.preview_token!)}>
              {`Importer ${formatCount(report.to_import)} ${plural(report.to_import, "prix", "prix")}`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
