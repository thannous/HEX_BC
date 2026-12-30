"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { Textarea } from "@/components/ui/textarea";
import { downloadBlob } from "@/lib/browser-download";
import {
  DOOR_TABLE_FILE_ACCEPT, DOOR_TABLE_MAX_ROWS, doorReconciliationCsv, doorTableIssuePlace, doorTableMatrix, doorTableText,
  readDoorScheduleRows, readHardwareSetRows, reconcileDoorSchedule, type DoorMarkLine,
  type DoorScheduleReconciliation, type DoorTableFile, type DoorTableIssue, type DoorTableKind, type DoorTableSelection, type DoorTableSheetChoice,
} from "@/lib/takeoff/door-schedule-import";
import { readDoorTableInWorker } from "@/lib/takeoff/door-table-file-client";
import { DoorTableImportSettings } from "./DoorTableImportSettings";
import { plural } from "@/lib/text/plural";

const TABLES = {
  schedule: {
    label: "Nomenclature des portes",
    hint: "Repère, nombre de vantaux et ensemble de quincaillerie. Une colonne de quantité est contrôlée si elle existe.",
    order: "repère, vantaux, ensemble, quantité",
    name: "Nomenclature",
  },
  hardware: {
    label: "Ensembles de quincaillerie",
    hint: "Ensemble, article, référence facultative, quantité par ouverture et quantité par vantail.",
    order: "ensemble, article, par ouverture, par vantail",
    name: "Ensembles",
  },
} as const;
const KINDS = ["schedule", "hardware"] as const;
const LISTED_ISSUES = 100;
/** Where a line typed or pasted in a field comes from, as the summary names it. */
const TYPED = "saisie à la main";

type ImportNote =
  | { file: string; refusal: string; issues: DoorTableIssue[] }
  | ({ file: string; text: string; dismissed: boolean } & Pick<DoorTableFile, "sources"> & { issues: DoorTableIssue[] });
type ImportSettings = { file: File; key: number; choices: DoorTableSheetChoice[] };
type Opening = { reference: string; tag: string };
type Outcome = { error: string } | { result: DoorScheduleReconciliation; openingsByMark: Opening[]; hasHardware: boolean };
/** A click asks for the reconciliation; an import offers it as soon as the door schedule is there. */
type Request = "click" | "import" | null;

const issueText = (issue: DoorTableIssue) => `${issue.key ? `${issue.key} - ` : ""}${issue.message}`;
/**
 * The lines an import left out stay in the summary, the field edited since or not, until they are taken out of it:
 * typing a line again does not tell which of them it replaces.
 */
const importedIssues = (note: ImportNote | undefined) => (note && "text" in note && !note.dismissed ? note.issues : []);

