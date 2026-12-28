"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import { readAffaireDossier } from "@/components/affaires/useAffaireDossier";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { Textarea } from "@/components/ui/textarea";
import { addFileToDossier } from "@/lib/affaires/intake-upload-client";
import {
  QUANTITY_SCALE, bimSurveyEntryNote, bimSurveySearchText, bimSurveyUnitFromHeading, daluxSurveyUrl, makeBimSurveyCsv,
  readBimSurveySheet, readBimSurveyValue, totalBimSurvey, type BimSurveyColumns,
} from "@/lib/takeoff/bim-survey";
import { itemTemplateSheetIncomplete, readItemTemplateFile, type ItemTemplateFileContent } from "@/lib/takeoff/item-template-file-read";
import { formatEntryQuantity } from "@/lib/takeoff/item-table-labels";
import { isSurveyedModel } from "@/lib/takeoff/model-survey";
import { DossierModelSurvey, type DossierModel } from "./DossierModelSurvey";

const ROWS_PER_PAGE = 30;
const MODEL_QUANTITY = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const ACCEPT = ".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv";
type Sheets = Extract<ItemTemplateFileContent, { kind: "sheets" }>;
type Loaded = { fileName: string; content: Sheets; sheetIndex: number; headingRow?: number };
export type BimSurveyEntry = { quantity: number; unit: string; note: string };

