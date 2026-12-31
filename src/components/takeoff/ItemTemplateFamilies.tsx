"use client";

import { ChevronDown, X } from "lucide-react";
import { useState, type Dispatch, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CellInput } from "@/components/ui/cell-input";
import { CellTextarea } from "@/components/ui/cell-textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { RegisterCard, RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";
import { StateSign } from "@/components/ui/state-sign";
import { cn } from "@/lib/utils";
import { UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { fillPlaceholders } from "@/lib/takeoff/item-template-messages";
import { ITEM_TEMPLATE_REFERENCE_MAX, type ItemTemplateDefinition, type ItemTemplateLine } from "@/lib/takeoff/item-template";
import { freshItemTemplateId } from "@/lib/takeoff/item-template-ids";
import { aliasPattern, NETWORK_CODES, NETWORKS } from "@/lib/takeoff/trade-keys";
import { plural } from "@/lib/text/plural";

// Width of the families' container from which two cards side by side still hold their designations whole.
const TWO_COLUMNS_FROM = "@min-[90rem]/families:grid-cols-2";

type Qualifiers = ItemTemplateLine["qualifiers"];
const QUALIFIER_KEYS: ReadonlyArray<keyof Qualifiers> = ["network", "material", "diameter", "convention", "scope"];

/** The discriminants' names in the member's language: the literals are the catalogue's keys. */
function useQualifierNames(): Record<keyof Qualifiers, string> {
  const { text: uiText } = useUiLanguage();
  return { network: uiText("Réseau"), material: uiText("Matériau"), diameter: uiText("Diamètre"),
    convention: uiText("Convention"), scope: uiText("Périmètre") };
}

const unaccented = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "");
/** The words and the numbers of a text, « DN20 » and « dn 20 » alike. */
const words = (value: string) => ` ${(unaccented(value).toLowerCase().match(/\d+(?:[.,]\d+)?|\p{L}+(?:-\p{L}+)*/gu) ?? []).join(" ")} `;

/** The designation already says this discriminant: « multicouche », « Ø 20 mm », or « eau froide » for the network EF. */
function saidByLabel(key: keyof Qualifiers, value: string, label: string) {
  const code = value.trim().toUpperCase();
  if (key !== "network" || !NETWORK_CODES.some((known) => known === code)) {
    const said = words(value);
    return Boolean(said.trim()) && words(label).includes(said);
  }
  // The one network the designation names: « bouclage ECS » names two, so the line's own stays shown.
  const text = unaccented(label);
  const named = NETWORK_CODES.filter((code) => NETWORKS[code].aliases.some((alias) =>
    aliasPattern(alias, alias.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).test(text)));
  return named.length === 1 && named[0] === code;
}

/**
 * The discriminants a line's designation does not say, under it, read-only: what tells apart three « Réducteur de
 * pression » that differ only by their DN. Read with the row in full, « Discriminants : Réseau EF, DN20 »; edited in the
 * line's detail.
 */
