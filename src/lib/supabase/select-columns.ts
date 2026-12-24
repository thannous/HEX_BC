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
 * The select list of names known at run time only, such as the keys of the schema that parses the rows. The names are
 * checked against the table; the rows are not typed, their schema is what reads them.
 */
export function columnsOf<Table extends keyof Tables>(columns: readonly (keyof Tables[Table]["Row"] & string)[], separator = ", ") {
  return columns.join(separator);
}
