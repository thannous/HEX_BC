// What an element's property sets say of it when its shape does not: its size,
// its run, its name. A property is only what the software chose to write under
// a name of its own: a length of a Revit export is often a side of the section,
// and a number without a unit may be in feet. So a number is read in a unit
// the file gives, a size as it is written (« 25 mmø »), and a run is only
// believed beside the one measured on the shape (see `readModel`).

import { stripAccents } from "@/lib/text/fold";
import type { IfcSection, Reading } from "./ifc";
import { numberOf, refOf, refsOf, textOf } from "./ifc-fields";

export type IfcSaid = {
  /** In millimetres. `nominal`: the size it is sold under, not the one it measures. */
  size?: { section: IfcSection; nominal: boolean };
  /** In metres, in a unit the file gives. */
  length?: number;
  name?: string;
};

type Field = "size" | "remark" | "nominal" | "outer" | "length" | "name" | "description";
const FIELDS = new Map<string, Field>([
  ["size", "size"], ["taille", "size"], ["remarque", "remark"], ["remark", "remark"],
  ["nominaldiameter", "nominal"], ["diametrenominal", "nominal"], ["dn", "nominal"],
  ["outsidediameter", "outer"], ["outerdiameter", "outer"], ["diametreexterieur", "outer"], ["diameter", "outer"], ["diametre", "outer"], ["d", "outer"],
  ["length", "length"], ["longueur", "length"], ["l", "length"],
  ["nom", "name"], ["name", "name"], ["description", "description"],
]);
const fieldOf = (name: string) => FIELDS.get(stripAccents(name).toLowerCase().replace(/[^a-z]/g, ""));

const NUMBER = String.raw`(\d{1,4}(?:[.,]\d{1,3})?)\s*(mm|cm|m)?`;
const ROUND = new RegExp(String.raw`^(dn|[øØ⌀∅])?\s*${NUMBER}\s*([øØ⌀∅])?$`, "i");
const RECTANGLE = new RegExp(String.raw`^${NUMBER}\s*[x×]\s*${NUMBER}$`, "i");

/** A size as a software writes it in words: « 25 mmø », « DN 25 », « 400x200 ». */
export function ifcSizeOfText(text: string): IfcSaid["size"] {
  const millimetres = (value: string, unit: string | undefined) => Number(value.replace(",", ".")) * (unit?.toLowerCase() === "m" ? 1000 : unit?.toLowerCase() === "cm" ? 10 : 1);
  const usable = (side: number) => side >= 4 && side <= 5_000;
  const round = ROUND.exec(text.trim());
  if (round && (round[1] || round[3] || round[4])) {
    const size = millimetres(round[2], round[3]);
    return usable(size) ? { section: [size], nominal: true } : undefined;
  }
  const sides = RECTANGLE.exec(text.trim());
  if (!sides) return undefined;
  const [a, b] = [millimetres(sides[1], sides[2] ?? sides[4]), millimetres(sides[3], sides[4] ?? sides[2])];
  return usable(a) && usable(b) ? { section: [Math.max(a, b), Math.min(a, b)], nominal: false } : undefined;
}

/** « 16 x 1.5 »: a tube by its outer diameter and the thickness of its wall, which is never a third of it. */
export function ifcTubeOfText(text: string): IfcSaid["size"] {
  const [, outer, wall] = /^(\d{1,3}(?:[.,]\d{1,2})?)\s*[x×]\s*(\d{1,2}(?:[.,]\d{1,2})?)$/i.exec(text.trim())?.map((part) => Number(part.replace(",", "."))) ?? [];
  return outer >= 6 && wall > 0 && wall < outer / 3 ? { section: [outer], nominal: false } : undefined;
}