function DiscriminantChips({ id, label, qualifiers }: { id: string; label: string; qualifiers: Qualifiers }) {
  const { text: uiText } = useUiLanguage();
  const names = useQualifierNames();
  // Each chip its name in the member's language and the value as the member wrote it; the DN by its value alone.
  const chips = QUALIFIER_KEYS.flatMap((key) => {
    const value = qualifiers[key];
    return value ? [{ key, text: key === "diameter" ? value : `${names[key]} ${value}`, shown: !saidByLabel(key, value, label) }] : [];
  });
  if (!chips.length) return null;
  const shown = chips.filter((chip) => chip.shown);
  // One sentence for assistive technologies (and the field's description); the chips are its picture.
  return <p className={cn("flex flex-wrap gap-1 whitespace-normal", shown.length > 0 && "mt-1 mb-1")}>
    <span id={id} className="sr-only">{fillPlaceholders(uiText("Discriminants : {list}"), { list: chips.map(({ text }) => text).join(", ") })}</span>
    {shown.map(({ key, text }) => <Badge key={key} aria-hidden="true" variant="outline" size="sm"
      className="h-auto min-h-5 max-w-full whitespace-normal break-words font-normal">{text}</Badge>)}
  </p>;
}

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
  const detailId = `detail-${line.id}`;
  const chipsId = `discriminants-${line.id}`;
  const hasChips = QUALIFIER_KEYS.some((key) => line.qualifiers[key]);
  const { text: uiText } = useUiLanguage();
  const names = useQualifierNames();
  const synonyms = line.synonyms.length;
  return <>
    <tr aria-label={`Poste ${line.id}`}>
      <td data-sticky="start">
        {/* The designation is what tells two lines apart: whole at rest, on several lines when it is long, so that the
            columns beside it keep their width. One line of text: a new line typed or pasted becomes a space. */}
        {/* The chips describe the field: focused, three « Réducteur de pression » are told apart by their DN. */}
        <CellTextarea id={`designation-${line.id}`} className="min-w-48" aria-label={`Désignation du poste ${line.id}`} value={line.label}
          aria-describedby={hasChips ? chipsId : undefined} onValueChange={label => onChange({ label })} />
        <DiscriminantChips id={chipsId} label={line.label} qualifiers={line.qualifiers} />
        {/* On the line itself, so that it is read folded too: a prepared line is checked before it is saved. */}
        {prepared && <p className="mb-1 flex items-center gap-2 text-xs font-medium whitespace-normal text-foreground">
          <StateSign kind="proposed" />Préparé par l&apos;assistant - à vérifier
        </p>}
      </td>
      <td>
        {/* The line's code in the costing bible: its kit's, else its article's, as the company writes it. */}
        <CellInput id={`reference-${line.id}`} className="typo-data min-w-[17ch]" aria-label={fillPlaceholders(uiText("Référence du poste {id}"), { id: line.id })}
          title={line.reference ? fillPlaceholders(uiText("Référence : {reference}"), { reference: line.reference }) : undefined}
          value={line.reference ?? ""} maxLength={ITEM_TEMPLATE_REFERENCE_MAX} autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onChange={event => onChange({ reference: event.target.value || undefined })} />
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
        {/* Named for what it opens, its visible count included: « Discriminants et synonymes du poste … : 2 synonymes ». */}
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen(!open)}
          aria-label={fillPlaceholders(synonyms === 0 ? uiText("Discriminants et synonymes du poste {id} : aucun synonyme")
            : synonyms > 1 ? uiText("Discriminants et synonymes du poste {id} : {count} synonymes")
              : uiText("Discriminants et synonymes du poste {id} : {count} synonyme"), { id: line.id, count: synonyms })}
          className="gap-1 rounded-tag px-2 font-normal whitespace-nowrap pointer-coarse:h-11">
          <span><UiText values={{ count: synonyms }}
            value={synonyms === 0 ? "Détails" : synonyms > 1 ? "{count} synonymes" : "{count} synonyme"} /></span>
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
      <td colSpan={6} className="whitespace-normal py-4">
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
          {QUALIFIER_KEYS.map((key) => <Field key={key}>
            <FieldLabel htmlFor={`${key}-${line.id}`}>{names[key]}</FieldLabel>
            <Input id={`${key}-${line.id}`} size="sm" aria-label={fillPlaceholders(uiText("{field} du poste {id}"), { field: names[key], id: line.id })}
              value={line.qualifiers[key] ?? ""}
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
    const line: ItemTemplateLine = { id: usedLineIds ? freshItemTemplateId(label, taken) : `poste-${crypto.randomUUID()}`, label, expectedUnit: null, measurementBasis: null,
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
        <Button type="submit" variant="outline" size="sm" aria-label={`Ajouter à ${family.title}`}>Ajouter</Button>
      </form>}>
      {family.lines.length === 0 ? <RegisterCardNote>Aucun poste</RegisterCardNote> : (
        <RegisterTableScroll label={`Postes de ${family.title}`}>
          {/* Auto layout: Poste and Base de mesure share the width; a long designation wraps rather than squeezing its
              neighbours. Référence keeps the width of a typical bible code, Unité, the synonyms and the removal theirs. */}
          <table className="register-table min-w-[48rem]" data-register="synthese">
            <colgroup>
              <col />
              {/* A typical bible code (« K_TuyI6LseDi_20 ») reads whole; a longer one shows whole in its tooltip and on focus. */}
              <col className="w-48" />
              <col className="w-14" />
              <col />
              <col className="w-px" />
              <col className="w-px" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" data-sticky="start">Poste</th>
                <th scope="col" title="Code du kit ou de l'article dans la bible de chiffrage">Référence</th>
                <th scope="col">Unité</th>
                <th scope="col">Base de mesure</th>
                <th scope="col">Synonymes</th>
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
      <div className={cn("grid items-start gap-4", columns.length > 1 && TWO_COLUMNS_FROM)}>
        {columns.map((column, index) => <div key={index} className="flex min-w-0 flex-col gap-4">{column}</div>)}
      </div>
    </div>
  );
}