function reconcileTexts(tags: string, marks: readonly string[], references: readonly string[] | undefined,
  texts: Record<DoorTableKind, string>, notes: Partial<Record<DoorTableKind, ImportNote>>,
  request: Exclude<Request, null>, busy: boolean): Outcome | null {
  // A summary of the tables as they were before a file is read, or before a file refused, would pass for its own.
  if (busy) return request === "import" ? null : { error: "Patientez : un fichier est en cours de lecture." };
  for (const kind of KINDS) {
    const note = notes[kind];
    if (note && "refusal" in note) {
      return request === "import" ? null : { error: `${TABLES[kind].name} - le fichier « ${note.file} » n'a pas été importé. `
        + "Importez-en un autre ou modifiez le tableau à la main." };
    }
  }
  if (!texts.schedule.trim()) {
    return request === "import" ? null : { error: "Importez ou saisissez la nomenclature des portes." };
  }
  // One heading line more than an import may hold: the field writes it above the lines it imports.
  const scheduleCells = doorTableMatrix(texts.schedule, DOOR_TABLE_MAX_ROWS + 1);
  if ("refusal" in scheduleCells) return { error: `Nomenclature - ${scheduleCells.refusal}` };
  const setCells = doorTableMatrix(texts.hardware, DOOR_TABLE_MAX_ROWS + 1);
  if ("refusal" in setCells) return { error: `Ensembles - ${setCells.refusal}` };
  const openings = tags.split(/\r?\n/).map((tag) => tag.trim()).filter(Boolean);
  if (openings.length !== marks.length) return { error: "Chaque ouverture vérifiée attend exactement un repère de nomenclature." };
  if (!openings.length) return { error: "Identifiez les ouvertures dessinées." };
  const doors = readDoorScheduleRows(scheduleCells.matrix, 1, undefined, TYPED);
  const hardware = readHardwareSetRows(setCells.matrix, 1, undefined, TYPED);
  const openingsByMark = openings.map((tag, i) => ({ reference: references?.[i] ?? String(i + 1), tag }));
  return {
    result: reconcileDoorSchedule(openingsByMark, doors.entries, hardware.entries, {
      schedule: [...importedIssues(notes.schedule), ...doors.issues],
      hardware: [...importedIssues(notes.hardware), ...hardware.issues],
    }),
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
    [settingsErrors, setSettingsErrors] = useState<Partial<Record<DoorTableKind, string>>>({}),
    [settings, setSettings] = useState<Partial<Record<DoorTableKind, ImportSettings>>>({}),
    [reading, setReading] = useState<Partial<Record<DoorTableKind, boolean>>>({});
  // The last file picked for each table: a slower read of an earlier file, or one overtaken by typing, is dropped.
  const fileVersion = useRef(0);
  const reads = useRef<Partial<Record<DoorTableKind, AbortController>>>({});
  useEffect(() => {
    const active = reads.current;
    return () => KINDS.forEach((kind) => active[kind]?.abort());
  }, []);
  const texts = useMemo(() => ({ schedule, hardware: sets }), [schedule, sets]);
  const setText = { schedule: setSchedule, hardware: setSets };
  const busy = KINDS.some((kind) => reading[kind]);
  const outcome = useMemo(
    () => (request ? reconcileTexts(tags, marks, references, texts, notes, request, busy) : null),
    [request, tags, marks, references, texts, notes, busy],
  );
  function edit(kind: DoorTableKind | "tags", value: string) {
    if (kind === "tags") setTags(value);
    else {
      setText[kind](value);
      reads.current[kind]?.abort();
      setSettingsErrors((current) => ({ ...current, [kind]: undefined }));
      setSettings((current) => ({ ...current, [kind]: undefined }));
      setReading((current) => ({ ...current, [kind]: false }));
      // Typing the table instead answers a refused file.
      setNotes((current) => {
        const note = current[kind];
        if (!note || !("refusal" in note)) return current;
        const rest = { ...current };
        delete rest[kind];
        return rest;
      });
    }
    setRequest(null);
  }
  function dismiss(kind: DoorTableKind) {
    setNotes((current) => {
      const note = current[kind];
      return note && "text" in note ? { ...current, [kind]: { ...note, dismissed: true } } : current;
    });
  }
  async function importFile(kind: DoorTableKind, file: File, selection?: DoorTableSelection[]) {
    reads.current[kind]?.abort();
    const controller = new AbortController();
    reads.current[kind] = controller;
    const version = ++fileVersion.current;
    setSettingsErrors((current) => ({ ...current, [kind]: undefined }));
    if (!selection) setSettings((current) => ({ ...current, [kind]: undefined }));
    setReading((current) => ({ ...current, [kind]: true }));
    setRequest(null);
    const read = await readDoorTableInWorker({ file, kind, selection }, controller.signal)
      .catch(() => ({ refusal: "Le fichier n'a pas pu être lu. Réessayez ou collez le tableau à la main." }) as const);
    if (controller.signal.aborted) return;
    delete reads.current[kind];
    if (!selection && "choices" in read && read.choices?.length) {
      const choices = read.choices;
      setSettings((current) => ({ ...current, [kind]: { file, key: version, choices } }));
    }
    setReading((current) => ({ ...current, [kind]: false }));
    if ("refusal" in read || !read.reading.entries.length) {
      const note = "refusal" in read ? { file: file.name, refusal: read.refusal, issues: [] }
        : { file: file.name, refusal: "Aucune ligne exploitable dans ce tableau.", issues: read.reading.issues };
      if (selection) {
        setSettingsErrors((current) => ({ ...current, [kind]: note.refusal }));
        setRequest("import");
        return;
      }
      setNotes((current) => ({ ...current, [kind]: note }));
      return;
    }
    const text = doorTableText(read);
    setText[kind](text);
    setNotes((current) => ({
      ...current,
      [kind]: { file: file.name, text, sources: read.sources, issues: read.reading.issues, dismissed: false },
    }));
    setRequest("import");
  }
  return (
    <section className="space-y-4" aria-label="Portes et quincaillerie">
      <label className="block">
        Repère de chaque ouverture dessinée - un par ligne
        <Textarea value={tags} onChange={(e) => edit("tags", e.target.value)} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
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
            {settings[kind] && (
              <DoorTableImportSettings key={settings[kind].key} kind={kind} choices={settings[kind].choices}
                busy={Boolean(reading[kind])}
                onApply={(selection) => void importFile(kind, settings[kind]!.file, selection)} />
            )}
            {settingsErrors[kind] && <p role="alert">{settingsErrors[kind]} Les choix n&apos;ont pas été appliqués.</p>}
            {notes[kind] && (
              <ImportSummary note={notes[kind]} order={TABLES[kind].order} text={texts[kind]} onDismiss={() => dismiss(kind)} />
            )}
          </Field>
        ))}
      </div>
      <details>
        <summary>Saisir ou coller les tableaux à la main</summary>
        <div className="space-y-2 pt-2">
          <label className="block">
            Nomenclature - repère, nombre de vantaux, ensemble, quantité facultative
            <Textarea placeholder="P01;2;Q1" value={schedule} onChange={(e) => edit("schedule", e.target.value)} />
          </label>
          <label className="block">
            Ensembles - code, article, quantité par ouverture, quantité par vantail
            <Textarea placeholder="Q1;Paumelle;0;3" value={sets} onChange={(e) => edit("hardware", e.target.value)} />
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

