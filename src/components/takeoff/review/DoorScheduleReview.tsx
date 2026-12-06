"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { downloadBlob } from "@/lib/browser-download";
import { doorTakeoff, type DoorSchedule } from "@/lib/takeoff/trade-quantities";

/** Unquoted cells pasted straight from a spreadsheet, or the same columns from a semicolon-delimited file. */
const rows = (s: string) =>
  s
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(/[;\t]/).map((cell) => cell.trim()));
export function DoorScheduleReview({
  marks,
  references,
  source,
}: {
  marks: string[];
  references?: string[];
  source: string;
}) {
  const [schedule, setSchedule] = useState(""),
    [sets, setSets] = useState(""),
    [error, setError] = useState("");
  const [result, setResult] = useState<ReturnType<typeof doorTakeoff> | null>(null);
  const [tags, setTags] = useState(() => marks.join("\n"));
  function calculate() {
    try {
      const entries: DoorSchedule[] = rows(schedule).map(([mark, leaves, hardware]) => {
        if (!mark || !hardware || !(leaves === "1" || leaves === "2"))
          throw new Error("Chaque désignation attend un ou deux vantaux et un ensemble.");
        return { mark, leaves: leaves === "2" ? 2 : 1, hardware };
      });
      const hardware: Record<string, { part: string; perOpening: number; perLeaf: number }[]> =
        Object.create(null);
      for (const row of rows(sets)) {
        const [set, part, opening, leaf] = row;
        if (row.length !== 4 || !set || !part || !opening || !leaf)
          throw new Error("Chaque ligne de quincaillerie attend quatre colonnes.");
        (hardware[set] ??= []).push({ part, perOpening: Number(opening), perLeaf: Number(leaf) });
      }
      const openings = tags
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (openings.length !== marks.length)
        throw Error("Chaque ouverture vérifiée attend exactement un repère de nomenclature.");
      if (!openings.length) throw new Error("Identifiez les ouvertures dessinées.");
      setResult(doorTakeoff(openings, entries, hardware));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nomenclature illisible.");
    }
  }
  function update(set: (s: string) => void, value: string) {
    set(value);
    setResult(null);
    setError("");
  }
  return (
    <section className="space-y-2" aria-label="Portes et quincaillerie">
      <label>
        Repère de chaque ouverture dessinée · un par ligne
        <Textarea value={tags} onChange={(e) => update(setTags, e.target.value)} />
      </label>
      <label>
        Nomenclature · repère, nombre de vantaux, ensemble
        <Textarea
          placeholder="P01;2;Q1"
          value={schedule}
          onChange={(e) => update(setSchedule, e.target.value)}
        />
      </label>
      <label>
        Ensembles · code, article, quantité par ouverture, quantité par vantail
        <Textarea
          placeholder="Q1;Paumelle;0;3"
          value={sets}
          onChange={(e) => update(setSets, e.target.value)}
        />
      </label>
      <details>
        <summary>Importer une nomenclature ou un ensemble depuis un tableau</summary>
        {(
          [
            [setSchedule, "Nomenclature"],
            [setSets, "Ensembles"],
          ] as const
        ).map(([set, label]) => (
          <label key={label}>
            {label} (CSV ou TSV)
            <Input
              type="file"
              accept=".csv,.tsv,.txt"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) update(set, await f.text());
              }}
            />
          </label>
        ))}
      </details>
      <Button size="sm" onClick={calculate}>
        Rapprocher portes et quincaillerie
      </Button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>
            {result.openings} ouverture(s) · {result.leaves} vantail(aux) identifiés
          </p>
          <ul>
            {result.parts.map((p) => (
              <li key={p.part}>
                {p.part} · {p.quantity}
              </li>
            ))}
            {result.review.map((r, i) => (
              <li key={i}>À revoir · {r}</li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              downloadBlob(
                new Blob(
                  [
                    JSON.stringify(
                      {
                        format: "mergeone-metre",
                        version: 1,
                        kind: "portes",
                        source: { name: source },
                        data: {
                          ...result,
                          openingsByMark: tags
                            .trim()
                            .split(/\r?\n/)
                            .map((tag, i) => ({
                              reference: references?.[i] ?? String(i + 1),
                              tag: tag.trim(),
                            })),
                        },
                      },
                      null,
                      2,
                    ),
                  ],
                  { type: "application/json" },
                ),
                "portes.mergeone.json",
              )
            }
          >
            Exporter la nomenclature rapprochée
          </Button>
        </>
      )}
    </section>
  );
}
