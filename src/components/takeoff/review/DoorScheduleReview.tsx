"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { Textarea } from "@/components/ui/textarea";
import { downloadBlob } from "@/lib/browser-download";
import {
  DOOR_TABLE_FILE_ACCEPT, doorReconciliationCsv, doorTableMatrix, doorTableText, readDoorScheduleRows, readDoorTableFile,
  readHardwareSetRows, reconcileDoorSchedule, type DoorMarkLine, type DoorScheduleReconciliation, type DoorTableIssue,
  type DoorTableKind,
} from "@/lib/takeoff/door-schedule-import";

const TABLES = {
  schedule: {
    label: "Nomenclature des portes",
    hint: "Repère, nombre de vantaux et ensemble de quincaillerie. Une colonne de quantité est contrôlée si elle existe.",
    order: "repère, vantaux, ensemble, quantité",
  },
  hardware: {
    label: "Ensembles de quincaillerie",
    hint: "Ensemble, article, quantité par ouverture et quantité par vantail.",
    order: "ensemble, article, par ouverture, par vantail",
  },
} as const;
const KINDS = ["schedule", "hardware"] as const;
/** Lines named in an error before the count of the others. */
const SHOWN_ISSUES = 3;
const LISTED_ISSUES = 100;

type ImportNote =
  | { file: string; refusal: string; issues: DoorTableIssue[] }
  | { file: string; sheet: string | null; kept: number; headerRow: number | null; issues: DoorTableIssue[] };
type Opening = { reference: string; tag: string };
type Outcome = { error: string } | { result: DoorScheduleReconciliation; openingsByMark: Opening[]; hasHardware: boolean };
/** A click asks for the reconciliation; an import offers it as soon as the door schedule is there. */
type Request = "click" | "import" | null;

function issuesText(table: string, issues: readonly DoorTableIssue[]) {
  const named = issues.slice(0, SHOWN_ISSUES).map((issue) => `${table}, ligne ${issue.row} · ${issue.message}`);
  const others = issues.length - named.length;
  return named.join(" ; ") + (others > 0 ? ` ; et ${others} autre(s) ligne(s) à corriger.` : ".");
}

function reconcileTexts(tags: string, marks: readonly string[], references: readonly string[] | undefined,
  schedule: string, sets: string, request: Exclude<Request, null>): Outcome | null {
  if (!schedule.trim()) return request === "import" ? null : { error: "Importez ou saisissez la nomenclature des portes." };
  const scheduleCells = doorTableMatrix(schedule);
  if ("refusal" in scheduleCells) return { error: `Nomenclature · ${scheduleCells.refusal}` };
  const doors = readDoorScheduleRows(scheduleCells.matrix);
  if (doors.issues.length) return { error: issuesText("Nomenclature", doors.issues) };
  const setCells = doorTableMatrix(sets);
  if ("refusal" in setCells) return { error: `Ensembles · ${setCells.refusal}` };
  const hardware = readHardwareSetRows(setCells.matrix);
  if (hardware.issues.length) return { error: issuesText("Ensembles", hardware.issues) };
  const openings = tags.split(/\r?\n/).map((tag) => tag.trim()).filter(Boolean);
  if (openings.length !== marks.length) return { error: "Chaque ouverture vérifiée attend exactement un repère de nomenclature." };
  if (!openings.length) return { error: "Identifiez les ouvertures dessinées." };
  const openingsByMark = openings.map((tag, i) => ({ reference: references?.[i] ?? String(i + 1), tag }));
  return {
    result: reconcileDoorSchedule(openingsByMark, doors.entries, hardware.entries),
    openingsByMark,
    hasHardware: hardware.entries.length > 0,
  };
}

