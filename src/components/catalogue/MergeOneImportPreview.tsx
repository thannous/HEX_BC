"use client";

import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  MERGEONE_IMPORT_PREVIEW_URL,
  MERGEONE_IMPORT_URL,
  type MergeOneImportPreview as MergeOneImportPreviewData,
  type MergeOneImportResult,
  type MergeOneWorkbookImportInput,
} from "@/lib/catalogue/mergeone-workbook-contract";
import { headersOf, MERGEONE_SHEETS } from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneReadIssue, MergeOneReadResult } from "@/lib/catalogue/mergeone-workbook-read";

export type MergeOneReadFile = Extract<MergeOneReadResult, { format: "mergeone" }>;

/** The request of the preview and of the import: each data sheet present in the file, with its rows. */
export function mergeOneImportRequest(
  file: MergeOneReadFile,
  sourceName: string | null,
  previewFingerprint?: string,
): MergeOneWorkbookImportInput {
  const sheets: MergeOneWorkbookImportInput["sheets"] = {};
  for (const key of file.present) sheets[key] = { headers: headersOf(key), rows: file.sheets[key] };
  return {
    version: file.version,
    sheets,
    ...(sourceName ? { source_name: sourceName.slice(0, 255) } : {}),
    ...(previewFingerprint ? { preview_fingerprint: previewFingerprint } : {}),
  };
}

type ApiResponse<T> = { data?: T; error?: { message?: string } };

async function post<T>(url: string, body: MergeOneWorkbookImportInput, fallback: string): Promise<T> {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = (await response.json().catch(() => null)) as ApiResponse<T> | null;
  if (!response.ok || !payload?.data) throw new Error(payload?.error?.message ?? fallback);
  return payload.data;
}

export function previewMergeOneImport(file: MergeOneReadFile, sourceName: string | null) {
  return post<MergeOneImportPreviewData>(MERGEONE_IMPORT_PREVIEW_URL, mergeOneImportRequest(file, sourceName),
    "Impossible de comparer le classeur au catalogue.");
}

export function applyMergeOneImport(file: MergeOneReadFile, sourceName: string | null, fingerprint: string) {
  return post<MergeOneImportResult>(MERGEONE_IMPORT_URL, mergeOneImportRequest(file, sourceName, fingerprint),
    "Impossible d’importer le classeur.");
}

const count = (value: number, one: string, many: string) => `${value.toLocaleString("fr-FR")} ${value > 1 ? many : one}`;

/** What an import did, in one line. */
export function mergeOneImportSummary(result: MergeOneImportResult) {
  const parts = [
    result.created_products || result.updated_products
      ? `${count(result.created_products, "article créé", "articles créés")}, ${count(result.updated_products, "modifié", "modifiés")}` : null,
    result.created_prices || result.updated_prices
      ? `${count(result.created_prices, "tarif créé", "tarifs créés")}, ${count(result.updated_prices, "modifié", "modifiés")}` : null,
    result.created_kits || result.updated_kits
      ? `${count(result.created_kits, "ouvrage créé", "ouvrages créés")}, ${count(result.updated_kits, "modifié", "modifiés")}` : null,
  ].filter(Boolean);
  return `${parts.join(" · ")}. L’import figure dans l’historique, d’où il peut être annulé.`;
}

const STATUS_LABEL = { create: "créé", update: "modifié", unchanged: "inchangé", error: "en erreur" } as const;
const STATUS_VARIANT = { create: "success", update: "info", unchanged: "neutral", error: "danger" } as const;
const ROWS_SHOWN = 50;

/** The file's own refusals (unknown sheets, headers, too many rows): nothing is compared while there is one. */
export function MergeOneFileIssues({ issues }: Readonly<{ issues: readonly MergeOneReadIssue[] }>) {
  if (issues.length === 0) return null;
  return (
    <Alert variant="danger">
      <p className="font-medium">Ce classeur ne peut pas être importé tel quel :</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {issues.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}
      </ul>
    </Alert>
  );
}