function ImportSummary({ note, order, text, onDismiss }: {
  note: ImportNote;
  order: string;
  text: string;
  onDismiss: () => void;
}) {
  if (!("text" in note)) {
    return (
      <div role="alert" className="space-y-1 text-sm">
        <p className="break-words">
          {note.file} - {note.refusal}
        </p>
        <IssueList issues={note.issues} />
      </div>
    );
  }
  return (
    <div className="space-y-1 text-sm">
      <p className="break-words">{note.file}</p>
      <ul>
        {note.sources.map((read) => (
          <li key={read.sheet ?? ""} className="break-words">
            {read.sheet ? `Feuille « ${read.sheet} » - ` : ""}
            {plural(read.lines, "ligne retenue", "lignes retenues")} -{" "}
            {read.columns.length
              ? `colonnes lues : ${read.columns.join(", ")}`
              : `aucun en-tête reconnu, colonnes lues dans l'ordre ${order}`}
          </li>
        ))}
      </ul>
      <IssueList issues={note.issues} />
      {note.text !== text && <p>Modifié à la main depuis l&apos;import : le bilan suit le texte saisi.</p>}
      {note.issues.length > 0 &&
        (note.dismissed ? (
          <p>Éléments écartés retirés du bilan.</p>
        ) : (
          <Button size="sm" variant="outline" onClick={onDismiss}>
            Retirer du bilan les éléments écartés
          </Button>
        ))}
    </div>
  );
}

