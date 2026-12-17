"use client";

import { useId, useState } from "react";
import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { OneLine } from "@/components/ui/one-line";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { inspectPlanPage, openPlanPdf } from "@/lib/takeoff/plan-pdf-client";
import type { TakeoffPreparation, TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { sheetScaleOrigins } from "@/lib/takeoff/sheet-scale-retained";
import { formatSheetScaleDenominator, SHEET_SCALE_INPUT_HINT, sheetScaleDenominator } from "@/lib/takeoff/sheet-scale-input";
import { sheetScalesAppliedMessage } from "@/lib/takeoff/sheet-scales-message";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

type Scale = NonNullable<TakeoffPreparationSource["sheet_scales"]>;
export function SheetScalesRecap({ plans, calibration }: {
  plans: TakeoffPreparationSource[];
  calibration?: TakeoffPreparation["conventions"]["calibration"];
}) {
  const reviews = plans.map((plan) => ({ plan, ...sheetScaleOrigins(plan, calibration) }));
  if (!reviews.length) return "À confirmer";
  return (
    <Disclosure label="Échelles des feuilles" count={reviews.some((review) => review.pending) ? "À confirmer" : undefined}>
      <ul className="mt-1 space-y-1 text-sm">
        {reviews.map(({ plan, lines }) => (
          <li key={plan.document_id}>
            <span className="font-medium">{plan.document_name}</span>
            {lines.map((line) => <div key={line}>{line}</div>)}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

type Row = {
  id: string;
  name: string;
  page: number;
  hash: string;
  value: string;
  /** The ratio read with cartouche and format agreeing: retained as « cartouche_format » only while kept as is. */
  auto: number | null;
  /** The ratio already retained in the preparation for this sheet of this file. */
  saved: number | null;
  multiple: boolean;
  candidates: number[];
};
type StateKey = "read" | "retained" | "check" | "blank" | "several";
type State = { key: StateKey; label: string; sign: StateSignKind };

const STATES = {
  read: { key: "read", label: "Lue", sign: "validated" },
  retained: { key: "retained", label: "Retenue", sign: "validated" },
  check: { key: "check", label: "À vérifier", sign: "proposed" },
  blank: { key: "blank", label: "À saisir", sign: "manual" },
  several: { key: "several", label: "Plusieurs échelles", sign: "manual" },
} as const satisfies Record<StateKey, State>;

/**
 * What a sheet's ratio asks of the estimator: read with cartouche and format agreeing (« Lue »), already retained
 * (« Retenue »), proposed from the cartouche's only candidate or changed by hand (« À vérifier »), nothing read or
 * several candidates to choose from (« À saisir »), several local scales on the sheet.
 */
function stateOf(row: Row): State {
  // The list offers no ratio for a sheet with several local scales; a cote pointed in the scale check may retain one.
  if (row.multiple) return row.saved !== null ? STATES.retained : STATES.several;
  if (!row.value.trim()) return STATES.blank;
  // A text that is no ratio (« 2/100 ») is one to check: retaining refuses it and says what to type.
  const value = sheetScaleDenominator(row.value);
  if (row.auto !== null && value === row.auto) return STATES.read;
  if (row.saved !== null && value === row.saved) return STATES.retained;
  return STATES.check;
}

/**
 * « Échelles des feuilles »: MergeOne reads the ratio of every active plan sheet; each comes back pre-filled (the
 * ratio retained before, the one read, else the cartouche's only candidate), the estimator checks the column and
 * retains it in one click. A cartouche naming several ratios pre-fills nothing — retaining the wrong one as confirmed
 * would put every length off by their quotient — and offers each as a one-tap choice.
 */
type BatchProps = {
  projectId: string;
  sources: TakeoffPreparationSource[];
  onApply(values: Map<string, Scale>): void;
};

export function BatchSheetScales(props: BatchProps) {
  // A new file also invalidates a read still in flight and edits not yet retained.
  const files = props.sources.filter((s) => s.active && s.kind === "plan");
  const key = JSON.stringify([props.projectId, files.map((s) => [s.document_id, s.source_version, s.content_hash])]);
  return <ScaleReading key={key} {...props} />;
}

function ScaleReading({ projectId, sources, onApply }: BatchProps) {
  const id = useId();
  const [rows, setRows] = useState<Row[]>([]),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [warning, setWarning] = useState(false),
    // The sheet whose typed ratio the last « Retenir » refused, until it is typed again.
    [refused, setRefused] = useState<string | null>(null);
  const rowKey = (row: Row) => row.id + "/" + row.page;
  // A ratio retained outside the list (a cote pointed in the scale check) reaches the sheets already read: left as
  // they were, « Retenir les échelles » would write the list back without it.
  const retainedKey = JSON.stringify(sources.map((source) => [source.document_id, source.sheet_scales ?? null]));
  const [seenRetainedKey, setSeenRetainedKey] = useState(retainedKey);
  /** The pages retained for a row's file, when retained on the bytes the row was read from. */
  const retainedPages = (row: Pick<Row, "id" | "hash">) => {
    const scales = sources.find((source) => source.document_id === row.id)?.sheet_scales;
    return scales?.sha256 === row.hash ? scales.pages : [];
  };
  if (seenRetainedKey !== retainedKey) {
    setSeenRetainedKey(retainedKey);
    const synced = rows.map((row) => {
      const saved = retainedPages(row).find(({ page }) => page === row.page)?.denominator ?? null;
      return saved === row.saved ? row : { ...row, saved, value: formatSheetScaleDenominator(saved) };
    });
    setRows(synced);
    // A refusal named the text of its row: replaced, the text it refused is gone.
    if (synced.some((row, index) => row !== rows[index] && rowKey(row) === refused)) {
      setRefused(null);
      setMessage("");
      setWarning(false);
    }
  }
  async function inspect() {
    setBusy(true);
    setMessage("");
    setWarning(false);
    setRefused(null);
    setRows([]);
    try {
      const results: Row[] = [];
      for (const source of sources.filter((s) => s.active && s.kind === "plan")) {
        const { url } = unwrapTakeoffActionResult(
          await getTakeoffPreparationSourcePreviewAction({ projectId, documentId: source.document_id }),
        );
        const task = await openPlanPdf(url);
        try {
          const doc = await task.promise,
            bytes = new Uint8Array(await doc.getData());
          const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (v) =>
            v.toString(16).padStart(2, "0"),
          ).join("");
          const numbers = source.pages.length
            ? source.pages
            : Array.from({ length: doc.numPages }, (_, i) => i + 1);
          if (results.length + numbers.length > 2000)
            throw new Error("Sélectionnez au plus 2 000 feuilles par revue.");
          for (const page of numbers) {
            const sheet = await doc.getPage(page),
              info = await inspectPlanPage(sheet, task);
            sheet.cleanup();
            const saved =
              source.sheet_scales?.sha256 === hash
                ? (source.sheet_scales.pages.find((p) => p.page === page)?.denominator ?? null)
                : null;
            // A sheet with dimension texts leaves its ratio unverified; the cartouche's only ratio still saves typing.
            // Several ratios (1/50 and 1/100) are offered as choices, never pre-filled: one click would confirm a guess.
            const proposed = !info.multiple && info.candidates.length === 1 ? info.candidates[0] : null;
            results.push({
              id: source.document_id,
              name: source.document_name,
              page,
              hash,
              auto: info.denominator,
              saved,
              multiple: info.multiple,
              value: formatSheetScaleDenominator(saved ?? info.denominator ?? proposed),
              candidates: info.candidates,
            });
          }
        } finally {
          await task.destroy();
        }
      }
      setRows(results);
      // The reading took the ratios retained when it started: one retained meanwhile is taken at the next render.
      setSeenRetainedKey("");
      if (!results.length) setMessage("Aucune feuille active à vérifier.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Impossible de lire les échelles.");
    } finally {
      setBusy(false);
    }
  }
  function apply() {
    const values = new Map<string, Scale>();
    let blank = 0,
      several = 0;
    for (const row of rows) {
      // The list decides the sheets it shows with a field. A ratio retained elsewhere for the same file stays: a page
      // read after the list, or a sheet with several local scales confirmed by a cote.
      const group = values.get(row.id) ?? { sha256: row.hash, pages: retainedPages(row).filter(({ page }) =>
        rows.every((other) => other.id !== row.id || other.page !== page || other.multiple)) };
      values.set(row.id, group);
      if (row.multiple) several += row.saved === null ? 1 : 0;
      else if (!row.value.trim()) blank += 1;
      if (row.multiple || !row.value.trim()) continue;
      // The denominator alone or the ratio as the title block prints it (« 1/100 »): anything else is refused, never guessed.
      const value = sheetScaleDenominator(row.value);
      if (value === null) {
        setMessage("Rapport d’échelle invalide sur " + row.name + " p. " + row.page + " : " + SHEET_SCALE_INPUT_HINT);
        setWarning(true);
        setRefused(rowKey(row));
        return;
      }
      // A ratio confirmed before (by a cote, or typed) stays confirmed when the reading agrees with it.
      const confirmed = retainedPages(row).some((kept) => kept.page === row.page && kept.denominator === value && kept.basis === "confirmed");
      group.pages.push({
        page: row.page,
        denominator: value,
        basis: value === row.auto && !confirmed ? "cartouche_format" : "confirmed",
      });
    }
    for (const group of values.values()) group.pages.sort((left, right) => left.page - right.page);
    const retained = rows.length - blank - several;
    // Nothing retained changes nothing: the ratios retained before stay, and no sheet loses its confirmation.
    if (retained > 0) {
      onApply(values);
      setRows(rows.map((row) => (row.multiple || !row.value.trim() ? row : { ...row, saved: sheetScaleDenominator(row.value) })));
    }
    setRefused(null);
    setMessage(sheetScalesAppliedMessage(retained, blank, several));
    setWarning(retained === 0);
  }

  // A replacement can be a scan with no ratio to retain. Let the member explicitly leave the new file unscaled.
  const stale = new Map<string, Scale>();
  for (const source of sources) {
    if (!source.sheet_scales?.pages.length) continue;
    const row = rows.find((entry) => entry.id === source.document_id);
    if (row && source.sheet_scales.sha256 !== row.hash) stale.set(row.id, { sha256: row.hash, pages: [] });
  }
  const states = rows.map(stateOf);
  const count = (key: StateKey) => states.filter((state) => state.key === key).length;
  const summary = [
    plural(rows.length, "feuille"),
    count("read") ? plural(count("read"), "lue") : null,
    count("retained") ? plural(count("retained"), "retenue") : null,
    count("check") ? `${count("check")} à vérifier` : null,
    count("blank") ? `${count("blank")} à saisir` : null,
    count("several") ? `${count("several")} à plusieurs échelles` : null,
  ].filter(Boolean).join(" · ");

  return (
    <section aria-labelledby={`${id}-title`} className="takeoff-prep-scale-block">
      <div className="takeoff-prep-scale-head">
        <h4 id={`${id}-title`} className="text-sm font-semibold">Échelles des feuilles</h4>
        <Button type="button" size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={() => void inspect()}>
          {busy ? "Lecture des feuilles…" : rows.length ? "Relire" : "Lire les échelles"}
        </Button>
      </div>
      {rows.length === 0 && !busy && (
        <p className="takeoff-prep-note">MergeOne lit l’échelle de chaque feuille ; vous vérifiez, puis retenez.</p>
      )}
      {rows.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">{summary}</p>
          <div className="takeoff-prep-table takeoff-sheet-scales">
            <table className="register-table" aria-labelledby={`${id}-title`}>
              <thead>
                <tr>
                  <th scope="col">Feuille</th>
                  <th scope="col">Échelle</th>
                  <th scope="col">État</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const state = states[i];
                  const picks = r.candidates.length > 1 ? r.candidates : [];
                  const typed = sheetScaleDenominator(r.value);
                  const others = r.candidates.filter((candidate) => candidate !== typed);
                  const fill = (value: string) => {
                    // The refusal is about the text it named: typing it again withdraws it.
                    if (refused === rowKey(r)) {
                      setRefused(null);
                      setMessage("");
                      setWarning(false);
                    }
                    setRows(rows.map((p, j) => (i === j ? { ...p, value } : p)));
                  };
                  return (
                    <tr key={r.id + "/" + r.page}>
                      <th scope="row" className="takeoff-prep-name">
                        <OneLine>{`${r.name} · p. ${r.page}`}</OneLine>
                      </th>
                      <td>
                        {r.multiple ? (
                          <span className="text-muted-foreground">{r.saved === null ? "—" : `1/${formatSheetScaleDenominator(r.saved)}`}</span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <span aria-hidden="true">1/</span>
                            <Input
                              inputMode="decimal"
                              size="sm"
                              className="w-24 px-2 pointer-coarse:h-11"
                              aria-label={"Dénominateur " + r.name + " page " + r.page}
                              aria-invalid={refused === rowKey(r) || undefined}
                              aria-describedby={refused === rowKey(r) ? `${id}-message` : undefined}
                              value={r.value}
                              onChange={(e) => fill(e.target.value)}
                            />
                            {picks.map((candidate) => (
                              <Button
                                key={candidate}
                                type="button"
                                size="xs"
                                variant="outline"
                                className="pointer-coarse:h-11"
                                aria-label={`Utiliser 1/${candidate} pour ${r.name} page ${r.page}`}
                                aria-pressed={typed === candidate}
                                onClick={() => fill(formatSheetScaleDenominator(candidate))}
                              >
                                1/{candidate}
                              </Button>
                            ))}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="takeoff-prep-state">
                          <StateSign kind={state.sign} />
                          <OneLine>
                            {state.key === "check" && others.length && !picks.length
                              ? `${state.label} · aussi ${others.map((s) => "1/" + s).join(", ")}`
                              : r.multiple && state.key === "retained" ? `${state.label} · plusieurs échelles`
                              : state.label}
                          </OneLine>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {stale.size > 0 && (
            <p className="text-sm text-warning">Le fichier a changé. Vérifiez les nouvelles échelles ou retirez les anciennes.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="pointer-coarse:h-11" onClick={apply}>
              Retenir les échelles
            </Button>
            {stale.size > 0 && (
              <Button type="button" size="sm" variant="outline" onClick={() => {
                onApply(stale);
                setMessage("Anciennes échelles retirées. Les nouvelles feuilles restent à confirmer.");
                setWarning(false);
                setRefused(null);
              }}>Retirer les échelles périmées</Button>
            )}
          </div>
        </>
      )}
      {/* Its own element per role: an alert mounted fresh is announced, a status turned alert would not be. */}
      {message && (
        <p id={`${id}-message`} key={warning ? "alert" : "status"} role={warning ? "alert" : "status"} className={cn("text-sm", warning && "text-warning")}>
          {message}
        </p>
      )}
    </section>
  );
}