export function MergeOneImportPreview({ file, preview }: Readonly<{ file: MergeOneReadFile; preview: MergeOneImportPreviewData | null }>) {
  return (
    <section aria-labelledby="mergeone-import-preview-title" className="space-y-4">
      <div>
        <h3 id="mergeone-import-preview-title" className="text-sm font-semibold text-foreground">
          {`Classeur MergeOne ${file.version}`}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {`Feuilles lues : ${file.present.map((key) => `${MERGEONE_SHEETS[key]} (${count(file.sheets[key].length, "ligne", "lignes")})`).join(", ")}. `}
          Une ligne absente du fichier n’est jamais supprimée ; « Archiver » = oui archive la ligne.
        </p>
      </div>
      {preview ? (
        <>
          {preview.error_count > 0 ? (
            <Alert variant="danger">
              {`${count(preview.error_count, "ligne est en erreur", "lignes sont en erreur")} : l’import se fait en une fois, corrigez le fichier puis sélectionnez-le à nouveau.`}
            </Alert>
          ) : preview.change_count === 0 ? (
            <Alert variant="info">Le fichier ne change rien au catalogue.</Alert>
          ) : null}
          {preview.sheets.map((sheet) => <SheetPreview key={sheet.sheet} sheet={sheet} />)}
        </>
      ) : null}
    </section>
  );
}

function SheetPreview({ sheet }: Readonly<{ sheet: MergeOneImportPreviewData["sheets"][number] }>) {
  const [expanded, setExpanded] = useState(false);
  const rows = expanded ? sheet.rows : sheet.rows.slice(0, ROWS_SHOWN);
  return (
    <section aria-label={`Aperçu de la feuille ${sheet.name}`} className="rounded-control border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold">{sheet.name}</h4>
        <Badge variant="success" size="sm">{count(sheet.counts.created, "créé", "créés")}</Badge>
        <Badge variant="info" size="sm">{count(sheet.counts.updated, "modifié", "modifiés")}</Badge>
        <Badge variant="neutral" size="sm">{count(sheet.counts.unchanged, "inchangé", "inchangés")}</Badge>
        <Badge variant={sheet.counts.errors > 0 ? "danger" : "neutral"} size="sm">{count(sheet.counts.errors, "en erreur", "en erreur")}</Badge>
      </div>
      {rows.length > 0 ? (
        <ul className="mt-3 divide-y divide-border text-sm">
          {rows.map((row) => (
            <li key={row.row} className="space-y-1 py-2">
              <p className="flex flex-wrap items-center gap-2">
                <span className="tabular-nums text-muted-foreground">{`Ligne ${row.row}`}</span>
                <span className="font-medium wrap-anywhere">{row.label}</span>
                <Badge variant={STATUS_VARIANT[row.status]} size="sm">{STATUS_LABEL[row.status]}</Badge>
              </p>
              {row.changes.length > 0 ? (
                <ul className="space-y-0.5 text-xs">
                  {row.changes.map((change) => (
                    <li key={change.field} className="wrap-anywhere">
                      <span className="text-muted-foreground">{`${change.field} : `}</span>
                      <span className="line-through decoration-muted-foreground">{change.before || "(vide)"}</span>
                      {" → "}
                      <span className="font-medium">{change.after || "(vide)"}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {row.errors.map((message) => <p key={message} className="text-xs text-danger wrap-anywhere">{message}</p>)}
              {row.notes.map((message) => <p key={message} className="text-xs text-muted-foreground wrap-anywhere">{message}</p>)}
            </li>
          ))}
        </ul>
      ) : null}
      {sheet.rows.length > ROWS_SHOWN && !expanded ? (
        <Button className="mt-2" variant="outline" size="sm" onClick={() => setExpanded(true)}>
          {`Afficher les ${(sheet.rows.length - ROWS_SHOWN).toLocaleString("fr-FR")} autres lignes`}
        </Button>
      ) : null}
    </section>
  );
}
