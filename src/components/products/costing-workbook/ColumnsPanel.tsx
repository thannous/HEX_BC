"use client";

import { useId, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  COSTING_WORKBOOK_COLUMN_LABELS,
  costingWorkbookPointingEdits,
  type CostingWorkbookColumn,
  type CostingWorkbookColumnInspection,
} from "@/lib/catalogue/costing-workbook";
import { workbookCellAddress, workbookCellText } from "@/lib/catalogue/costing-workbook-edits";
import { missingColumnEffect } from "@/lib/catalogue/costing-workbook-review";
import { requestWorkbookSuggestions } from "@/lib/catalogue/costing-workbook-suggestions-client";
import {
  COSTING_WORKBOOK_SUGGESTION_LIMITS,
  type CostingWorkbookSuggestionsResponseOf,
} from "@/lib/catalogue/costing-workbook-suggestions-contract";
import { catalogueErrorMessage } from "@/lib/catalogue/supplier-items-client";

import { confidenceLabel, SuggestButton, SuggestionStatus, useWorkbookAssistant } from "./assistant";
import { usePreviewWait, useWorkbookEditor } from "./shared";

type ColumnSuggestion = NonNullable<CostingWorkbookSuggestionsResponseOf<"columns">["items"][number]["suggestion"]>;

/**
 * The columns the reader found in the sheet's header row, and those it did not (TI-711). A renamed header
 * (« PR FO » for « PR. FO ») or a list with headers of its own is the usual cause: the office points a missing
 * column to any header of the sheet here, which renames that header in the rows the screen holds, never in the
 * Excel file. A header read as a column this way, by the office or when the file was loaded, can be given back.
 *
 * The costing workbook's columns are named as its headers are (« ID », « PR. FO »), which is what its office
 * reads in Excel; a list's columns are named in plain words (« Référence », « Prix »).
 */

const columnLetter = (row: number, index: number) => workbookCellAddress(row, index).replace(/\d+$/, "");

/** A labelled cell of the header row: what the file says there, and the column it is read as, if any. */
type SheetHeader = { index: number; text: string; readAs?: CostingWorkbookColumn; renamed: boolean };

