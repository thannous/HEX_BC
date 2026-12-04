"use client";

import type { Dispatch, SetStateAction } from "react";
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

export function ItemTemplateFamilies({ definition, setDefinition, usedLineIds }: {
  definition: ItemTemplateDefinition;
  setDefinition: Dispatch<SetStateAction<ItemTemplateDefinition>>;
  /** Company publications reserve every previously used identifier. Personal lines receive a fresh UUID. */
  usedLineIds?: string[];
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
        <fieldset key={family.id} className="space-y-3 rounded-md border p-3">
          <legend className="px-1 text-sm font-semibold">{family.title}</legend>
          {family.lines.map((line, lineIndex) => (
            <div key={line.id} className="grid gap-2 sm:grid-cols-[2fr_1fr_2fr_auto]" role="group" aria-label={`Poste ${line.id}`}>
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
