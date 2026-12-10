"use client";

import { useEffect, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { WORKBOOK_KIT_CODE_HEADERS, WORKBOOK_KIT_HEADERS, WORKBOOK_KIT_LINES_SHEET, WORKBOOK_KITS_SHEET } from "@/lib/catalogue/costing-workbook-kits";
import {
  costingWorkbookKitsReportSchema,
  type CostingWorkbookKitReason,
  type CostingWorkbookKitsReport,
} from "@/lib/catalogue/costing-workbook-kits-contract";
import { readWorkbookCompanionSheets } from "@/lib/catalogue/costing-workbook-companion-file";
import { COSTING_WORKBOOK_MAX_BODY_BYTES } from "@/lib/catalogue/costing-workbook-contract";
import { CostingWorkbookFileError, type CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";
import { catalogueErrorMessage } from "@/lib/catalogue/supplier-items-client";
import { requestJsonUncoordinated } from "@/lib/estimates/client-http";

import { formatCount, plural } from "./shared";

/**
 * The kits of the costing workbook (« Kits », « Kits_Lignes ») as ouvrages of the library, beside its articles: read
 * from the file on screen, compared with the library and the catalogue (nothing written), then created as previewed.
 * Each labour type of the workbook is paid at one of the user's labour roles, found by its name or chosen here.
 */

const ENDPOINT = "/api/catalogue/workbook-import/kits";
const LISTED = 50;

export const KIT_REASON_LABELS: Record<CostingWorkbookKitReason, string> = {
  kit_without_lines: "Kit sans ligne",
  kit_with_unreadable_lines: "Kit écarté : une de ses lignes est illisible",
  too_many_lines: "Plus de 50 lignes : un ouvrage n’en a pas plus",
  duplicate_kit: "Code de kit en double : le premier est gardé",
  line_without_kit: "Ligne d’un kit absent de l’onglet « Kits »",
  quantity_unreadable: "Quantité illisible",
  number_unreadable: "Nombre illisible",
  name_taken: "Nom déjà pris par un autre ouvrage",
  write_failed: "Ouvrage refusé à l’enregistrement",
};

type Sheets = { kits: CostingWorkbookRows; kitLines: CostingWorkbookRows };
type Choices = Record<string, string | null>;

function filledRows(rows: CostingWorkbookRows) {
  return Math.max(rows.filter((cells) => cells.some((cell) => cell !== null && String(cell).trim() !== "")).length - 1, 0);
}

async function requestKits(sheets: Sheets, choices: Choices, confirm: boolean, extra: { preview_token?: string; source_name?: string }) {
  const body = JSON.stringify({
    kits: sheets.kits, kit_lines: sheets.kitLines, confirm, ...extra,
    labor_roles: Object.entries(choices).map(([labor_type, labor_role_id]) => ({ labor_type, labor_role_id })),
  });
  if (new TextEncoder().encode(body).length > COSTING_WORKBOOK_MAX_BODY_BYTES) {
    throw new Error("Les onglets « Kits » et « Kits_Lignes » sont trop lourds pour être envoyés (4 Mo au plus).");
  }
  const data = await requestJsonUncoordinated<unknown>(ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store",
  }, "Les kits du classeur n’ont pas pu être comparés à la bibliothèque d’ouvrages.");
  const report = costingWorkbookKitsReportSchema.safeParse(data);
  if (!report.success) throw new Error("Réponse inattendue du serveur. Réessayez dans un instant.");
  return report.data;
}

function reasonGroups(entries: CostingWorkbookKitsReport["not_imported"]) {
  const groups = new Map<CostingWorkbookKitReason, CostingWorkbookKitsReport["not_imported"]>();
  for (const entry of entries) groups.set(entry.reason, [...(groups.get(entry.reason) ?? []), entry]);
  return [...groups].sort((left, right) => right[1].length - left[1].length);
}

const decimal = (value: number) => String(value).replace(".", ",");

export function WorkbookKitsPanel({ file, fileName, disabled = false }: Readonly<{ file: File; fileName: string; disabled?: boolean }>) {
  const [sheets, setSheets] = useState<Sheets | null>(null);
  const [choices, setChoices] = useState<Choices>({});
  const [report, setReport] = useState<CostingWorkbookKitsReport | null>(null);
  const [result, setResult] = useState<CostingWorkbookKitsReport | null>(null);
  const [working, setWorking] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setSheets(null);
    setChoices({});
    setReport(null);
    setResult(null);
    setError(null);
    void (async () => {
      try {
        const read = await readWorkbookCompanionSheets(await file.arrayBuffer(), [
          { sheet: WORKBOOK_KITS_SHEET, headers: WORKBOOK_KIT_HEADERS[WORKBOOK_KITS_SHEET], codes: WORKBOOK_KIT_CODE_HEADERS[WORKBOOK_KITS_SHEET] },
          {
            sheet: WORKBOOK_KIT_LINES_SHEET, headers: WORKBOOK_KIT_HEADERS[WORKBOOK_KIT_LINES_SHEET],
            codes: WORKBOOK_KIT_CODE_HEADERS[WORKBOOK_KIT_LINES_SHEET],
          },
        ]);
        if (!alive) return;
        const kits = read.sheets.get(WORKBOOK_KITS_SHEET);
        const kitLines = read.sheets.get(WORKBOOK_KIT_LINES_SHEET);
        setSheets(kits?.length && kitLines?.length ? { kits, kitLines } : null);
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

  async function preview(current: Sheets, nextChoices: Choices) {
    setWorking("preview");
    setError(null);
    try {
      // The server's token covers what the creation writes, the file's name included: send it here too.
      setReport(await requestKits(current, nextChoices, false, { source_name: fileName.slice(0, 255) }));
      setResult(null);
    } catch (failure) {
      setError(catalogueErrorMessage(failure, failure instanceof Error ? failure.message : "Les kits n’ont pas pu être comparés."));
    } finally {
      setWorking(null);
    }
  }

  async function confirm(current: Sheets, token: string) {
    setWorking("import");
    setError(null);
    try {
      const done = await requestKits(current, choices, true, { preview_token: token, source_name: fileName.slice(0, 255) });
      setResult(done);
      setReport(null);
    } catch (failure) {
      setError(catalogueErrorMessage(failure, "Les ouvrages n’ont pas pu être créés. Actualisez la comparaison, puis réessayez."));
    } finally {
      setWorking(null);
    }
  }

  function chooseRole(laborType: string, roleId: string) {
    if (!sheets) return;
    const next = { ...choices, [laborType]: roleId === "" ? null : roleId };
    setChoices(next);
    void preview(sheets, next);
  }

  const busy = disabled || working !== null;
  const kitCount = filledRows(sheets.kits);
  const lineCount = filledRows(sheets.kitLines);
  const failed = result?.not_imported.filter(({ reason }) => reason === "write_failed" || reason === "name_taken") ?? [];
  const renamed = report?.proposed.filter((entry) => entry.renamed) ?? [];
  const zeroQuantityLines = report?.hours_inexact.filter((entry) => entry.quantity === 0) ?? [];

  return (
    <section aria-labelledby="workbook-kits-title" className="mt-8 space-y-4 rounded-control border border-border bg-surface p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1">
          <h2 id="workbook-kits-title" className="typo-h3">Ouvrages (kits)</h2>
          <p className="text-sm text-muted-foreground">
            {`Ce classeur a ${formatCount(kitCount)} ${plural(kitCount, "kit", "kits")} et ${formatCount(lineCount)} ${plural(lineCount, "ligne de kit", "lignes de kit")}. `}
            Chaque kit devient un ouvrage de la bibliothèque ; ses lignes sont rattachées aux articles par leur code. Importez d’abord les articles.
          </p>
        </div>
        <Button variant="outline" disabled={busy} loading={working === "preview"} onClick={() => void preview(sheets, choices)}>
          {report ? "Actualiser la comparaison" : "Comparer les kits à la bibliothèque"}
        </Button>
      </div>

      <div aria-live="polite" className="space-y-2 empty:hidden">
        {error ? <Alert variant="danger">{error}</Alert> : null}
        {result ? (
          <Alert variant={failed.length > 0 ? "warning" : "success"}>
            {result.created === 0
              ? "Aucun ouvrage créé."
              : `${formatCount(result.created)} ${plural(result.created, "ouvrage créé dans la bibliothèque.", "ouvrages créés dans la bibliothèque.")}`}
            {failed.length > 0 ? ` ${formatCount(failed.length)} ${plural(failed.length, "kit refusé", "kits refusés")} : ${failed.slice(0, 5).map(({ kit_code }) => kit_code).join(", ")}${failed.length > 5 ? "…" : ""}. Relancez l’import pour réessayer.` : ""}
          </Alert>
        ) : null}
      </div>

      {report ? (
        <div className="space-y-4">
          {report.missing_headers.map(({ sheet, headers }) => (
            <Alert key={sheet} variant="warning">
              {`L’onglet « ${sheet} » n’a pas les colonnes ${headers.map((header) => `« ${header} »`).join(", ")} : les kits ne sont pas lus.`}
            </Alert>
          ))}
          <ul className="space-y-1 text-sm">
            <li>{`${formatCount(report.to_create)} ${plural(report.to_create, "ouvrage à créer", "ouvrages à créer")}, ${formatCount(report.lines)} ${plural(report.lines, "ligne", "lignes")}`}</li>
            {report.already_in_library > 0 ? <li className="text-muted-foreground">{`${formatCount(report.already_in_library)} déjà dans la bibliothèque (même code de kit), laissés tels quels`}</li> : null}
            {renamed.length > 0 ? <li className="text-muted-foreground">{`${formatCount(renamed.length)} ${plural(renamed.length, "nom déjà pris : le code du kit y est ajouté", "noms déjà pris : le code du kit y est ajouté")}`}</li> : null}
            {report.linked_lines > 0 ? <li className="text-muted-foreground">{`${formatCount(report.linked_lines)} ${plural(report.linked_lines, "ligne liée à son article : chiffrée au prix de référence de l’article, qu’elle suit", "lignes liées à leur article : chiffrées au prix de référence de l’article, qu’elles suivent")}`}</li> : null}
            {report.linked_price_differs > 0 ? <li className="text-muted-foreground">{`${formatCount(report.linked_price_differs)} ${plural(report.linked_price_differs, "ligne dont le PR FO du classeur diffère du prix de référence (gardé pour mémoire)", "lignes dont le PR FO du classeur diffère du prix de référence (gardé pour mémoire)")}`}</li> : null}
            {report.linked_without_reference_price.articles > 0 ? <li className="text-warning">{`${formatCount(report.linked_without_reference_price.articles)} ${plural(report.linked_without_reference_price.articles, "article sans prix de référence", "articles sans prix de référence")} : ${formatCount(report.linked_without_reference_price.lines)} ${plural(report.linked_without_reference_price.lines, "ligne à 0 € jusqu’à sa validation", "lignes à 0 € jusqu’à leur validation")}`}</li> : null}
            {report.lines_without_price > 0 ? <li className="text-muted-foreground">{`${formatCount(report.lines_without_price)} ${plural(report.lines_without_price, "ligne sans article ni prix fournisseur", "lignes sans article ni prix fournisseur")}`}</li> : null}
            {report.rounded_prices > 0 ? <li className="text-muted-foreground">{`${formatCount(report.rounded_prices)} ${plural(report.rounded_prices, "prix plus fin que le centime, arrondi", "prix plus fins que le centime, arrondis")}`}</li> : null}
            {report.not_imported.length > 0 ? <li className="text-warning">{`${formatCount(report.not_imported.length)} ${plural(report.not_imported.length, "kit ou ligne non importé", "kits ou lignes non importés")}, détaillés ci-dessous`}</li> : null}
          </ul>

          {report.labor_types.length > 0 ? (
            <div className="space-y-2">
              <h3 className="font-medium">Main-d’œuvre des kits</h3>
              <p className="text-sm text-muted-foreground">Les heures de chaque type sont payées au taux de l’un de vos rôles de main-d’œuvre.</p>
              <ul className="divide-y divide-border">
                {report.labor_types.map((entry) => (
                  <li key={entry.code} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
                    <span className="min-w-0">
                      {entry.code}{" "}
                      <span className="text-xs text-muted-foreground">{`· ${formatCount(entry.lines)} ${plural(entry.lines, "ligne", "lignes")}`}</span>
                    </span>
                    <NativeSelect wrapperClassName="sm:w-64" size="sm" disabled={busy} aria-label={`Rôle de main-d’œuvre pour ${entry.code}`}
                      value={entry.labor_role_id ?? ""} onChange={(event) => chooseRole(entry.code, event.target.value)}>
                      <option value="">Sans rôle (heures non payées)</option>
                      {report.labor_roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                    </NativeSelect>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {report.unresolved_components.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer">
                {`${formatCount(report.unresolved_components.length)} ${plural(report.unresolved_components.length, "composant absent du catalogue", "composants absents du catalogue")} : ${plural(report.unresolved_components.length, "sa ligne est gardée", "leurs lignes sont gardées")} sans article`}
              </summary>
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {report.unresolved_components.slice(0, LISTED).map((entry) => (
                  <li key={entry.code} className="wrap-anywhere">
                    {`${entry.code} · ${formatCount(entry.lines)} ${plural(entry.lines, "ligne", "lignes")}${entry.ambiguous ? " · plusieurs articles portent ce code" : ""}`}
                  </li>
                ))}
                {report.unresolved_components.length > LISTED ? <li>{`Et ${formatCount(report.unresolved_components.length - LISTED)} autres.`}</li> : null}
              </ul>
            </details>
          ) : null}

          {report.supply_types_unmatched.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {`Ces familles (« Type FO ») n’existent pas dans le catalogue ; leurs lignes sont gardées sans famille : ${report.supply_types_unmatched
                .map(({ code, lines }) => `${code} (${formatCount(lines)})`).join(", ")}.`}
            </p>
          ) : null}

          {zeroQuantityLines.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer">
                {`${formatCount(zeroQuantityLines.length)} ${plural(zeroQuantityLines.length, "ligne à quantité nulle", "lignes à quantité nulle")} (0 h au total, heures par unité conservées)`}
              </summary>
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {zeroQuantityLines.slice(0, LISTED).map((entry) => (
                  <li key={`${entry.kit_code}-${entry.row}`} className="wrap-anywhere">
                    {`${entry.kit_code} · ${entry.title} : ${decimal(entry.hours_per_unit)} h par unité`}
                  </li>
                ))}
                {zeroQuantityLines.length > LISTED ? <li>{`Et ${formatCount(zeroQuantityLines.length - LISTED)} autres.`}</li> : null}
              </ul>
            </details>
          ) : null}

          {report.proposed.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="data-table">
                <caption className="sr-only">Ouvrages à créer</caption>
                <thead>
                  <tr>
                    <th scope="col">Code</th>
                    <th scope="col">Ouvrage</th>
                    <th scope="col" className="text-right">Lignes</th>
                    <th scope="col" className="text-right">Sans article</th>
                  </tr>
                </thead>
                <tbody>
                  {report.proposed.slice(0, LISTED).map((entry) => (
                    <tr key={entry.code}>
                      <td className="whitespace-nowrap text-xs text-muted-foreground">{entry.code}</td>
                      <td className="wrap-anywhere">{entry.name}</td>
                      <td className="text-right">{formatCount(entry.lines)}</td>
                      <td className="text-right">{entry.unresolved_lines > 0 ? formatCount(entry.unresolved_lines) : "—"}</td>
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
              <h3 className="font-medium">Kits et lignes non importés</h3>
              {reasonGroups(report.not_imported).map(([reason, entries]) => (
                <details key={reason} className="text-sm">
                  <summary className="cursor-pointer">{`${KIT_REASON_LABELS[reason]} · ${formatCount(entries.length)}`}</summary>
                  <ul className="mt-2 space-y-1 text-muted-foreground">
                    {entries.slice(0, LISTED).map((entry) => (
                      <li key={`${entry.sheet}-${entry.row}-${entry.reason}`} className="wrap-anywhere">
                        {[`${entry.sheet} ligne ${entry.row}`, entry.kit_code, entry.value].filter(Boolean).join(" · ")}
                      </li>
                    ))}
                    {entries.length > LISTED ? <li>{`Et ${formatCount(entries.length - LISTED)} autres.`}</li> : null}
                  </ul>
                </details>
              ))}
            </div>
          ) : null}

          {report.preview_token && report.to_create > 0 ? (
            <Button disabled={busy} loading={working === "import"} onClick={() => void confirm(sheets, report.preview_token!)}>
              {`Créer ${formatCount(report.to_create)} ${plural(report.to_create, "ouvrage", "ouvrages")}`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