function MissingColumn({ column, required, inspection, suggestion, headers, nameOf, describedBy }: Readonly<{
  column: CostingWorkbookColumn;
  required: boolean;
  inspection: CostingWorkbookColumnInspection;
  /** The header proposed for this column, by the rules or by the AI source. */
  suggestion?: ColumnSuggestion;
  headers: readonly SheetHeader[];
  nameOf: (column: CostingWorkbookColumn) => string;
  /** The panel's note that says why the column waits, when it does. */
  describedBy?: string;
}>) {
  const selectId = useId();
  const { rows, busy: editing, waiting, applyEdits } = useWorkbookEditor();
  // A column pointed elsewhere reads the sheet anew: it waits for the preview of the latest change.
  const busy = editing || waiting;
  const headerRow = inspection.headerRow;
  const effect = required ? "sans elle, le classeur ne peut pas être lu" : missingColumnEffect(column, inspection.layout);
  const name = nameOf(column);
  const competing = inspection.contested.find((entry) => entry.column === column)?.headers;
  // The header pointed becomes the column; those that competed for it are set aside.
  const point = (index: number) => applyEdits(costingWorkbookPointingEdits(rows, inspection, column, index));
  const proposed = suggestion?.index === null || suggestion?.index === undefined
    ? undefined : inspection.unrecognised.find((header) => header.index === suggestion.index);
  return (
    <li className="grid gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] sm:items-center sm:gap-4">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className={name === column ? "font-mono" : undefined}>{name}</span>
          <Badge variant={required ? "danger" : effect ? "warning" : "neutral"} size="sm">
            {required ? "obligatoire" : "absente"}
          </Badge>
        </p>
        {competing ? (
          <p className="text-xs text-muted-foreground">
            {`Plusieurs en-têtes peuvent l’être : ${competing.map(({ text }) => `« ${text} »`).join(", ")}.`}
          </p>
        ) : null}
        {effect ? <p className="text-xs text-muted-foreground">{`Sans cette colonne, ${effect}.`}</p> : null}
        {headerRow !== null && proposed && suggestion ? (
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span>
              {`Proposition : ${columnLetter(headerRow, proposed.index)} · ${proposed.text}`}
              {suggestion.source === "ai" ? ` (IA, ${confidenceLabel(suggestion.confidence)})` : ""}
            </span>
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              aria-describedby={describedBy}
              aria-label={`Lire ${proposed.text} comme ${name}`}
              onClick={() => point(proposed.index)}
            >
              Utiliser
            </Button>
          </p>
        ) : null}
      </div>
      {headerRow !== null && headers.length > 0 ? (
        <div className="min-w-0">
          <label htmlFor={selectId} className="sr-only">{`En-tête du classeur à lire comme ${name}`}</label>
          <NativeSelect
            id={selectId}
            size="sm"
            value=""
            disabled={busy}
            aria-describedby={describedBy}
            onChange={(event) => {
              const index = Number(event.currentTarget.value);
              if (event.currentTarget.value !== "" && Number.isInteger(index)) point(index);
            }}
          >
            <option value="">Lire une autre colonne…</option>
            {headers.map(({ index, text, readAs }) => (
              <option key={index} value={index}>
                {`${columnLetter(headerRow, index)} · ${text}${readAs ? ` (lue comme ${nameOf(readAs)})` : ""}`}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}
    </li>
  );
}

export function ColumnsPanel({ inspection }: Readonly<{ inspection: CostingWorkbookColumnInspection }>) {
  const { headerRow, found, missingRequired, missingOptional, unrecognised } = inspection;
  const { rows, originalRows, busy: editing, waiting, applyEdits } = useWorkbookEditor();
  const busy = editing || waiting;
  const { describedBy, note } = usePreviewWait(waiting);
  const { requestOptions, lockSettings } = useWorkbookAssistant();
  const nameOf = (column: CostingWorkbookColumn) => (inspection.layout === "costing" ? column : COSTING_WORKBOOK_COLUMN_LABELS[column]);
  // Every header of the row that says something: those no column reads first, then those read as a column,
  // under the text the file holds (a header read as a column is renamed in the rows of the screen only).
  const readHeaders: SheetHeader[] = headerRow === null ? [] : found.map(({ column, index }) => {
    const held = workbookCellText(rows, headerRow, index);
    const text = originalRows ? workbookCellText(originalRows, headerRow, index) || held : held;
    return { index, text, readAs: column, renamed: text !== held };
  });
  const headers: SheetHeader[] = [...unrecognised.map((header) => ({ ...header, renamed: false })), ...readHeaders];
  const [suggestions, setSuggestions] = useState<ReadonlyMap<string, ColumnSuggestion>>(new Map());
  const [outcome, setOutcome] = useState<{ status: CostingWorkbookSuggestionsResponseOf<"columns">["status"]; message: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = [...missingRequired, ...missingOptional];

  async function suggest() {
    if (headerRow === null) return;
    const release = lockSettings();
    if (!release) return;
    setLoading(true);
    setError(null);
    try {
      const answer = await requestWorkbookSuggestions({
        task: "columns",
        ...requestOptions,
        missing,
        headers: unrecognised.slice(0, COSTING_WORKBOOK_SUGGESTION_LIMITS.headers).map(({ index, text }) => {
          // The first values under the header say what the column holds.
          const samples: string[] = [];
          for (let row = headerRow + 1; row <= rows.length && samples.length < COSTING_WORKBOOK_SUGGESTION_LIMITS.samples; row += 1) {
            const value = workbookCellText(rows, row, index);
            if (value) samples.push(value.slice(0, 255));
          }
          return { index, text: text.slice(0, 255), samples };
        }),
      });
      setSuggestions(new Map(answer.items.flatMap((item) => (item.suggestion ? [[item.column, item.suggestion] as const] : []))));
      setOutcome({ status: answer.status, message: answer.message });
    } catch (failure) {
      setError(catalogueErrorMessage(failure, "Les propositions de colonnes n’ont pas pu être demandées."));
    } finally {
      release();
      setLoading(false);
    }
  }

  return (
    <section aria-labelledby="costing-workbook-columns-title" className="space-y-4">
      <div className="space-y-1">
        <h3 id="costing-workbook-columns-title" className="typo-h3">Colonnes du classeur</h3>
        {note}
        <p className="text-sm text-muted-foreground">
          {headerRow === null
            ? "Aucune ligne d’en-têtes n’a été trouvée dans les dix premières lignes."
            : `En-têtes lus à la ligne ${headerRow}. Une colonne renommée dans le classeur peut être désignée ici : le fichier Excel n’est pas modifié.`}
        </p>
      </div>

      {missingRequired.length > 0 ? (
        <Alert variant="danger">
          {`${missingRequired.length === 1 ? "Une colonne obligatoire manque" : "Des colonnes obligatoires manquent"} : ${missingRequired.map(nameOf).join(", ")}.`}
        </Alert>
      ) : null}

      {missing.length > 0 && unrecognised.length > 0 ? (
        <div className="space-y-1">
          <SuggestButton label="Proposer les colonnes" withAi loading={loading} disabled={busy} describedBy={describedBy} onClick={() => void suggest()} />
          {error ? <p role="alert" className="text-xs font-medium text-danger">{error}</p> : null}
          {outcome ? <SuggestionStatus status={outcome.status} message={outcome.message} /> : null}
          {outcome && suggestions.size === 0 ? <p className="text-xs text-muted-foreground">Aucun en-tête du classeur ne correspond à une colonne absente.</p> : null}
        </div>
      ) : null}

      {missing.length > 0 ? (
        <ul aria-label="Colonnes absentes du classeur" className="divide-y divide-border rounded-control border border-border px-4">
          {missingRequired.map((column) => (
            <MissingColumn key={column} column={column} required inspection={inspection} suggestion={suggestions.get(column)} headers={headers} nameOf={nameOf}
              describedBy={describedBy} />
          ))}
          {missingOptional.map((column) => (
            <MissingColumn key={column} column={column} required={false} inspection={inspection} suggestion={suggestions.get(column)} headers={headers} nameOf={nameOf}
              describedBy={describedBy} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-success">Toutes les colonnes attendues sont présentes.</p>
      )}

      {headerRow !== null && found.length > 0 ? (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">{`${found.length} colonnes reconnues`}</h4>
          <ul aria-label="Colonnes reconnues" className="flex flex-wrap gap-2">
            {readHeaders.map(({ readAs: column, index, text, renamed }) => (column ? (
              <li key={column} className="flex items-center gap-2 rounded-tag border border-border bg-surface-subtle px-2 py-1 text-xs">
                <span>
                  <span className="font-mono text-muted-foreground">{columnLetter(headerRow, index)}</span>
                  {renamed ? ` « ${text} » → ${nameOf(column)}` : ` ${nameOf(column)}`}
                </span>
                {renamed ? (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    aria-describedby={describedBy}
                    aria-label={`Ne plus lire « ${text} » comme ${nameOf(column)}`}
                    // The header gets back the text the file holds: the correction that renamed it leaves the journal.
                    onClick={() => applyEdits([{ row: headerRow, column: index, value: text }])}
                  >
                    Ne plus lire
                  </Button>
                ) : null}
              </li>
            ) : null))}
          </ul>
        </div>
      ) : null}

      {headerRow !== null && unrecognised.length > 0 ? (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">{`${unrecognised.length} ${unrecognised.length === 1 ? "colonne non lue" : "colonnes non lues"}`}</h4>
          <p className="break-words text-xs text-muted-foreground">
            {unrecognised.map(({ index, text }) => `${columnLetter(headerRow, index)} · ${text}`).join(" ; ")}
          </p>
        </div>
      ) : null}
    </section>
  );
}
