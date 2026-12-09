import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("takes every DDL table lock in writer order before the first schema change", () => {
  const file = readdirSync("supabase/migrations").find(name => name.endsWith("_takeoff_vertical_quote.sql"));
  const sql = readFileSync("supabase/migrations/" + file, "utf8");
  const preamble = sql.split(/\b(?:alter|create)\s+table\b/i)[0];
  const locked = [...preamble.matchAll(/lock table\s+([\s\S]*?)\s+in\s+\w+(?:\s+\w+)*\s+mode/gi)]
    .flatMap(match => match[1].split(",").map(relation => relation.trim()));
  expect(locked).toEqual(["public.estimate_versions", "public.takeoff_item_vertical_parts",
    "public.takeoff_item_send_targets", "public.takeoff_item_send_receipts"]);
});
