"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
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

type Qualifiers = ItemTemplateLine["qualifiers"];
const QUALIFIERS: ReadonlyArray<[keyof Qualifiers, string]> = [
  ["network", "Réseau"], ["material", "Matière"], ["diameter", "Diamètre"], ["convention", "Convention"], ["scope", "Périmètre"],
];

/** The synonyms as the member types them, separated by commas: the line keeps the names, the field keeps the text. */
function SynonymsInput({ line, onChange }: { line: ItemTemplateLine; onChange: (synonyms: string[]) => void }) {
  const [text, setText] = useState(() => line.synonyms.join(", "));
  return <Input id={`synonymes-${line.id}`} aria-label={`Synonymes du poste ${line.id}`} value={text}
    onChange={event => {
      setText(event.target.value);
      onChange(event.target.value.split(",").map(synonym => synonym.trim()).filter(Boolean));
    }} />;
}

/**
 * The discriminants and the synonyms of a line, folded under it: what the plan reader is told to tell this item from
 * its neighbours, and the other names it goes by (TI-741). Open on a line the assistant prepared, to be checked.
 */
function LineDetails({ line, open, onChange }: { line: ItemTemplateLine; open: boolean; onChange: (change: Partial<ItemTemplateLine>) => void }) {
  const named = QUALIFIERS.filter(([key]) => line.qualifiers[key]).length;
  return <details open={open} className="sm:col-span-4">
    <summary className="cursor-pointer text-sm text-muted-foreground">
      Discriminants et synonymes{named || line.synonyms.length ? ` · ${named} discriminant${named > 1 ? "s" : ""}, ${line.synonyms.length} synonyme${line.synonyms.length > 1 ? "s" : ""}` : ""}
    </summary>
    <div className="mt-2 grid gap-2 sm:grid-cols-3">
      {QUALIFIERS.map(([key, label]) => <Field key={key}>
        <FieldLabel htmlFor={`${key}-${line.id}`}>{label}</FieldLabel>
        <Input id={`${key}-${line.id}`} aria-label={`${label} du poste ${line.id}`} value={line.qualifiers[key] ?? ""}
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
  </details>;
}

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
  return (
    <>
      {definition.families.map((family, familyIndex) => (
        <fieldset key={family.id} className="space-y-4 rounded-control border p-4">
          <legend className="px-1 text-sm font-semibold">{family.title}</legend>
          {family.lines.map((line, lineIndex) => (
            <div key={line.id} role="group" aria-label={`Poste ${line.id}`}
              className={"grid gap-2 sm:grid-cols-[2fr_1fr_2fr_auto]" + (prepared?.has(line.id) ? " rounded-control border-l-4 border-primary pl-2" : "")}>
              {prepared?.has(line.id) && <p className="text-xs font-medium text-primary sm:col-span-4">Préparé par l’assistant · à vérifier</p>}
              <Field>
                <FieldLabel className={usedLineIds ? "sr-only" : undefined} htmlFor={`designation-${line.id}`}>Désignation</FieldLabel>
                <Input id={`designation-${line.id}`} aria-label={`Désignation du poste ${line.id}`} value={line.label}
                  onChange={event => updateLine(familyIndex, lineIndex, { label: event.target.value })} />
              </Field>
              <Field>
                <FieldLabel className={usedLineIds ? "sr-only" : undefined} htmlFor={`unite-${line.id}`}>Unité</FieldLabel>
                <Input id={`unite-${line.id}`} aria-label={`Unité du poste ${line.id}`} value={line.expectedUnit ?? ""}
                  onChange={event => updateLine(familyIndex, lineIndex, { expectedUnit: event.target.value || null })} />
              </Field>
              <Field>
                <FieldLabel className={usedLineIds ? "sr-only" : undefined} htmlFor={`base-${line.id}`}>Base de mesure</FieldLabel>
                <Input id={`base-${line.id}`} aria-label={`Base de mesure du poste ${line.id}`} value={line.measurementBasis ?? ""}
                  onChange={event => updateLine(familyIndex, lineIndex, { measurementBasis: event.target.value || null })} />
              </Field>
              <Button className="self-end" type="button" variant="danger" size="sm" onClick={() => removeLine(familyIndex, lineIndex)}>
                {usedLineIds ? `Retirer le poste ${line.id}` : `Retirer ${line.label || "le poste"}`}
              </Button>
              <LineDetails line={line} open={prepared?.has(line.id) ?? false} onChange={change => updateLine(familyIndex, lineIndex, change)} />
            </div>
          ))}
          <form className="flex flex-wrap gap-2 sm:flex-nowrap" onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem("label") as HTMLInputElement;
            if (input.value.trim()) addLine(familyIndex, input.value.trim());
            input.value = "";
          }}>
            <Input className="min-w-0 flex-1" name="label" aria-label={`Nouveau poste de ${family.title}`} placeholder="Désignation du nouveau poste" />
            <Button type="submit" variant="outline" size="sm">Ajouter à {family.title}</Button>
          </form>
        </fieldset>
      ))}
    </>
  );
}
