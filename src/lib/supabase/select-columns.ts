import type { Database } from "@/types/database";

type Tables = Database["public"]["Tables"];

/**
 * `["id", "name"].join(", ")`, kept as text in the type: supabase-js reads the columns out of it.
 * A list whose length is not known gives back `string`, never the part that is known.
 */
type Joined<Columns extends readonly string[], Text extends string = ""> =
  Columns extends readonly [infer Column extends string, ...infer Rest extends readonly string[]]
    ? Joined<Rest, Text extends "" ? Column : `${Text}, ${Column}`>
    : Columns extends readonly [] ? Text : string;

/**
 * A select list, one column per argument. `[...].join(", ")` is a plain `string`, which switches off the check of the
 * columns against the schema and the type of the rows; this gives the same text and keeps both.
 */
export function selectColumns<const Columns extends readonly string[]>(...columns: Columns) {
  return columns.join(", ") as Joined<Columns>;
}

/**
 * A select list of this table, written away from its `.select()`: a parameter, a property, or `satisfies` on a constant.
 * To the compiler it is a string; `npm run check:database-queries` reads the columns of every text given to it, and
 * refuses it in a query on another table.
 */
export type SelectList<Table extends keyof Tables> = Table extends unknown ? string : never;

/**
 * The select list of names known at run time only, such as the keys of the schema that parses the rows. The names are
 * checked against the table; the rows are not typed, their schema is what reads them. That the query is on this table
 * is checked by `npm run check:database-queries`, not by the compiler.
 */
export function columnsOf<Table extends keyof Tables>(columns: readonly (keyof Tables[Table]["Row"] & string)[], separator = ", ") {
  return columns.join(separator) as SelectList<Table>;
}