export function DoorScheduleReview({
  marks,
  references,
  source,
}: {
  marks: string[];
  references?: string[];
  source: string;
}) {
  const id = useId();
  const [schedule, setSchedule] = useState(""),
    [sets, setSets] = useState(""),
    [tags, setTags] = useState(() => marks.join("\n")),
    [request, setRequest] = useState<Request>(null),
    [notes, setNotes] = useState<Partial<Record<DoorTableKind, ImportNote>>>({}),
    [reading, setReading] = useState<Partial<Record<DoorTableKind, boolean>>>({});
  // The last file picked for each table: a slower read of an earlier file never replaces it.
  const reads = useRef({ schedule: 0, hardware: 0 });
  const outcome = useMemo(
    () => (request ? reconcileTexts(tags, marks, references, schedule, sets, request) : null),
    [request, tags, marks, references, schedule, sets],
  );
  function update(set: (value: string) => void, value: string) {
    set(value);
    setRequest(null);
  }
  async function importFile(kind: DoorTableKind, file: File) {
    const token = ++reads.current[kind];
    setReading((current) => ({ ...current, [kind]: true }));
    const read = await readDoorTableFile(file, kind).catch(() => ({ refusal: "Le fichier n’a pas pu être lu." }));
    if (token !== reads.current[kind]) return;
    setReading((current) => ({ ...current, [kind]: false }));
    if ("refusal" in read || !read.reading.entries.length) {
      const note = "refusal" in read ? { file: file.name, refusal: read.refusal, issues: [] }
        : { file: file.name, refusal: "Aucune ligne exploitable dans ce tableau.", issues: read.reading.issues };
      setNotes((current) => ({ ...current, [kind]: note }));
      return;
    }
    (kind === "schedule" ? setSchedule : setSets)(doorTableText(read));
    setNotes((current) => ({
      ...current,
      [kind]: { file: file.name, sheet: read.sheet, kept: read.reading.entries.length, headerRow: read.reading.headerRow,
        issues: read.reading.issues },
    }));
    setRequest("import");
  }
  return (
    <section className="space-y-3" aria-label="Portes et quincaillerie">
      <label className="block">
        Repère de chaque ouverture dessinée · un par ligne
        <Textarea value={tags} onChange={(e) => update(setTags, e.target.value)} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        {KINDS.map((kind) => (
          <Field key={kind}>
            <FieldLabel htmlFor={`${id}-${kind}`}>{TABLES[kind].label} (CSV ou Excel)</FieldLabel>
            <Input
              id={`${id}-${kind}`}
              type="file"
              accept={DOOR_TABLE_FILE_ACCEPT}
              aria-describedby={`${id}-${kind}-hint`}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void importFile(kind, file);
              }}
            />
            <FieldDescription id={`${id}-${kind}-hint`}>{TABLES[kind].hint}</FieldDescription>
            {reading[kind] && <p role="status">Lecture du fichier…</p>}
            {notes[kind] && <ImportSummary note={notes[kind]} order={TABLES[kind].order} />}
          </Field>
        ))}
      </div>
      <details>
        <summary>Saisir ou coller les tableaux à la main</summary>
        <div className="space-y-2 pt-2">
          <label className="block">
            Nomenclature · repère, nombre de vantaux, ensemble, quantité facultative
            <Textarea
              placeholder="P01;2;Q1"
              value={schedule}
              onChange={(e) => update(setSchedule, e.target.value)}
            />
          </label>
          <label className="block">
            Ensembles · code, article, quantité par ouverture, quantité par vantail
            <Textarea placeholder="Q1;Paumelle;0;3" value={sets} onChange={(e) => update(setSets, e.target.value)} />
          </label>
        </div>
      </details>
      <Button size="sm" onClick={() => setRequest("click")}>
        Rapprocher portes et quincaillerie
      </Button>
      {outcome &&
        ("error" in outcome ? (
          <p role="alert">{outcome.error}</p>
        ) : (
          <Reconciliation {...outcome} source={source} />
        ))}
    </section>
  );
}

function ImportSummary({ note, order }: { note: ImportNote; order: string }) {
  if ("refusal" in note) {
    return (
      <div role="alert" className="space-y-1 text-sm">
        <p className="break-words">
          {note.file} · {note.refusal}
        </p>
        <IssueList issues={note.issues} />
      </div>
    );
  }
  return (
    <div className="space-y-1 text-sm">
      <p className="break-words">
        {note.file}
        {note.sheet ? ` · feuille « ${note.sheet} »` : ""} · {note.kept} ligne(s) retenue(s)
      </p>
      {note.headerRow === null && <p>Aucun en-tête reconnu : colonnes lues dans l’ordre {order}.</p>}
      <IssueList issues={note.issues} />
    </div>
  );
}

