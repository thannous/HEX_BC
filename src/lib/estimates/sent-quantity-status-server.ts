import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { lengthFactor, roundedMeasure } from "@/lib/takeoff/page-replacement";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import { isRecord } from "@/lib/value-guards";
import type { Database } from "@/types/database";
import type { EstimateLineTruth } from "./line-truth";

type Status = EstimateLineTruth["qtyStatus"];
type Line = { quantity: number | null; unit_code: string | null };
type Part = {
  quantity: number;
  unit_code: string;
  kind: string;
  entry_id: string | null;
  entry_revision: number | null;
  item_id: string;
  plan_logical_id: string;
};
type Entry = Pick<Database["public"]["Tables"]["takeoff_item_entries"]["Row"],
  "id" | "item_id" | "plan_logical_id" | "revision" | "category" | "included">;

const measured: Status = {
  code: "measured", label: "Qté métrée", detail: "Quantité issue d'un métré sur plans.",
};
const uncertain: Status = {
  code: "to_confirm", label: "À vérifier", detail: "Vérifiez la quantité et ses justificatifs dans le métré.",
};
const entered: Status = {
  code: "to_confirm", label: "Saisie", detail: "La quantité comprend une saisie manuelle au métré.",
};
const hypothesis: Status = {
  code: "hypothesis", label: "Hypothèse", detail: "Une hypothèse figure parmi les apports du métré. Vérifiez-la avant remise.",
};

// A line may combine several plans. Never infer the historical basis from a later edit.
export function sentQuantityStatus(line: Line, parts: Part[], entries: Map<string, Entry>): Status {
  let status = measured;
  for (const part of parts) {
    if (part.kind === "measured" || part.kind === "verified_count") continue;
    const entry = part.entry_id && entries.get(part.entry_id);
    if (part.kind !== "entered" || !entry || !entry.included || entry.revision !== part.entry_revision ||
        entry.item_id !== part.item_id || entry.plan_logical_id !== part.plan_logical_id) {
      status = uncertain;
    } else if (entry.category === "hypothesis") {
      return hypothesis;
    } else if (status === measured) {
      status = entered;
    }
  }
  if (status !== measured) return status;
  const unit = normalizeMeasurementUnit(line.unit_code).unitCode;
  if (!unit || !parts.length || parts.some(part => part.unit_code !== unit)) return uncertain;
  // A manual override or another contribution can leave a different quantity on the line.
  const raw = parts.reduce((sum, part) => sum + Math.round(part.quantity * 1000), 0) / 1000;
  const retained = roundedMeasure(raw, lengthFactor({ unit_code: unit, description: null }));
  return line.quantity === retained && line.unit_code
    ? { ...measured, measurement: { quantity: retained, unit: line.unit_code } }
    : uncertain;
}

/** Read the live journal under the editor's session. No notes or user data enter the estimate. */
export async function readSentQuantityStatuses(input: {
  supabase: SupabaseClient<Database>;
  tenantId: string;
  projectId: string;
  targetVersionId: string;
  items: Array<Line & { id: string; source_metadata?: unknown }>;
}) {
  const result = new Map<string, Status>();
  for (const item of input.items) {
    if (isRecord(item.source_metadata) && item.source_metadata.takeoff_item_send) result.set(item.id, uncertain);
  }
  if (!result.size) return result;
  const scope = { tenant_id: input.tenantId, project_id: input.projectId };
  // An unavailable journal should not prevent editing the estimate or certify a quantity as measured.
  try {
    const parts = await readAllRows(() => input.supabase.from("takeoff_item_send_parts")
      .select("id,kind,quantity,unit_code,entry_id,entry_revision,item_id,plan_logical_id,target:takeoff_item_send_targets!inner(estimate_item_id)", { count: "exact" })
      .match(scope).eq("version_id", input.targetVersionId).eq("state", "live"));
    if (parts.error || !parts.data) return result;
    const byLine = new Map<string, Part[]>();
    const ids = new Set<string>();
    for (const part of parts.data) {
      const line = part.target?.estimate_item_id;
      if (!line || !result.has(line)) continue;
      const group = byLine.get(line) ?? [];
      group.push(part);
      byLine.set(line, group);
      if (part.entry_id) ids.add(part.entry_id);
    }
    const entries = await readAllRowsInChunks([...ids], chunk => input.supabase.from("takeoff_item_entries")
      .select("id,item_id,plan_logical_id,revision,category,included", { count: "exact" }).match(scope).in("id", chunk));
    if (entries.error || !entries.data) return result;
    const byId = new Map(entries.data.map(row => [row.id, row]));
    for (const line of input.items) {
      const group = byLine.get(line.id);
      if (group) result.set(line.id, sentQuantityStatus(line, group, byId));
    }
  } catch {
    // Includes partial pagination or a journal changing while the editor opens.
    return result;
  }
  return result;
}