export function BimSurveyImport({ projectId, posteLabel, expectedUnit, titleId, surveyOnly, onBack, onBusyChange, onImport }: {
  projectId: string;
  posteLabel: string;
  expectedUnit: string | null;
  titleId: string;
  surveyOnly: boolean;
  onBack: () => void;
  onBusyChange: (busy: boolean) => void;
  onImport: (entry: BimSurveyEntry) => void;
}) {
  const { text: uiText } = useUiLanguage();
  const id = useId();
  const [pasted, setPasted] = useState("");
  const [view, setView] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [models, setModels] = useState<DossierModel[]>([]);
  const [modelId, setModelId] = useState("");
  const [quantity, setQuantity] = useState(-1);
  const [unit, setUnit] = useState(-1);
  const [fixedUnit, setFixedUnit] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [page, setPage] = useState(0);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const readId = useRef(0);
  const savingRef = useRef(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; readId.current += 1; };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    // Without the dossier's list, a file of the computer can still be read.
    readAffaireDossier(projectId, false, false, abort.signal).then(({ workspace }) => {
      if (!abort.signal.aborted) setModels(workspace.documents.filter((document) =>
        document.uploadStatus === "uploaded" && !document.isBeingDeleted && isSurveyedModel(document.fileName)));
    }).catch(() => {});
    return () => abort.abort();
  }, [projectId]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);

  const model = models.find(({ documentId }) => documentId === modelId);
  const sheet = useMemo(() => loaded?.content.read(loaded.sheetIndex), [loaded]);
  const headingRow = loaded?.headingRow;
  const data = useMemo(() => sheet ? readBimSurveySheet(sheet, expectedUnit, headingRow) : null, [sheet, expectedUnit, headingRow]);
  const columns: BimSurveyColumns = { quantity, unit, fixedUnit, label: data?.label ?? -1 };
  const terms = bimSurveySearchText(search).split(" ").filter(Boolean);
  const filtered = data?.rows.filter(row => {
    if (terms.length === 0) return true;
    const searchable = bimSurveySearchText(row.cells.join(" "));
    return terms.every(term => searchable.includes(term));
  }) ?? [];
  // What is chosen stays chosen while another search goes on.
  const picked = (data?.rows ?? []).filter(row => selected.has(row.number));
  const total = totalBimSurvey(picked, columns, expectedUnit);
  const valid = filtered.filter(row => readBimSurveyValue(row, columns));
  const incomplete = sheet ? itemTemplateSheetIncomplete(sheet) : false;
  const canSelect = quantity >= 0 && (unit >= 0 || fixedUnit.trim() !== "") && !incomplete;
  const message = (reason: NonNullable<typeof total.error>) => {
    switch (reason) {
      case "unit": return uiText("Choisissez des lignes dont l'unité est compatible avec le poste.");
      case "duplicate": return uiText("Un même objet figure plusieurs fois dans la sélection.");
      case "total": return uiText("Le total dépasse la quantité autorisée.");
      case "row": return uiText("Vérifiez la quantité et l'unité des lignes sélectionnées.");
      case "empty": return uiText("Sélectionnez les lignes à reprendre.");
    }
  };

  function resetSelection() {
    setPage(0);
    setSelected(new Set());
    setError("");
  }

  function chooseSheet(content: Sheets, fileName: string, sheetIndex: number, headingRow?: number) {
    const data = readBimSurveySheet(content.read(sheetIndex), expectedUnit, headingRow);
    setLoaded({ fileName, content, sheetIndex, headingRow });
    setQuantity(data.quantity);
    setUnit(data.unit);
    setFixedUnit(bimSurveyUnitFromHeading(data.headings[data.quantity] ?? ""));
    setSearch("");
    resetSelection();
  }

  async function load(file: Pick<File, "name" | "size" | "arrayBuffer">, sourceName = file.name) {
    const ticket = ++readId.current;
    setReading(true);
    setLoaded(null);
    setError("");
    try {
      if (!/\.(?:xlsx|csv)$/i.test(file.name)) {
        setError(uiText("Choisissez un fichier Excel (.xlsx) ou CSV."));
        return;
      }
      const content = await readItemTemplateFile(file, uiText);
      if (ticket !== readId.current) return;
      if ("refusal" in content) setError(content.refusal);
      else if (content.kind === "sheets") chooseSheet(content, sourceName, content.selected);
    } catch {
      if (ticket === readId.current) setError(uiText("Impossible de lire le fichier."));
    } finally {
      if (ticket === readId.current) setReading(false);
    }
  }

  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  const modelName = model?.fileName ?? "";
  const loadModel = useCallback((csv: string | null) => {
    if (csv === null) {
      readId.current += 1;
      setReading(false);
      setLoaded(null);
      return;
    }
    const bytes = new TextEncoder().encode(csv);
    void loadRef.current({ name: "relevé.csv", size: bytes.byteLength, arrayBuffer: async () => bytes.buffer }, modelName);
  }, [modelName]);

  async function include(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !sheet || !loaded || reading || savingRef.current || incomplete) return;
    if (total.error) { setError(message(total.error)); return; }
    const sourceUrl = view.trim() ? daluxSurveyUrl(view) : null;
    if (view.trim() && !sourceUrl) { setError(uiText("Indiquez un lien HTTPS vers Dalux.")); return; }
    const csv = makeBimSurveyCsv({ source: loaded.fileName, sheet: sheet.name, heading: data.headings[quantity] ?? "",
      headings: data.headings, rows: picked, columns, view: sourceUrl });
    const source = new File([csv], "Relevé BIM.csv", { type: "text/csv" });
    savingRef.current = true;
    setSaving(true);
    onBusyChange(true);
    setError("");
    try {
      const result = await addFileToDossier(projectId, source, { bimSurvey: true });
      if (!mounted.current) return;
      if (!result.ok) { setError(uiText(result.message)); return; }
      const note = bimSurveyEntryNote(result.documentId);
      if (!note) { setError(uiText("Impossible de retrouver le relevé dans le dossier.")); return; }
      onImport({ quantity: total.quantity, unit: total.unit, note });
    } catch {
      if (mounted.current) setError(uiText("Impossible de joindre le relevé au dossier."));
    } finally {
      savingRef.current = false;
      onBusyChange(false);
      if (mounted.current) setSaving(false);
    }
  }

  const heading = (index: number) => data?.headings[index] || uiFill(uiText("Colonne {number}"), { number: index + 1 });
  // A plan has no network for its objects: a column empty from top to bottom is left out, as is the unit all its lines share.
  const columnTitle = (index: number) => model && index === quantity && expectedUnit ? `${heading(index)} (${expectedUnit})` : heading(index);
  const toggle = (number: number) => {
    const next = new Set(selected);
    if (!next.delete(number)) next.add(number);
    setSelected(next);
    setError("");
  };
  const shownColumns = (data?.headings ?? []).flatMap((_, index) => !model || (data!.rows.some(row => row.cells[index]?.trim()) && !(index === unit && expectedUnit)) ? [index] : []);
  const pages = Math.ceil(filtered.length / ROWS_PER_PAGE);
  return (
    <form aria-labelledby={titleId} className="min-w-0 space-y-4" onSubmit={event => void include(event)}>
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        <legend className="sr-only">Relevé BIM</legend>
        {models.length > 0 && <Field>
          <FieldLabel htmlFor={`${id}-model`}>Source</FieldLabel>
          <NativeSelect id={`${id}-model`} name="model" value={modelId} onChange={event => {
            loadModel(null);
            setError("");
            setView("");
            setModelId(event.target.value);
          }}>
            <option value="">Fichier Excel ou CSV</option>
            <optgroup label={uiText("Plans et maquettes du dossier")}>
              {models.map(({ documentId, fileName }) => <option key={documentId} value={documentId}>{fileName}</option>)}
            </optgroup>
          </NativeSelect>
        </Field>}
        {model && <DossierModelSurvey key={modelId} projectId={projectId} document={model} poste={{ label: posteLabel, unit: expectedUnit }} onSheet={loadModel} />}
        {!model && <Field>
          <FieldLabel htmlFor={`${id}-file`}>Fichier Excel ou CSV</FieldLabel>
          <Input id={`${id}-file`} name="file" type="file" accept={ACCEPT} autoFocus onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void load(file);
          }} />
        </Field>}
        {!model && !loaded && <Field>
          <FieldLabel htmlFor={`${id}-paste`}>Coller les cellules du tableur</FieldLabel>
          <Textarea id={`${id}-paste`} name="table" rows={3} value={pasted} onChange={event => setPasted(event.target.value)} />
          <Button type="button" size="sm" variant="outline" disabled={!pasted.trim() || reading} onClick={() => {
            const bytes = new TextEncoder().encode(pasted);
            void load({ name: "Relevé BIM.csv", size: bytes.byteLength, arrayBuffer: async () => bytes.buffer });
          }}>Lire les cellules</Button>
        </Field>}
        {reading && !model && <p role="status">Lecture du fichier…</p>}
        {loaded && data && sheet && <>
          {loaded.content.names.length > 1 && <Field>
            <FieldLabel htmlFor={`${id}-sheet`}>Feuille</FieldLabel>
            <NativeSelect id={`${id}-sheet`} name="sheet" value={loaded.sheetIndex} onChange={event =>
              chooseSheet(loaded.content, loaded.fileName, Number(event.target.value))}>
              {loaded.content.names.map((name, index) => <option key={name} value={index}>{name}</option>)}
            </NativeSelect>
          </Field>}
          {!model && <p className="break-words text-muted-foreground">{loaded.fileName}</p>}
          {loaded.content.omitted > 0 && <p>{uiFill(uiText("{count} feuilles supplémentaires. Scindez le classeur pour les lire."), { count: loaded.content.omitted })}</p>}
          {incomplete && <p role="alert">La feuille est trop grande pour être lue en entier. Scindez-la avant de continuer.</p>}
          {!model && <><div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-header`}>Ligne d&apos;en-tête</FieldLabel>
              <NativeSelect id={`${id}-header`} name="headingRow" value={data.headerIndex} onChange={event =>
                chooseSheet(loaded.content, loaded.fileName, loaded.sheetIndex, Number(event.target.value))}>
                {sheet.matrix.slice(0, 30).map((cells, index) => cells.some(cell => cell.trim()) && <option key={index} value={index}>
                  {sheet.firstRow + index} - {cells.filter(cell => cell.trim()).join(" - ").slice(0, 80)}
                </option>)}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-quantity`}>Colonne de quantité</FieldLabel>
              <NativeSelect id={`${id}-quantity`} name="quantityColumn" value={quantity} onChange={event => {
                const index = Number(event.target.value);
                setQuantity(index);
                setFixedUnit(bimSurveyUnitFromHeading(data.headings[index] ?? ""));
                resetSelection();
              }}>
                <option value={-1}>Choisir…</option>
                {data.headings.map((_, index) => <option key={index} value={index} disabled={index === unit}>{heading(index)}</option>)}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-unit`}>Colonne d&apos;unité</FieldLabel>
              <NativeSelect id={`${id}-unit`} name="unitColumn" value={unit} onChange={event => { setUnit(Number(event.target.value)); resetSelection(); }}>
                <option value={-1}>Unité fixe</option>
                {data.headings.map((_, index) => <option key={index} value={index} disabled={index === quantity}>{heading(index)}</option>)}
              </NativeSelect>
            </Field>
            {unit < 0 && <Field>
              <FieldLabel htmlFor={`${id}-fixed`}>Unité du relevé</FieldLabel>
              <Input id={`${id}-fixed`} name="fixedUnit" value={fixedUnit} maxLength={16}
                onChange={event => { setFixedUnit(event.target.value); resetSelection(); }} />
            </Field>}
          </div>
          <Field>
            <FieldLabel htmlFor={`${id}-view`}>Lien vers la vue Dalux (facultatif)</FieldLabel>
            <Input id={`${id}-view`} name="view" value={view} type="url" maxLength={4096} autoComplete="off" spellCheck={false}
              aria-describedby={`${id}-view-help`}
              onChange={event => { setView(event.target.value); setError(""); }} />
            <FieldDescription id={`${id}-view-help`}>Les lecteurs du dossier verront ce lien dans le relevé.</FieldDescription>
          </Field></>}
          <search>
            <Field>
              <FieldLabel htmlFor={`${id}-filter`}>Filtrer les lignes</FieldLabel>
              <Input id={`${id}-filter`} name="filter" type="search" value={search}
                onChange={event => { setSearch(event.target.value); setPage(0); }} />
            </Field>
          </search>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!canSelect || valid.length === 0}
              onClick={() => { setSelected(new Set([...selected, ...valid.map(row => row.number)])); setError(""); }}>Sélectionner les lignes filtrées</Button>
            <Button type="button" size="sm" variant="outline" disabled={!selected.size} onClick={resetSelection}>Vider la sélection</Button>
          </div>
          {canSelect && valid.length < filtered.length && <p className="text-muted-foreground">
            {uiFill(uiText("{count} lignes sans quantité exploitable."), { count: filtered.length - valid.length })}
          </p>}
          {filtered.length ? <RegisterTableScroll label={uiText("Lignes du relevé")} className="max-h-80 overflow-y-auto">
            <table className="register-table min-w-max w-full">
              <thead className="sticky top-0 z-10 bg-surface"><tr>
                <th scope="col">{model ? <span className="sr-only">Choisir</span> : "Ligne"}</th>
                {shownColumns.map(index => <th scope="col" key={index}>{columnTitle(index)}</th>)}
              </tr></thead>
              <tbody>{filtered.slice(page * ROWS_PER_PAGE, (page + 1) * ROWS_PER_PAGE).map(row => {
                const value = canSelect && readBimSurveyValue(row, columns);
                // The checkbox stays the control; the whole row is there for the finger.
                return <tr key={row.number} className={value ? "cursor-pointer" : undefined} onClick={event => {
                  if (value && !saving && !(event.target as Element).closest("label")) toggle(row.number);
                }}>
                  <th scope="row"><label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-2 p-1 font-normal">
                    <input type="checkbox" name="row" className="size-5 accent-primary"
                      aria-label={model ? row.cells.slice(0, quantity).filter(Boolean).join(" - ") : uiFill(uiText("Ligne {number}"), { number: row.number })}
                      checked={selected.has(row.number)} disabled={!value} onChange={() => toggle(row.number)} />
                    {!model && row.number}
                  </label></th>
                  {shownColumns.map(index => <td key={index} className="max-w-64 whitespace-normal break-words">{model && value && index === quantity ? MODEL_QUANTITY.format(value.scaled / QUANTITY_SCALE) : row.cells[index] || "-"}</td>)}
                </tr>;
              })}</tbody>
            </table>
          </RegisterTableScroll> : <p>Aucune ligne à afficher.</p>}
          {pages > 1 && <nav aria-label={uiText("Pages du relevé")} className="flex items-center justify-between gap-2">
            <Button type="button" size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Précédent</Button>
            <span>{page + 1} / {pages}</span>
            <Button type="button" size="sm" variant="outline" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>Suivant</Button>
          </nav>}
        </>}
      </fieldset>
      <div className="sticky -bottom-6 z-10 -mb-6 space-y-2 border-t border-border bg-surface pt-2 pb-6">
        {loaded && data && <p role="status" className="text-sm">
          {uiFill(uiText(picked.length > 1 ? "Sélection - {count} lignes" : "Sélection - {count} ligne"), { count: picked.length })}
          {total.error ? picked.length > 0 && ` - ${message(total.error)}` : ` - ${model ? `${MODEL_QUANTITY.format(total.quantity)} ${total.unit}` : formatEntryQuantity(total.quantity, total.unit)}`}
        </p>}
        {error && <p ref={errorRef} tabIndex={-1} role="alert" className="text-danger">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onBack}>{surveyOnly ? "Annuler" : "Retour à la saisie"}</Button>
          {loaded && !incomplete && <Button type="submit" loading={saving} disabled={saving || reading}>Joindre le relevé et continuer</Button>}
        </DialogFooter>
      </div>
    </form>
  );
}
