/**
 * Templates with fields, shared by the supplier consultation message (TI-691) and the client mail of a quote
 * (TI-859). Pure: no network, no clock.
 *
 * Syntax:
 *  - `{champ}` writes a field of the list given by the caller. With or without accents, in any case. Anything else
 *    between braces is left as typed (`unknownFields` lists it, the caller decides to flag or refuse it).
 *  - `[ … ]` on one line is an optional part: it disappears when one of its fields is empty, else it is written
 *    without its brackets (« [ (réf. {référence})] »). Brackets around no known field are left as typed.
 *  - A line of the template whose fields outside brackets are all empty disappears. In a line that writes a field,
 *    runs of spaces are folded and the line's ends are trimmed (its own indentation kept), so an empty field leaves
 *    no double space. Lines without a field are left exactly as typed, blank ones included.
 *  - Values are placed after a line is tidied: nothing a value says is read as syntax, nor folded.
 */

/** Case and accents aside: « {Quantite} » is {quantité}. */
export function foldFieldName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

type Segment =
  | { kind: "text"; text: string }
  | { kind: "field"; field: string }
  | { kind: "optional"; parts: Segment[]; fields: string[] };

const FIELD = /\{([^{}\n]+)\}/g;
const OPTIONAL = /\[([^[\]\n]*)\]/g;

/** Values are placed after the line is tidied, so that nothing a value says is read as syntax or folded. */
const SLOT = (index: number) => `\u0000${index}\u0000`;
const SLOTS = /\u0000(\d+)\u0000/g;

export type FieldTemplate<Field extends string> = {
  /** The field a `{…}` names, or null when it is not one of the list. */
  fieldOf(raw: string): Field | null;
  /** Writes the template with these values; a line whose fields are all empty disappears. */
  render(source: string, values: ReadonlyMap<string, string>): string;
  /** `{…}` that name no field of the list, as typed, each once, in order. */
  unknownFields(source: string): string[];
  /** How many times each field is written, optional parts included. */
  fieldCounts(source: string): Map<Field, number>;
  /** Whether the template writes this field outside every optional part, where no empty field can take it away. */
  writtenOutsideOptionalParts(source: string, field: Field): boolean;
  /**
   * Marks that would be written as typed where a field or an optional part was meant: a brace outside a `{…}`
   * (« {affaire » left open), and on a line that writes a field, a bracket outside a `[ … ]` (left open, or nested).
   */
  strayMarks(source: string): { brace: boolean; bracket: boolean };
};

export function createFieldTemplate<Field extends string>(fields: readonly Field[]): FieldTemplate<Field> {
  const byFoldedName = new Map(fields.map((field) => [foldFieldName(field), field]));

  function fieldOf(raw: string): Field | null {
    return byFoldedName.get(foldFieldName(raw)) ?? null;
  }

  /** Text and fields; an unknown field is text, as typed. */
  function plainSegments(source: string): Segment[] {
    const segments: Segment[] = [];
    let last = 0;
    for (const match of source.matchAll(FIELD)) {
      const field = fieldOf(match[1]);
      if (!field) continue;
      if (match.index > last) segments.push({ kind: "text", text: source.slice(last, match.index) });
      segments.push({ kind: "field", field });
      last = match.index + match[0].length;
    }
    if (last < source.length) segments.push({ kind: "text", text: source.slice(last) });
    return segments;
  }

  /** One line of a template: its optional parts, then their fields and text. */
  function lineSegments(source: string): Segment[] {
    const segments: Segment[] = [];
    let last = 0;
    for (const match of source.matchAll(OPTIONAL)) {
      const parts = plainSegments(match[1]);
      const optionalFields = parts.flatMap((part) => (part.kind === "field" ? [part.field] : []));
      if (optionalFields.length === 0) continue;
      segments.push(...plainSegments(source.slice(last, match.index)));
      segments.push({ kind: "optional", parts, fields: optionalFields });
      last = match.index + match[0].length;
    }
    segments.push(...plainSegments(source.slice(last)));
    return segments;
  }

  /** Writes one line of a template, or null when it disappears. */
  function renderLine(source: string, values: ReadonlyMap<string, string>): string | null {
    const segments = lineSegments(source);
    const outer = segments.filter((segment) => segment.kind === "field");
    if (outer.length === 0 && !segments.some((segment) => segment.kind === "optional")) return source;
    if (outer.length > 0 && outer.every((segment) => !values.get(segment.field))) return null;

    const placed: string[] = [];
    const slot = (value: string) => {
      placed.push(value);
      return SLOT(placed.length - 1);
    };
    const write = (parts: readonly Segment[]): string =>
      parts
        .map((part) => {
          if (part.kind === "text") return part.text;
          if (part.kind === "field") {
            const value = values.get(part.field) ?? "";
            return value ? slot(value) : "";
          }
          return part.fields.every((field) => values.get(field)) ? write(part.parts) : "";
        })
        .join("");

    const indentation = /^[ \t]*/.exec(source)?.[0] ?? "";
    const tidied = write(segments).slice(indentation.length).replace(/ {2,}/g, " ").trim();
    if (!tidied) return null;
    return `${indentation}${tidied}`.replace(SLOTS, (_, index: string) => placed[Number(index)] ?? "");
  }

  function fieldsOfLine(line: string): boolean {
    return [...line.matchAll(FIELD)].some((match) => fieldOf(match[1]) !== null);
  }

  return {
    fieldOf,
    render(source, values) {
      return source
        .replace(/\r\n?/g, "\n")
        .replace(/\u0000/g, "")
        .split("\n")
        .map((line) => renderLine(line, values))
        .filter((line): line is string => line !== null)
        .join("\n");
    },
    unknownFields(source) {
      const unknown: string[] = [];
      for (const match of source.matchAll(FIELD)) {
        if (!fieldOf(match[1]) && !unknown.includes(match[0])) unknown.push(match[0]);
      }
      return unknown;
    },
    fieldCounts(source) {
      const seen = new Map<Field, number>();
      for (const match of source.matchAll(FIELD)) {
        const field = fieldOf(match[1]);
        if (field) seen.set(field, (seen.get(field) ?? 0) + 1);
      }
      return seen;
    },
    writtenOutsideOptionalParts(source, field) {
      return source
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .some((line) => lineSegments(line).some((segment) => segment.kind === "field" && segment.field === field));
    },
    strayMarks(source) {
      const lines = source.replace(/\r\n?/g, "\n").split("\n");
      return {
        brace: /[{}]/.test(source.replace(FIELD, "")),
        bracket: lines.some((line) => fieldsOfLine(line) && /[[\]]/.test(line.replace(OPTIONAL, ""))),
      };
    },
  };
}
