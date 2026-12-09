import { asFiniteNumber, asRecord } from "@/lib/value-guards";
import type { ItemVerticalPart, ItemVerticalPartLine } from "./item-table";

/**
 * A poste's vertical part as the database stores it (lot 2c): a row of public.takeoff_item_vertical_parts, or the JSON its
 * writer answers and its journal keeps (private.takeoff_item_vertical_part_json), which share the column names. What the
 * database holds is checked there; a row this reader cannot read is an error, never a part silently left out.
 */
export function parseItemVerticalPart(value: unknown): ItemVerticalPart {
  const row = asRecord(value);
  const fail = (): never => { throw new TypeError("Part verticale du poste illisible."); };
  if (!row) return fail();
  const text = (key: string) => typeof row[key] === "string" && row[key] ? row[key] as string : fail();
  const integer = (key: string) => {
    const number = asFiniteNumber(row[key]);
    return number !== null && Number.isInteger(number) && number >= 0 ? number : fail();
  };
  const measure = row.measure === "length" || row.measure === "slabs" ? row.measure : fail();
  const quantity = asFiniteNumber(row.quantity);
  if (quantity === null || quantity <= 0) return fail();
  const scope: ItemVerticalPart["scope"] = row.scope_kind === "all" ? { kind: "all" } : row.scope_kind === "outside"
    ? { kind: "outside" } : row.scope_kind === "shaft"
      ? { kind: "shaft", id: text("shaft_id"), number: integer("shaft_number"),
        label: typeof row.shaft_label === "string" && row.shaft_label ? row.shaft_label : null }
      : fail();
  const lines = Array.isArray(row.lines) ? row.lines.map((entry): ItemVerticalPartLine => {
    const line = asRecord(entry) ?? fail();
    const key = (name: string) => typeof line[name] === "string" ? line[name] as string : fail();
    const shown = (name: string) => line[name] === null ? null : typeof line[name] === "string" ? line[name] as string : fail();
    return { nature: key("nature"), materialKey: key("material_key"), diameterKey: key("diameter_key"), material: shown("material"),
      diameter: shown("diameter") };
  }) : fail();
  if (!lines.length || typeof row.active !== "boolean") return fail();
  return {
    id: text("id"), revision: integer("revision"), active: row.active, measure, quantity, unit: text("unit"), scope, lines,
    verticals: integer("verticals_count"), leftOut: integer("left_out_count"), registerRevision: integer("register_revision"),
    stackRevision: integer("stack_revision"), listRevision: integer("list_revision"), setBy: text("set_by"), setAt: text("set_at"),
  };
}

/** The columns the reader selects. */
export const ITEM_VERTICAL_PART_COLUMNS =
  "id,item_id,active,revision,measure,quantity,unit,scope_kind,shaft_id,shaft_number,shaft_label,lines,verticals_count,left_out_count,register_revision,stack_revision,list_revision,set_by,set_at";