/** `metresOf`: the metres of one unit of a measure, from the unit it names, else the unit of the model when it is a length. */
export function readIfcSaid(reading: Reading, wanted: ReadonlySet<number>, metresOf: (value: unknown, unit: number | null) => number | null): Map<number, IfcSaid> {
  const said = new Map<number, IfcSaid>();
  if (wanted.size === 0) return said;
  const { ids, line, kind, web } = reading;
  const sets = new Map<number, IfcSaid>();
  for (const id of ids(web.IFCRELDEFINESBYPROPERTIES, false)) {
    const relation = line(id), elements = refsOf(relation?.RelatedObjects).filter((element) => wanted.has(element));
    const set = refOf(relation?.RelatingPropertyDefinition);
    if (elements.length === 0 || set === null || kind(set) !== web.IFCPROPERTYSET) continue;
    let own = sets.get(set);
    if (!own) sets.set(set, own = setOf(set));
    // The first set that says something is the one of the element; the next may be those of what it is insulated with.
    for (const element of elements) said.set(element, { ...own, ...said.get(element) });
  }
  return said;

  function setOf(set: number): IfcSaid {
    const found = new Map<Field, unknown>();
    for (const ref of refsOf(line(set)?.HasProperties).slice(0, 256)) {
      if (kind(ref) !== web.IFCPROPERTYSINGLEVALUE) continue;
      const property = line(ref), field = fieldOf(textOf(property?.Name));
      if (!field || found.has(field)) continue;
      if (field === "size" || field === "name" || field === "description" || field === "remark") { const text = textOf(property?.NominalValue); if (text) found.set(field, text); continue; }
      const factor = metresOf(property?.NominalValue, refOf(property?.Unit)), value = numberOf(property?.NominalValue);
      if (factor !== null && value !== null && value > 0) found.set(field, value * factor);
    }
    const result: IfcSaid = {}, length = found.get("length"), name = found.get("name") ?? found.get("description");
    const round = (field: "nominal" | "outer") => {
      const size = Math.round((found.get(field) as number) * 1e4) / 10;
      return size >= 4 && size <= 5_000 ? { section: [size] as IfcSection, nominal: field === "nominal" } : undefined;
    };
    const size = ifcSizeOfText((found.get("size") as string) ?? "") ?? (found.has("nominal") ? round("nominal") : undefined) ?? (found.has("outer") ? round("outer") : undefined)
      ?? ifcTubeOfText((found.get("remark") as string) ?? "");
    if (size) result.size = size;
    if (typeof length === "number") result.length = length;
    if (typeof name === "string") result.name = name;
    return result;
  }
}

/** « Radiateur:600x1000:540160 »: a name that ends by the number of its own element, as an older Revit export writes it. */
export const withoutElementNumber = (type: string) => type.replace(/^([^:]+:[^:]+):\d{5,9}$/, "$1");

const NUMBERED = /^(.*\D)\s*(\d{1,6})$/;
/**
 * The names of a file that numbers its elements one by one (« Élément 445 », « Élément 446 »…), each with the name
 * they share. « Radiateur 500 » and « Radiateur 600 » are two radiators: their numbers do not follow.
 */
export function numberedTypes(types: Iterable<string>): Map<string, string> {
  const series = new Map<string, Map<string, number>>();
  for (const type of types) {
    const match = NUMBERED.exec(type), base = match?.[1].trim();
    if (!match || !base) continue;
    const numbers = series.get(base) ?? new Map<string, number>();
    series.set(base, numbers.set(type, Number(match[2])));
  }
  const shared = new Map<string, string>();
  for (const [base, numbers] of series) {
    const values = [...new Set(numbers.values())];
    // A file may number a hundred thousand elements: more than a call takes as arguments.
    const [least, most] = values.reduce(([low, high], value) => [Math.min(low, value), Math.max(high, value)], [Infinity, -Infinity]);
    const close = values.length >= (most - least + 1) / 2;
    // Scattered numbers are those of elements when they are many and any: sizes go by fives and tens.
    const round = values.filter((value) => value % 5 === 0).length;
    if (values.length < (close ? 8 : 40) || (!close && round > values.length / 2)) continue;
    for (const type of numbers.keys()) shared.set(type, base);
  }
  return shared;
}