function IssueList({ issues }: { issues: readonly DoorTableIssue[] }) {
  if (!issues.length) return null;
  return (
    <details className="rounded-control bg-warning-subtle px-2 py-1">
      <summary>{issues.length} ligne(s) écartée(s)</summary>
      <ul>
        {issues.slice(0, LISTED_ISSUES).map((issue) => (
          <li key={issue.row}>
            Ligne {issue.row} · {issue.message}
          </li>
        ))}
        {issues.length > LISTED_ISSUES && <li>et {issues.length - LISTED_ISSUES} autre(s)</li>}
      </ul>
    </details>
  );
}

function GapList({ title, lines, describe }: { title: string; lines: DoorMarkLine[]; describe: (line: DoorMarkLine) => string }) {
  if (!lines.length) return null;
  return (
    <li className="rounded-control bg-warning-subtle px-2 py-1">
      <span className="font-medium">
        {title} ({lines.length})
      </span>
      <ul className="list-disc pl-5">
        {lines.map((line) => (
          <li key={line.mark}>{describe(line)}</li>
        ))}
      </ul>
    </li>
  );
}

function Reconciliation({ result, openingsByMark, hasHardware, source }: {
  result: DoorScheduleReconciliation;
  openingsByMark: Opening[];
  hasHardware: boolean;
  source: string;
}) {
  const gaps = result.missingFromSchedule.length + result.missingFromPlan.length + result.inconsistencies.length;
  return (
    <div className="space-y-3">
      <p>
        {result.openings} ouverture(s) · {result.leaves} vantail(aux) identifiés
      </p>
      {result.matched < result.openings && (
        <p>
          {result.matched} ouverture(s) sur {result.openings} rapprochée(s) : la quincaillerie des autres n’est pas
          comptée.
          {result.matched === 0 && " Vérifiez les repères des ouvertures dessinées."}
        </p>
      )}
      {gaps === 0 ? (
        <p>Aucun écart : chaque repère du plan figure dans la nomenclature, et inversement.</p>
      ) : (
        <ul aria-label="Écarts entre le plan et la nomenclature" className="space-y-2">
          <GapList
            title="Sur le plan, absents de la nomenclature"
            lines={result.missingFromSchedule}
            describe={(line) => (line.plan > 1 ? `${line.mark} · ${line.plan} ouvertures` : line.mark)}
          />
          <GapList
            title="En nomenclature, non repérés sur le plan"
            lines={result.missingFromPlan}
            describe={(line) => (line.scheduled ? `${line.mark} · ${line.scheduled} en nomenclature` : line.mark)}
          />
          <GapList
            title="Incohérences de vantaux, d’ensembles ou de quantités"
            lines={result.inconsistencies}
            describe={(line) => `${line.mark} · ${line.issues.join(" · ")}`}
          />
        </ul>
      )}
      {result.parts.length ? (
        <ul aria-label="Quincaillerie comptée">
          {result.parts.map((p) => (
            <li key={p.part}>
              {p.part} · {p.quantity}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {hasHardware ? "Aucun article de quincaillerie compté." : "Importez les ensembles pour compter la quincaillerie."}
        </p>
      )}
      <details>
        <summary>Détail par repère ({result.marks.length})</summary>
        <RegisterTableScroll label="Rapprochement par repère" className="max-h-80 overflow-y-auto">
          <table className="data-table min-w-max">
            <thead>
              <tr>
                <th scope="col">Repère</th>
                <th scope="col">Sur le plan</th>
                <th scope="col">En nomenclature</th>
                <th scope="col">Vantaux</th>
                <th scope="col">Ensemble</th>
                <th scope="col">Écart</th>
              </tr>
            </thead>
            <tbody>
              {result.marks.map((line) => (
                <tr key={line.mark}>
                  <th scope="row">{line.mark}</th>
                  <td className="text-right tabular-nums">{line.plan}</td>
                  <td className="text-right tabular-nums">{line.scheduled ?? ""}</td>
                  <td className="text-right tabular-nums">{line.leaves ?? ""}</td>
                  <td>{line.hardware ?? ""}</td>
                  <td className={line.issues.length ? "bg-warning-subtle" : undefined}>{line.issues.join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </RegisterTableScroll>
      </details>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            downloadBlob(
              new Blob([doorReconciliationCsv(result, source)], { type: "text/csv;charset=utf-8" }),
              "portes-rapprochement.csv",
            )
          }
        >
          Télécharger le bilan (CSV)
        </Button>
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
                      data: { ...result, openingsByMark },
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
      </div>
    </div>
  );
}
