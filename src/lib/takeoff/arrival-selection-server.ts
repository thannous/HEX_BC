import "server-only";

import { z } from "zod";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { requireEstimateEngineVersion, usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { calculateEstimateBreakdownForItems, calculateEstimateV3SnapshotForItems } from "@/lib/estimates/version-totals";
import { takeoffExactDestinationKey, unitPriceFromLegacyBreakdown } from "@/lib/takeoff/financial-review";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import type { Supabase } from "@/lib/takeoff/processing-context";
import { haveComparableQuantities } from "@/lib/takeoff/quantity-compatibility";
import { evaluateTakeoffArrivalCandidates } from "@/lib/takeoff/rules/recompute-server";
import type { Database } from "@/types/database";

type Version = Database["public"]["Tables"]["estimate_versions"]["Row"];
type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

/** The same price and amount the review reads from the estimate's pinned engine. */
export async function readTakeoffDraftPrices(scope: {
  supabase: Supabase; tenantId: string; projectUserId: string; version: Version; lineItems: EstimateItem[];
}) {
  const amounts = new Map<string, number>();
  const unitPrices = new Map<string, number | null>();
  if (usesSaleCoefficients(requireEstimateEngineVersion(scope.version))) {
    const result = await calculateEstimateV3SnapshotForItems(scope);
    for (const line of result.breakdown.lines) {
      amounts.set(line.id, line.line_total_ht_cents);
      unitPrices.set(line.id, line.pu_ht_cents);
    }
  } else {
    const result = await calculateEstimateBreakdownForItems(scope);
    const quantities = new Map(scope.lineItems.map(item => [item.id, item.quantity]));
    for (const [id, line] of result.lineById) {
      amounts.set(id, line.saleNetHtCents);
      unitPrices.set(id, unitPriceFromLegacyBreakdown(quantities.get(id) ?? null, line.puNetHtCents));
    }
  }
  return { amounts, unitPrices };
}

const candidateSchema = z.object({
  id: z.uuid(), designation: z.string(), unit: z.string(), quantity: z.number(),
});

/** A missing or changed price or rule snapshot leaves the already-published rows waiting for review. */
export async function applyTakeoffArrivalSelection(input: {
  supabase: Supabase; job: Pick<TakeoffJobProcessingRow, "id" | "tenant_id" | "project_id" | "estimate_version_id">;
}) {
  const { supabase, job } = input;
  const { estimate_version_id: versionId, tenant_id: tenantId, project_id: projectId } = job;
  if (!versionId || !projectId) return;
  try {
    const [versionRead, projectRead] = await Promise.all([
      supabase.from("estimate_versions").select("*").eq("id", versionId).eq("tenant_id", tenantId)
        .eq("project_id", projectId).eq("status", "draft").maybeSingle(),
      supabase.from("estimate_projects").select("user_id").eq("id", projectId).eq("tenant_id", tenantId).single(),
    ]);
    if (versionRead.error || projectRead.error) throw new Error("Impossible de lire le devis rattaché.");
    if (!versionRead.data || !projectRead.data) return;
    const version = versionRead.data;
    const lineItems = await readAllEstimateItems({ supabase, tenantId, versionId, fresh: true });
    const destinations = new Map<string, EstimateItem[]>();
    for (const line of lineItems) {
      // DPGF uses its own review decisions and persisted links. A title alone does not attach a DPGF reading.
      if (line.item_type !== "line" || line.source_provider === "dpgf") continue;
      const key = takeoffExactDestinationKey(line.title, line.unit_code ?? line.description ?? "");
      const matches = destinations.get(key) ?? [];
      matches.push(line);
      destinations.set(key, matches);
    }
    if (destinations.size === 0) return;
    const { unitPrices } = await readTakeoffDraftPrices({ supabase, tenantId, projectUserId: projectRead.data.user_id,
      version, lineItems });
    const matched = new Map<string, string>();
    const proof = await evaluateTakeoffArrivalCandidates({ supabase, tenantId, versionId, jobId: job.id, select(rows) {
      for (const source of z.array(candidateSchema).parse(rows)) {
        const lines = destinations.get(takeoffExactDestinationKey(source.designation, source.unit));
        if (lines?.length !== 1) continue;
        const line = lines[0];
        const price = unitPrices.get(line.id);
        if (line.pricing_status !== "priced" || price === undefined || price === null
          || !Number.isSafeInteger(price) || price <= 0) continue;
        if (haveComparableQuantities(source, { designation: line.title, quantity: line.quantity ?? 0,
          unit: line.unit_code ?? line.description ?? "" })) matched.set(source.id, line.id);
      }
      return new Set(matched.keys());
    } });
    if (!proof || matched.size === 0) return;
    await assertEstimateVersionUnchanged({ supabase, version });
    const { error } = await supabase.rpc("apply_takeoff_arrival_selection", {
      p_tenant_id: tenantId, p_job_id: job.id, p_version_id: versionId, p_version_revision: version.content_revision,
      p_version_updated_at: version.updated_at, p_rule_stamp: proof.stamp,
      p_candidates: [...matched].map(([item_id, line_id]) => ({ item_id, line_id, fixed_rules_clear: proof.clearIds.has(item_id) })),
    });
    if (error) throw error;
  } catch {
    console.warn("takeoff.arrival_selection.unavailable", { job_id: job.id });
  }
}
