"use client";

import { ChevronDown, X } from "lucide-react";
import { useState, type Dispatch, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { Field, FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { RegisterCard, RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";
import { StateSign } from "@/components/ui/state-sign";
import { cn } from "@/lib/utils";
import type { ItemTemplateDefinition, ItemTemplateLine } from "@/lib/takeoff/item-template";

function slug(text: string) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 56) || "poste";
}

function freshId(base: string, taken: Set<string>) {
  let id = slug(base);
  for (let n = 2; taken.has(id); n += 1) id = `${slug(base)}-${n}`;
  return id;
}

// Card width from which a designation holds its column at rest. Below it (a phone) the field truncates as a cell.
const FIT_FROM = "hidden @min-[44rem]/family:block";
// Width of the families' container from which two cards side by side still hold their designations whole.
const TWO_COLUMNS_FROM = "@min-[90rem]/families:grid-cols-2";

const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? "s" : ""}`;

type Qualifiers = ItemTemplateLine["qualifiers"];
const QUALIFIERS: ReadonlyArray<[keyof Qualifiers, string]> = [
  ["network", "Réseau"], ["material", "Matière"], ["diameter", "Diamètre"], ["convention", "Convention"], ["scope", "Périmètre"],
];

/** The synonyms as the member types them, separated by commas: the line keeps the names, the field keeps the text. */
function SynonymsInput({ line, onChange }: { line: ItemTemplateLine; onChange: (synonyms: string[]) => void }) {
  const [text, setText] = useState(() => line.synonyms.join(", "));
  return <Input id={`synonymes-${line.id}`} size="sm" aria-label={`Synonymes du poste ${line.id}`} value={text}
    onChange={event => {
      setText(event.target.value);
      onChange(event.target.value.split(",").map(synonym => synonym.trim()).filter(Boolean));
    }} />;
}

/**
 * One line of the template as one row of its family's table, and its discriminants and synonyms folded in a row under
 * it: what the plan reader is told to tell this item from its neighbours, and the other names it goes by (TI-741).
 * Unfolded on a line the assistant prepared, and marked on the line itself, to be checked.
 */
function LineRows({ line, prepared, companyIds, onChange, onRemove }: {
  line: ItemTemplateLine;
  prepared: boolean;
  /** Company template: the lines are named by their identifier, the one every affaire knows them by. */
  companyIds: boolean;
  onChange: (change: Partial<ItemTemplateLine>) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(prepared);
  const named = QUALIFIERS.filter(([key]) => line.qualifiers[key]).length;
  const detailId = `detail-${line.id}`;
  return <>
    <tr aria-label={`Poste ${line.id}`}>
      <td data-sticky="start">
        {/* The designation is what tells two lines apart: whole at rest wherever the card can give it its width. */}
        <CellInput id={`designation-${line.id}`} aria-label={`Désignation du poste ${line.id}`} value={line.label}
          fit fitClassName={FIT_FROM} onChange={event => onChange({ label: event.target.value })} />
        {/* On the line itself, so that it is read folded too: a prepared line is checked before it is saved. */}
        {prepared && <p className="mb-1 flex items-center gap-2 text-xs font-medium whitespace-normal text-foreground">
          <StateSign kind="proposed" />Préparé par l’assistant · à vérifier
        </p>}
      </td>
      <td>
        <CellInput id={`unite-${line.id}`} className="typo-data" aria-label={`Unité du poste ${line.id}`} value={line.expectedUnit ?? ""}
          onChange={event => onChange({ expectedUnit: event.target.value || null })} />
      </td>
      <td>
        <CellInput id={`base-${line.id}`} className="min-w-32" aria-label={`Base de mesure du poste ${line.id}`} value={line.measurementBasis ?? ""}
          onChange={event => onChange({ measurementBasis: event.target.value || null })} />
      </td>
      <td>
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={detailId}
          aria-label={`Discriminants et synonymes du poste ${line.id}`}
          title={`${plural(named, "discriminant")}, ${plural(line.synonyms.length, "synonyme")}`} onClick={() => setOpen(!open)}
          className="gap-1 rounded-tag px-2 font-normal">
          <span className="typo-data">{named} · {line.synonyms.length}</span>
          <ChevronDown aria-hidden="true" className={cn("motion-safe:transition-transform motion-safe:duration-180", open && "rotate-180")} />
        </Button>
      </td>
      <td className="text-end">
        {/* Seen at rest: a control that a pen can press must be visible before it is pressed. */}
        <IconButton label={companyIds ? `Retirer le poste ${line.id}` : `Retirer ${line.label || "le poste"}`} icon={<X />}
          onClick={onRemove} />
      </td>
    </tr>
    <tr id={detailId} hidden={!open} aria-label={`Détail du poste ${line.id}`}>
      <td colSpan={5} className="whitespace-normal py-4">
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
          {QUALIFIERS.map(([key, label]) => <Field key={key}>
            <FieldLabel htmlFor={`${key}-${line.id}`}>{label}</FieldLabel>
            <Input id={`${key}-${line.id}`} size="sm" aria-label={`${label} du poste ${line.id}`} value={line.qualifiers[key] ?? ""}
              onChange={event => {
                const qualifiers: Qualifiers = { ...line.qualifiers };
                if (event.target.value) qualifiers[key] = event.target.value;
                else delete qualifiers[key];
                onChange({ qualifiers });
              }} />
          </Field>)}
          <Field className="sm:col-span-3">
            <FieldLabel htmlFor={`synonymes-${line.id}`}>Synonymes, séparés par des virgules</FieldLabel>
            <SynonymsInput line={line} onChange={synonyms => onChange({ synonyms })} />
          </Field>
        </div>
      </td>
    </tr>
  </>;
}

/**
 * Where two columns of families are cut on a wide screen, each family whole, the first ones in the first column: where
 * the two columns hold the closest numbers of lines, so neither runs much longer than the other.
 */
function balancedCut(families: ItemTemplateDefinition["families"]) {
  const total = families.reduce((sum, family) => sum + family.lines.length + 2, 0);
  let cut = families.length;
  if (families.length > 1) {
    let best = Infinity;
    for (let index = 1, before = 0; index < families.length; index += 1) {
      before += families[index - 1]!.lines.length + 2;
      const longest = Math.max(before, total - before);
      if (longest < best) [best, cut] = [longest, index];
    }
  }
  return cut;
}

/**
 * The families of a template, one card each, their lines in a register table whose fields read as cells. Two
 * columns of cards on a wide screen when there are several families, so a long template stays within reach.
 */
export function ItemTemplateFamilies({ definition, setDefinition, usedLineIds, prepared }: {
  definition: ItemTemplateDefinition;
  setDefinition: Dispatch<SetStateAction<ItemTemplateDefinition>>;
  /** Company publications reserve every previously used identifier. Personal lines receive a fresh UUID. */
  usedLineIds?: string[];
  /** The lines the assistant added and the member has not saved yet: marked, their details open. */
  prepared?: ReadonlySet<string>;
}) {
  const updateLine = (familyIndex: number, lineIndex: number, change: Partial<ItemTemplateLine>) =>
    setDefinition((current) => ({ ...current, families: current.families.map((family, index) => index !== familyIndex ? family
      : { ...family, lines: family.lines.map((line, position) => position === lineIndex ? { ...line, ...change } : line) }) }));
  const removeLine = (familyIndex: number, lineIndex: number) =>
    setDefinition((current) => ({ ...current, families: current.families.map((family, index) => index !== familyIndex ? family
      : { ...family, lines: family.lines.filter((_, position) => position !== lineIndex) }) }));
  const addLine = (familyIndex: number, label: string) => setDefinition((current) => {
    // Never an identifier the template ever used: an item made from a retired line would follow it.
    const taken = new Set([...(usedLineIds ?? []), ...current.families.flatMap((family) => family.lines.map(({ id }) => id))]);
    const line: ItemTemplateLine = { id: usedLineIds ? freshId(label, taken) : `poste-${crypto.randomUUID()}`, label, expectedUnit: null, measurementBasis: null,
      qualifiers: {}, synonyms: [] };
    return { ...current, families: current.families.map((family, index) => index !== familyIndex ? family
      : { ...family, lines: [...family.lines, line] }) };
  });
  const renderFamily = (family: ItemTemplateDefinition["families"][number], familyIndex: number) => (
    <RegisterCard key={family.id} flush className="@container/family" title={family.title} fact={plural(family.lines.length, "poste")}
      footer={<form className="flex w-full flex-wrap items-center gap-2" onSubmit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem("label") as HTMLInputElement;
        if (input.value.trim()) addLine(familyIndex, input.value.trim());
        input.value = "";
      }}>
        <Input className="flex-[1_1_12rem]" size="sm" name="label" aria-label={`Nouveau poste de ${family.title}`} placeholder="Désignation du nouveau poste" />
        <Button type="submit" variant="outline">Ajouter à {family.title}</Button>
      </form>}>
      {family.lines.length === 0 ? <RegisterCardNote>Aucun poste : ajoutez le premier ci-dessous.</RegisterCardNote> : (
        <RegisterTableScroll label={`Postes de ${family.title}`}>
          {/* Auto layout: Poste and Base de mesure share the width, Base de mesure giving way first (its field has
              no width of its own); Unité, the counts and the removal keep their content's width. */}
          <table className="register-table min-w-[34rem]" data-register="synthese">
            <colgroup>
              <col />
              <col className="w-14" />
              <col />
              <col className="w-px" />
              <col className="w-px" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" data-sticky="start">Poste</th>
                <th scope="col">Unité</th>
                <th scope="col">Base de mesure</th>
                <th scope="col" title="Discriminants et synonymes">
                  <span aria-hidden="true">Discr./syn.</span><span className="sr-only">Discriminants et synonymes</span>
                </th>
                <th scope="col"><span className="sr-only">Retirer</span></th>
              </tr>
            </thead>
            <tbody>
              {family.lines.map((line, lineIndex) => (
                <LineRows key={line.id} line={line} prepared={prepared?.has(line.id) ?? false} companyIds={Boolean(usedLineIds)}
                  onChange={change => updateLine(familyIndex, lineIndex, change)} onRemove={() => removeLine(familyIndex, lineIndex)} />
              ))}
            </tbody>
          </table>
        </RegisterTableScroll>
      )}
    </RegisterCard>
  );
  // The cut is chosen once for a set of families and kept while lines are added or removed: a card that changed column
  // would move under the pen and, rendered in another parent, lose its open details and its typed new line.
  const families = definition.families;
  const familyIds = families.map((family) => family.id).join("\n");
  const [split, setSplit] = useState(() => ({ familyIds, cut: balancedCut(families) }));
  if (split.familyIds !== familyIds) setSplit({ familyIds, cut: balancedCut(families) });
  const cut = split.familyIds === familyIds ? split.cut : balancedCut(families);
  const columns = [families.slice(0, cut).map((family, index) => renderFamily(family, index)),
    families.slice(cut).map((family, index) => renderFamily(family, cut + index))].filter((column) => column.length > 0);
  return (
    <div className="@container/families">
      <div className={cn("grid items-start gap-6", columns.length > 1 && TWO_COLUMNS_FROM)}>
        {columns.map((column, index) => <div key={index} className="flex min-w-0 flex-col gap-6">{column}</div>)}
      </div>
    </div>
  );
}
