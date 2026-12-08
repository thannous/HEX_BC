"use client";

import { useState } from "react";
import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { inspectPlanPage, openPlanPdf } from "@/lib/takeoff/plan-pdf-client";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { sheetScalesAppliedMessage } from "@/lib/takeoff/sheet-scales-message";
import { cn } from "@/lib/utils";

type Scale = NonNullable<TakeoffPreparationSource["sheet_scales"]>;
type Row = {
  id: string;
  name: string;
  page: number;
  hash: string;
  value: string;
  auto: number | null;
  multiple: boolean;
  hints: number[];
};
export function BatchSheetScales({
  projectId,
  sources,
  onApply,
}: {
  projectId: string;
  sources: TakeoffPreparationSource[];
  onApply(values: Map<string, Scale>): void;
}) {
  const [rows, setRows] = useState<Row[]>([]),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [warning, setWarning] = useState(false);
  async function inspect() {
    setBusy(true);
    setMessage("");
    setWarning(false);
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
              info = await inspectPlanPage(sheet);
            sheet.cleanup();
            const saved =
              source.sheet_scales?.sha256 === hash
                ? source.sheet_scales.pages.find((p) => p.page === page)
                : null;
            results.push({
              id: source.document_id,
              name: source.document_name,
              page,
              hash,
              auto: info.denominator,
              multiple: info.multiple,
              value: String(saved?.denominator ?? info.denominator ?? ""),
              hints: info.candidates,
            });
          }
        } finally {
          await task.destroy();
        }
      }
      setRows(results);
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
      const group = values.get(row.id) ?? { sha256: row.hash, pages: [] };
      values.set(row.id, group);
      if (row.multiple) several += 1;
      else if (!row.value.trim()) blank += 1;
      if (row.multiple || !row.value.trim()) continue;
      const value = Number(row.value);
      if (!(value > 0 && value <= 100000)) {
        setMessage("Rapport d’échelle invalide sur " + row.name + " p. " + row.page);
        setWarning(true);
        return;
      }
      group.pages.push({
        page: row.page,
        denominator: value,
        basis: value === row.auto ? "cartouche_format" : "confirmed",
      });
    }
    const retained = rows.length - blank - several;
    // Nothing retained changes nothing: the ratios retained before stay, and no sheet loses its confirmation.
    if (retained > 0) onApply(values);
    setMessage(sheetScalesAppliedMessage(retained, blank, several));
    setWarning(retained === 0);
  }
  return (
    <details className="space-y-2">
      <summary>Échelles de toutes les feuilles</summary>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void inspect()}>
        {busy ? "Lecture des feuilles…" : "Lire les échelles du dossier"}
      </Button>
      {rows.length > 0 && (
        <>
          <p>
            {rows.filter((r) => r.auto).length} feuille(s) avec rapport et format concordants.{" "}
            {rows.filter((r) => !r.auto).length} à examiner.
          </p>
          {rows.map((r, i) => (
            <label className="block" key={r.id + "/" + r.page}>
              {r.name} · page {r.page} ·{" "}
              {r.multiple
                ? "Plusieurs échelles locales"
                : r.auto
                  ? "Cartouche et format concordants"
                  : "Rapport à confirmer"}{" "}
              {r.hints.length > 0 && "(" + r.hints.map((s) => "1/" + s).join(", ") + ")"}
              {!r.multiple && (
                <Input
                  type="number"
                  step="any"
                  min={0.01}
                  max={100000}
                  aria-label={"Dénominateur " + r.name + " page " + r.page}
                  value={r.value}
                  onChange={(e) =>
                    setRows(rows.map((p, j) => (i === j ? { ...p, value: e.target.value } : p)))
                  }
                />
              )}
            </label>
          ))}
          <Button size="sm" onClick={apply}>
            Retenir les échelles renseignées
          </Button>
        </>
      )}
      {/* Its own element per role: an alert mounted fresh is announced, a status turned alert would not be. */}
      {message && <p key={warning ? "alert" : "status"} role={warning ? "alert" : "status"} className={cn(warning && "text-warning")}>{message}</p>}
    </details>
  );
}
