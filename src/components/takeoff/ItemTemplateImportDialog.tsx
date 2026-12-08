"use client";

import { FileUp } from "lucide-react";
import { Field as PickerField, FieldLabel as PickerLabel } from "@ui-sdk/react/field";
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input";
import { useId, useMemo, useRef, useState } from "react";

import { UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { controlSurface } from "@/components/ui/input";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { TaskDialogContent, TaskReason, TaskSection } from "@/components/ui/task-dialog";
import { cn } from "@/lib/utils";
import type { ItemTemplateDefinition } from "@/lib/takeoff/item-template";
import {
  assignItemTemplateColumn, guessItemTemplateColumns, ITEM_TEMPLATE_COLUMN_ROLES,
  itemTemplateHeaderRowIndex, type ItemTemplateColumn, type ItemTemplateColumnRole,
} from "@/lib/takeoff/item-template-columns";
import {
  ITEM_TEMPLATE_FILE_ACCEPT, ITEM_TEMPLATE_SHEET_COLUMNS, ITEM_TEMPLATE_SHEET_ROWS, itemTemplateSheetIncomplete, readItemTemplateFile,
  type ItemTemplateFileContent, type ItemTemplateSheet,
} from "@/lib/takeoff/item-template-file-read";
import { readItemTemplateDefinition, readItemTemplateRows, type ItemTemplateImportNote } from "@/lib/takeoff/item-template-import";
import { mergeItemTemplateImport, type ItemTemplateImportMode, type ItemTemplateMergeOptions } from "@/lib/takeoff/item-template-merge";
import { fillPlaceholders, say } from "@/lib/takeoff/item-template-messages";

import { ItemTemplateImportSelect, type ImportChoice } from "./ItemTemplateImportSelect";

const EXAMPLES = 3;
const count = new Intl.NumberFormat("fr-FR");
type SheetsContent = Extract<ItemTemplateFileContent, { kind: "sheets" }>;

const fill = fillPlaceholders;

/** The rows that may hold the headings: the first 30 that are not empty and the one chosen, each named by its cells. */
function headingCandidates(sheet: ItemTemplateSheet, current: number, empty: string) {
  return sheet.matrix.flatMap((cells, index) => {
    if (index >= 30 && index !== current) return [];
    const text = cells.map((cell) => cell.trim()).filter(Boolean).join(" · ");
    if (!text && index !== current) return [];
    const characters = Array.from(text || empty);
    return [{ row: sheet.firstRow + index, text: characters.slice(0, 60).join(""),
      example: characters.slice(0, 120).join("") }];
  });
}

/** What the editor receives: the merged definition, unsaved, and what the import did, already in the member's language. */
export type ItemTemplateImported = { definition: ItemTemplateDefinition; lines: number; file: string; changes: string };

/** What an editor says once a file filled it: what it took, then what the member does next, for each editor. */
export function itemTemplateImportedNotice(imported: ItemTemplateImported, editor: "personal" | "company",
  uiText: (key: string) => string) {
  const many = imported.lines > 1;
  const key = editor === "personal"
    ? many ? uiText("{lines} postes repris de « {file} » ({changes}) : vérifiez-les, puis enregistrez votre gabarit.")
      : uiText("{lines} poste repris de « {file} » ({changes}) : vérifiez-le, puis enregistrez votre gabarit.")
    : many ? uiText("{lines} postes repris de « {file} » ({changes}) : vérifiez-les, puis enregistrez le brouillon. L’aperçu de la publication montre l’écart.")
      : uiText("{lines} poste repris de « {file} » ({changes}) : vérifiez-le, puis enregistrez le brouillon. L’aperçu de la publication montre l’écart.");
  return fill(key, { lines: imported.lines, file: imported.file, changes: imported.changes });
}

type Loaded = { name: string; content: ItemTemplateFileContent };

/** The notes of one kind, listed whole: a row left out is always named, with its spreadsheet row. */
function NoteList({ id, title, notes }: { id: string; title: string; notes: ItemTemplateImportNote[] }) {
  const { text: uiText } = useUiLanguage();
  if (!notes.length) return null;
  return <TaskSection id={id} title={title} count={notes.length}>
    <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
      {notes.map((note, index) => <li key={index} className="break-words">{note.row !== null
        ? fill(uiText("Ligne {row} : {message}"), { row: note.row, message: note.message })
        : fill(uiText("{where} : {message}"), { where: note.where ?? "", message: note.message })}</li>)}
    </ul>
  </TaskSection>;
}

/** Each column of the sheet, what it holds (the member corrects it), and its first values under the headings. */
function ColumnMapping({ columns, examples, onAssign, disabled }: {
  columns: ItemTemplateColumn[];
  examples: string[][];
  onAssign: (index: number, role: ItemTemplateColumnRole | null) => void;
  disabled: boolean;
}) {
  const { text: uiText } = useUiLanguage();
  const roles: Record<ItemTemplateColumnRole, [label: string, description: string, example: string]> = {
    family: [uiText("Famille"), uiText("Groupe auquel rattacher le poste."), uiText("Robinetterie")],
    familyId: [uiText("ID famille"), uiText("Identifiant stable de la famille."), "robinetterie"],
    lineId: [uiText("ID poste"), uiText("Identifiant stable du poste dans le gabarit."), "mitigeur-lavabo"],
    reference: [uiText("Référence"), `${uiText("Code du kit ou de l’article dans la bible de chiffrage")}.`, "K_MitLav_01"],
    label: [uiText("Désignation"), uiText("Nom affiché du poste."), uiText("Mitigeur de lavabo")],
    unit: [uiText("Unité"), uiText("Unité dans laquelle le poste est mesuré."), "u, m, m²"],
    basis: [uiText("Base de mesure"), uiText("Règle utilisée pour compter ou mesurer le poste."), uiText("Longueur suivant axe")],
    network: [uiText("Réseau"), uiText("Réseau auquel appartient le poste."), "EF, ECS, EU"],
    material: [uiText("Matériau"), uiText("Matière de l’élément à mesurer."), "PVC, PEHD"],
    diameter: [uiText("DN"), uiText("Diamètre ou DN permettant de distinguer le poste."), "DN 20, Ø 40 mm"],
    convention: [uiText("Convention"), uiText("Repère graphique ou notation utilisé sur le plan."), uiText("Trait pointillé")],
    scope: [uiText("Périmètre"), uiText("Zone ou partie du projet où chercher le poste."), uiText("Locaux techniques")],
    synonyms: [uiText("Synonymes"), uiText("Autres noms du poste, séparés par des points-virgules."), uiText("Vasque ; lave-mains")],
  };
  const rolesWithHelp = ITEM_TEMPLATE_COLUMN_ROLES.map((value): ImportChoice<ItemTemplateColumnRole> => {
    const [label, description, example] = roles[value];
    return { value, label, help: fill(uiText("{description} Exemple : {example}"), { description, example }) };
  });
  const ignoredHelp = fill(uiText("{description} Exemple : {example}"), {
    description: uiText("Écarte cette colonne du gabarit."), example: `${uiText("Qté")}, ${uiText("PU HT")}`,
  });
  return <RegisterTableScroll label={uiText("Colonnes du fichier")}>
    {/* The choices are read whole: « Contenu » keeps the width of its longest one, the first rows give way and wrap. */}
    <table className="register-table min-w-[36rem]">
      <colgroup>
        <col className="w-36" />
        <col className="w-68" />
        <col />
      </colgroup>
      <thead>
        <tr>
          <th scope="col" data-sticky="start">Colonne du fichier</th>
          <th scope="col">Contenu</th>
          <th scope="col">Premières lignes</th>
        </tr>
      </thead>
      <tbody>
        {columns.map((column) => {
          const heading = column.heading || fill(uiText("Colonne {number}"), { number: column.index + 1 });
          return <tr key={column.index}>
            <th scope="row" data-sticky="start" className="whitespace-normal break-words font-medium">{heading}</th>
            <td>
              <ItemTemplateImportSelect size="sm" label={fill(uiText("Contenu de la colonne {heading}"), { heading })}
                value={column.role ?? ""} disabled={disabled} onChange={(role) => onAssign(column.index, role || null)}
                choices={[{
                  value: "", label: column.priced ? uiText("Ignorée (quantité ou prix)") : uiText("Ignorée"), help: ignoredHelp,
                }, ...rolesWithHelp]} />
            </td>
            <td className="whitespace-normal text-muted-foreground">
              {examples.map((row) => row[column.index] ?? "").filter(Boolean).slice(0, EXAMPLES).join(" · ") || "—"}
            </td>
          </tr>;
        })}
      </tbody>
    </table>
  </RegisterTableScroll>;
}

/**
 * « Importer un fichier » (.xlsx, .csv, or the JSON a template exports): read in the browser, its columns recognised and
 * corrected by the member, then merged into the editor all or none. Nothing is sent: the member reviews the editor and
 * saves it as before.
 */
export function ItemTemplateImportDialog({ definition, merge, onImport, disabled = false }: {
  definition: ItemTemplateDefinition;
  /** How new lines and families are named, and which identifiers a file may not bring back. */
  merge: Omit<ItemTemplateMergeOptions, "mode">;
  onImport: (imported: ItemTemplateImported) => void;
  disabled?: boolean;
}) {
  const ids = useId();
  const { text: uiText } = useUiLanguage();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [refusal, setRefusal] = useState("");
  const [reading, setReading] = useState(false);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [sheet, setSheet] = useState<ItemTemplateSheet | null>(null);
  const [headerRow, setHeaderRow] = useState<number | null>(null);
  const [columns, setColumns] = useState<ItemTemplateColumn[]>([]);
  const [mode, setMode] = useState<ItemTemplateImportMode>("add");
  const [picked, setPicked] = useState<File | null>(null);

  // Each pick (and each reset: cancel, close) starts a new read; a read that finishes after it is dropped, so a file the
  // member gave up on never fills the dialog again.
  const reads = useRef(0);
  const reset = () => {
    reads.current += 1;
    setReading(false);
    setLoaded(null);
    setSheet(null);
    setRefusal("");
    setHeaderRow(null);
    setColumns([]);
    setMode("add");
    setPicked(null);
  };
  // The heading row as a 0-based index of the matrix; shown to the member as the spreadsheet's own row.
  const headerIndex = useMemo(() => {
    if (!sheet) return 0;
    try {
      return itemTemplateHeaderRowIndex(sheet.matrix, headerRow === null ? null : headerRow - sheet.firstRow + 1);
    } catch {
      return itemTemplateHeaderRowIndex(sheet.matrix);
    }
  }, [sheet, headerRow]);
  const chooseLayout = (next: ItemTemplateSheet | null, index: number) => {
    setColumns(next ? guessItemTemplateColumns(next.matrix[index] ?? []) : []);
  };

  const result = useMemo(() => {
    if (!loaded) return null;
    const read = loaded.content.kind === "definition" ? readItemTemplateDefinition(loaded.content.value, uiText)
      : sheet ? readItemTemplateRows(sheet.matrix, columns, headerIndex, (index) => sheet.firstRow + index, uiText) : null;
    if (!read) return null;
    // « Remplacer » would retire the lines of the rows in error, or of rows the reading may not have reached: only
    // « Ajouter » is offered while there are some.
    const incomplete = loaded.content.kind === "sheets" && sheet !== null && itemTemplateSheetIncomplete(sheet);
    const effective = read.errors.length || incomplete ? "add" : mode;
    const merged = read.families.length ? mergeItemTemplateImport(definition, read.families,
      { ...merge, mode: effective, rowErrors: read.errors.length, incompleteRead: incomplete, translate: uiText })
      : { refusal: say(uiText, read.errors.length ? "nothingReadable" : "nothingToTake") };
    return { read, merged, mode: effective, incomplete };
  }, [loaded, sheet, columns, headerIndex, definition, merge, mode, uiText]);

  async function choose(file: File | undefined) {
    reset();
    if (!file) return;
    const read = reads.current;
    setPicked(file);
    setReading(true);
    try {
      const content = await readItemTemplateFile(file, uiText);
      if (read !== reads.current) return;
      if ("refusal" in content) {
        setRefusal(content.refusal);
        return;
      }
      setLoaded({ name: file.name, content });
      if (content.kind === "sheets") {
        setSheetIndex(content.selected);
        setSheet(content.sheet);
        chooseLayout(content.sheet, itemTemplateHeaderRowIndex(content.sheet.matrix));
      }
    } catch {
      if (read === reads.current) setRefusal(uiText("Ce fichier n’a pas pu être lu. Réessayez, ou exportez-le de nouveau."));
    } finally {
      if (read === reads.current) setReading(false);
    }
  }

  const lines = result?.read.families.reduce((sum, family) => sum + family.lines.length, 0) ?? 0;
  const merged = result && !("refusal" in result.merged) ? result.merged : null;
  const priced = columns.filter((column) => column.priced && column.role === null).map((column) => column.heading);
  function confirm() {
    if (!merged || !loaded || !result) return;
    const title = result.read.title && !definition.title.trim() ? result.read.title : definition.title;
    const changes = [
      merged.added && fill(merged.added > 1 ? uiText("{count} ajoutés") : uiText("{count} ajouté"), { count: merged.added }),
      merged.updated && fill(uiText("{count} mis à jour"), { count: merged.updated }),
      merged.removed && fill(merged.removed > 1 ? uiText("{count} retirés") : uiText("{count} retiré"), { count: merged.removed }),
    ].filter(Boolean).join(", ");
    onImport({ definition: { ...merged.definition, title }, lines, file: loaded.name, changes });
    setOpen(false);
    reset();
  }

  const footerNote = reading ? uiText("Lecture du fichier…")
    : !loaded ? uiText("Rien n’est envoyé : les postes lus remplissent l’éditeur, que vous vérifiez puis enregistrez.")
      : result && "refusal" in result.merged ? <TaskReason kind="blocking">{result.merged.refusal}</TaskReason>
        : merged ? <UiText values={{ added: merged.added, updated: merged.updated, removed: merged.removed }} value={merged.added > 1
          ? merged.removed > 1 ? "{added} postes ajoutés, {updated} mis à jour, {removed} postes retirés : rien n’est enregistré avant votre enregistrement."
            : "{added} postes ajoutés, {updated} mis à jour, {removed} poste retiré : rien n’est enregistré avant votre enregistrement."
          : merged.removed > 1 ? "{added} poste ajouté, {updated} mis à jour, {removed} postes retirés : rien n’est enregistré avant votre enregistrement."
            : "{added} poste ajouté, {updated} mis à jour, {removed} poste retiré : rien n’est enregistré avant votre enregistrement."} />
          : null;
  return <Dialog open={open} onOpenChange={(next) => {
    setOpen(next);
    if (!next) reset();
  }}>
    <DialogTrigger render={<Button type="button" variant="outline" size="sm" leftIcon={<FileUp aria-hidden="true" />} disabled={disabled} />}>
      Importer un fichier
    </DialogTrigger>
    <TaskDialogContent title={uiText("Importer un fichier")}
      meta={<DialogDescription className="m-0">Un fichier Excel (.xlsx), CSV ou JSON exporté d’un gabarit.</DialogDescription>}
      bodyLabel={uiText("Fichier à importer")}
      footerNoteId={`${ids}-note`}
      footerNote={footerNote}
      actions={<>
        <Button type="button" variant="ghost" onClick={() => {
          setOpen(false);
          reset();
        }}>Annuler</Button>
        <Button type="button" disabled={!merged || reading} aria-describedby={`${ids}-note`} onClick={confirm}>
          {merged ? <UiText values={{ count: lines }} value={lines > 1 ? "Reprendre {count} postes" : "Reprendre {count} poste"} />
            : "Reprendre les postes"}
        </Button>
      </>}>
      <div className="space-y-6">
        {/* UI SDK's Field: its label names the trigger (with the button's own text) and pressing it opens the picker. */}
        <PickerField className="flex w-full flex-col gap-2">
          <PickerLabel className="w-fit text-sm leading-snug font-medium">Fichier source</PickerLabel>
          {/* The system picker behind a French button: on the iPad, Files, iCloud Drive and its other providers. The
              chosen file's name stays beside the button once it is read. */}
          <FileInput accept={ITEM_TEMPLATE_FILE_ACCEPT.split(",")} disabled={reading} value={picked ? [picked] : []}
            announcement={({ added }) => added[0] ? fill(uiText("Fichier choisi : {name}."), { name: added[0].name }) : null}
            onValueChange={(files) => void choose(files[0])}
            onReject={() => {
              reset();
              setRefusal(uiText("Choisissez un fichier .xlsx, .csv ou .json."));
            }}
            className={cn(controlSurface, "flex min-h-11 w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-2 py-2")}>
            <FileInputTrigger aria-describedby={`${ids}-file-name`}
              render={<Button type="button" variant="outline" className="pointer-coarse:h-11" leftIcon={<FileUp aria-hidden="true" />} />}>
              {picked ? "Choisir un autre fichier" : "Choisir un fichier"}
            </FileInputTrigger>
            <span id={`${ids}-file-name`} className={cn("min-w-0 break-all text-sm", !picked && "text-muted-foreground")}>
              {picked ? picked.name : "Aucun fichier choisi"}
            </span>
          </FileInput>
          {refusal && <p role="alert" className="text-sm text-danger">{refusal}</p>}
        </PickerField>

        {loaded?.content.kind === "sheets" && sheet && <>
          <div className="grid gap-4 sm:grid-cols-2">
            {loaded.content.names.length > 1 && <Field>
              <FieldLabel htmlFor={`${ids}-sheet`}>Feuille</FieldLabel>
              <ItemTemplateImportSelect id={`${ids}-sheet`} value={String(sheetIndex)}
                choices={loaded.content.names.map((name, index) => ({
                  value: String(index), label: name,
                  help: fill(uiText("Lit les postes de cet onglet du classeur. Exemple : {example}"), { example: name }),
                }))} onChange={(value) => {
                  const index = Number(value);
                  const next = (loaded.content as SheetsContent).read(index);
                  setSheetIndex(index);
                  setSheet(next);
                  setHeaderRow(null);
                  chooseLayout(next, itemTemplateHeaderRowIndex(next.matrix));
                }} />
            </Field>}
            <Field>
              <FieldLabel htmlFor={`${ids}-header`}>Ligne des intitulés</FieldLabel>
              {/* A choice among the first rows, read with their cells: no number to type with a pen. */}
              <ItemTemplateImportSelect id={`${ids}-header`} value={String(sheet.firstRow + headerIndex)}
                choices={headingCandidates(sheet, headerIndex, uiText("ligne vide")).map(({ row, text, example }) => ({
                  value: String(row), label: fill(uiText("Ligne {row} : {text}"), { row, text }),
                  help: fill(uiText("Utilise cette ligne comme en-tête des colonnes. Exemple : {example}"), { example }),
                }))} onChange={(value) => {
                  const row = Number(value);
                  setHeaderRow(row);
                  chooseLayout(sheet, row - sheet.firstRow);
                }} />
            </Field>
          </div>
          {(itemTemplateSheetIncomplete(sheet) || loaded.content.omitted > 0) && <p className="text-sm text-muted-foreground">
            {/* Said whenever the sheet declares more than the bound, even a stale dimension: never a cut left unsaid. */}
            {sheet.truncatedRows && <UiText after=" " values={{ count: count.format(ITEM_TEMPLATE_SHEET_ROWS) }}
              value="Le fichier va au-delà de {count} lignes : seules les {count} premières ont été lues." />}
            {sheet.truncatedColumns && <UiText after=" " values={{ count: count.format(ITEM_TEMPLATE_SHEET_COLUMNS) }}
              value="Le fichier va au-delà de {count} colonnes : seules les {count} premières ont été lues." />}
            {loaded.content.omitted > 0 && <UiText values={{ count: loaded.content.omitted }} value={loaded.content.omitted > 1
              ? "{count} autres feuilles du classeur ne sont pas proposées." : "{count} autre feuille du classeur n’est pas proposée."} />}
          </p>}
          <TaskSection id={`${ids}-columns`} title={uiText("Colonnes")} count={fill(columns.filter((column) => column.role).length > 1 ? uiText("{count} reprises") : uiText("{count} reprise"),
            { count: columns.filter((column) => column.role).length })}>
            <p className="text-sm text-muted-foreground">
              Corrigez au besoin ce que contient chaque colonne. Les colonnes de quantité et de prix sont ignorées : un
              gabarit ne porte ni quantité ni prix.{priced.length > 0 && <UiText before=" " values={{ list: priced.join(", ") }} value="Ignorées ici : {list}." />}
            </p>
            <ColumnMapping columns={columns} examples={sheet.matrix.slice(headerIndex + 1, headerIndex + 1 + 20)}
              disabled={reading} onAssign={(index, role) => setColumns((current) => assignItemTemplateColumn(current, index, role))} />
            {result?.read.shape === "headings" && <p className="text-sm text-muted-foreground">
              Sans colonne Famille : une ligne avec une désignation et sans unité ouvre une famille, les lignes avec une
              unité sont ses postes.
            </p>}
          </TaskSection>
        </>}

        {result && loaded && <>
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-foreground">Effet de l’import sur le gabarit</legend>
            <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
              <dt className="font-medium">Fichier source</dt>
              <dd className="wrap-anywhere text-muted-foreground">{loaded.name}</dd>
              {loaded.content.kind === "sheets" && loaded.content.names.length > 1 && sheet && <>
                <dt className="font-medium">Feuille</dt>
                <dd className="wrap-anywhere text-muted-foreground">{sheet.name}</dd>
              </>}
              <dt className="font-medium">Gabarit ouvert</dt>
              <dd className="wrap-anywhere text-muted-foreground">{definition.title.trim() || uiText("Nouveau gabarit")}</dd>
            </dl>
            {/* Each label and help is a literal of UiText: the catalogue reads them, the member reads them in their language. */}
            {([["add", <UiText key="label" value="Ajouter au gabarit" />,
              <UiText key="help" value="Ajoute les postes du fichier à la liste actuelle. Les postes reconnus sont mis à jour et les familles correspondantes prennent le nom indiqué dans le fichier." />],
              ["replace", <UiText key="label" value={result.read.errors.length || result.incomplete ? "Remplacer les postes (indisponible)" : "Remplacer les postes"} />,
                <UiText key="help" value={result.read.errors.length
                  ? "Indisponible tant que des lignes sont en erreur : leurs postes seraient retirés du gabarit. Corrigez le fichier, ou ajoutez les postes lus."
                  : result.incomplete
                    ? "Indisponible : le fichier n’a peut-être pas été lu en entier, et les postes des lignes non lues seraient retirés du gabarit. Ajoutez les postes lus, ou réduisez le fichier."
                    : "La liste du gabarit devient celle du fichier source. Les postes qui correspondent gardent leur identifiant."} />]] as const)
              .map(([value, label, help]) => <label key={value}
                className="flex min-h-11 cursor-pointer items-start gap-2 rounded-control border border-border px-4 py-2 has-checked:border-primary has-checked:bg-primary/5 has-disabled:cursor-not-allowed has-disabled:opacity-60">
                <input type="radio" name={`${ids}-mode`} value={value} checked={result.mode === value} className="mt-1 size-4 accent-primary"
                  disabled={value === "replace" && (result.read.errors.length > 0 || result.incomplete)} onChange={() => setMode(value)} />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="block text-xs text-muted-foreground">{help}</span>
                </span>
              </label>)}
          </fieldset>
          {/* The footer's note says what the editor becomes, and is announced; this says what the file gave. */}
          {/* Whole sentences, one per count, so that each reads (and translates) with its own plural. */}
          <p className="text-sm" data-testid="item-template-import-reading">
            <UiText values={{ lines, families: result.read.families.length }} value={lines > 1
              ? result.read.families.length > 1 ? "{lines} postes lus dans {families} familles." : "{lines} postes lus dans {families} famille."
              : "{lines} poste lu dans {families} famille."} />
            {result.read.errors.length > 0 && <UiText before=" " values={{ count: result.read.errors.length }}
              value={result.read.errors.length > 1 ? "{count} lignes en erreur non reprises." : "{count} ligne en erreur non reprise."} />}
            {result.read.collapsed.length > 0 && <UiText before=" " values={{ count: result.read.collapsed.length }}
              value={result.read.collapsed.length > 1 ? "{count} doublons regroupés." : "{count} doublon regroupé."} />}
          </p>
          <NoteList id={`${ids}-errors`} title={uiText("Lignes non reprises")} notes={result.read.errors} />
          <NoteList id={`${ids}-collapsed`} title={uiText("Doublons regroupés")} notes={result.read.collapsed} />
          {merged && <NoteList id={`${ids}-notes`} title={uiText("Identifiants attribués")} notes={merged.notes} />}
        </>}
      </div>
    </TaskDialogContent>
  </Dialog>;
}
