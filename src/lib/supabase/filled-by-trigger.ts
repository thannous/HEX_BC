import type { Database } from "@/types/database";

type Tables = Database["public"]["Tables"];

/**
 * A row to insert without the columns an insert trigger sets: the generated types require every NOT NULL column that has
 * no default. The omitted columns are named, and everything else stays checked.
 */
export function filledByTrigger<Table extends keyof Tables, Columns extends keyof Tables[Table]["Insert"]>(
  row: Omit<Tables[Table]["Insert"], Columns>,
): Tables[Table]["Insert"] {
  return row as Tables[Table]["Insert"];
}