function IssueList({ issues }: { issues: readonly DoorTableIssue[] }) {
  if (!issues.length) return null;
  // A sheet left out whole is row 0.
  const sheets = issues.filter((issue) => issue.row === 0).length;
  const lines = issues.length - sheets;
  return (
    <details className="rounded-control bg-warning-subtle px-2 py-1">
      <summary>
        {[lines && plural(lines, "ligne écartée", "lignes écartées"), sheets && plural(sheets, "feuille non lue", "feuilles non lues")].filter(Boolean).join(" - ")}
      </summary>
      <ul>
        {issues.slice(0, LISTED_ISSUES).map((issue) => (
          <li key={`${issue.where}/${issue.row}`}>
            {doorTableIssuePlace(issue)} - {issueText(issue)}
          </li>
        ))}
        {issues.length > LISTED_ISSUES && <li>et {issues.length - LISTED_ISSUES} autre(s)</li>}
      </ul>
    </details>
  );
}

function GapList({ title, items }: { title: string; items: { key: string; text: string }[] }) {
  if (!items.length) return null;
  return (
    <li className="rounded-control bg-warning-subtle px-2 py-1">
      <span className="font-medium">
        {title} ({items.length})
      </span>
      <ul className="list-disc pl-4">
        {items.map((item) => (
          <li key={item.key}>{item.text}</li>
        ))}
      </ul>
    </li>
  );
}

const markItems = (lines: DoorMarkLine[], text: (line: DoorMarkLine) => string) =>
  lines.map((line) => ({ key: line.mark, text: text(line) }));

function Reconciliation({ result, openingsByMark, hasHardware, source }: {
  result: DoorScheduleReconciliation;
  openingsByMark: Opening[];
  hasHardware: boolean;
  source: string;
}) {
  const lost = [
    ...result.rejected.schedule.map((issue) => ({ table: TABLES.schedule.name, issue })),
    ...result.rejected.hardware.map((issue) => ({ table: TABLES.hardware.name, issue })),
  ];
  const gaps = result.missingFromSchedule.length + result.missingFromPlan.length + result.inconsistencies.length + lost.length;
  return (
    <div className="space-y-4">
      <p>
        {plural(result.openings, "ouverture")} - {plural(result.leaves, "vantail", "vantaux")}
      </p>
      {result.matched < result.openings && (
        <p>
          {plural(result.matched, "ouverture rapprochée", "ouvertures rapprochées")} sur {result.openings} : la quincaillerie des autres
          n&apos;est pas comptée.
          {result.matched === 0 && " Vérifiez les repères des ouvertures dessinées."}
        </p>
      )}
      {gaps === 0 ? (
        <p>Aucun écart : chaque repère du plan figure dans la nomenclature, et inversement.</p>
      ) : (
        <ul aria-label="Écarts entre le plan et la nomenclature" className="space-y-2">
          <GapList
            title="Sur le plan, absents de la nomenclature"
            items={markItems(result.missingFromSchedule, (line) =>
              line.plan > 1 ? `${line.mark} - ${line.plan} ouvertures` : line.mark)}
          />
          <GapList
            title="En nomenclature, non repérés sur le plan"
            items={markItems(result.missingFromPlan, (line) => [line.mark, ...line.issues.slice(1)].join(" - ")
              + (line.scheduled ? ` - ${line.scheduled} en nomenclature` : ""))}
          />
          <GapList
            title="Incohérences de vantaux, d'ensembles ou de quantités"
            items={markItems(result.inconsistencies, (line) => `${line.mark} - ${line.issues.join(" - ")}`)}
          />
          <GapList
            title="Lignes écartées des tableaux : les quantités peuvent être incomplètes"
            items={lost.map(({ table, issue }) => ({
              key: `${table}/${issue.where}/${issue.row}`,
              text: `${table} - ${doorTableIssuePlace(issue)} - ${issueText(issue)}`,
            }))}
          />
        </ul>
      )}
      {result.parts.length ? (
        <ul aria-label="Quincaillerie comptée">
          {result.parts.map((p) => (
            <li key={`${p.reference}/${p.part}`}>
              {p.part}
              {p.reference && p.reference !== p.part ? ` (réf. ${p.reference})` : ""} - {p.quantity}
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
                  <td className={line.issues.length ? "bg-warning-subtle" : undefined}>{line.issues.join(" - ")}</td>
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
