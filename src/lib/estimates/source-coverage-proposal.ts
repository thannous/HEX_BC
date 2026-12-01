import "server-only";

import { z } from "zod";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import {
  coverageTargetsSchema, coverageTreatmentSchema, type CoverageTargetFact, type CoverageWorkspace,
} from "@/lib/estimates/source-coverage-contracts";

/**
 * What the address of the requirements page may preselect for the requirement it opens (TI-743): a treatment in the
 * decision form and a line proposed in the target picker. Neither is saved or prepared: the member still links,
 * justifies, verifies, prepares and confirms with the review's own controls. An address with any part invalid,
 * unknown or not fitting the opened requirement and estimate is dropped whole, never applied in part.
 */
export type CoverageProposal = {
  requirementId: string;
  treatment: Exclude<z.infer<typeof coverageTreatmentSchema>, "unresolved">;
  target: { id: string; title: string; fact: Extract<CoverageTargetFact, { kind: "line" }> } | null;
};

const proposedTreatment = coverageTreatmentSchema.exclude(["unresolved"]);
const LINE_TREATMENTS = new Set(["priced", "included"]);
const single = (value: string | string[] | undefined) => typeof value === "string" ? value : undefined;
const TARGET_PAGES = 3;

/** The line with `id` among this estimate's lines, through the review's own target read and the member's rights. */
async function proposedLine(auth: AuthenticatedTenantContext, versionId: string, id: string, signal: AbortSignal) {
  const { data: item, error } = await auth.supabase.from("estimate_items").select("id, title")
    .eq("id", id).eq("version_id", versionId).eq("tenant_id", auth.tenantId).eq("item_type", "line").abortSignal(signal).maybeSingle();
  if (error || !item?.title) return null;
  let after: string | null = null;
  for (let page = 0; page < TARGET_PAGES; page += 1) {
    const { data, error: targetError } = await auth.supabase.rpc("get_estimate_source_coverage_targets", {
      p_version_id: versionId, p_kind: "line", p_search: item.title.slice(0, 200), p_limit: 100, ...(after ? { p_after_id: after } : {}),
    }).abortSignal(signal);
    const targets = coverageTargetsSchema.safeParse(data);
    if (targetError || !targets.success) return null;
    const option = targets.data.items.find((entry) => entry.id === id);
    if (option?.fact?.kind === "line") return { id, title: option.title, fact: option.fact };
    after = targets.data.nextAfterId;
    if (!after) return null;
  }
  return null;
}

export async function readSourceCoverageProposal(auth: AuthenticatedTenantContext, workspace: CoverageWorkspace, params: {
  treatment?: string | string[]; targetKind?: string | string[]; targetId?: string | string[];
}, signal: AbortSignal = AbortSignal.timeout(15_000)): Promise<CoverageProposal | null> {
  const requirement = workspace.selectedRequirement;
  // Only a requirement still to arbitrate, opened by its own address, in a review this member may write.
  if (!requirement || requirement.archived || requirement.treatment !== "unresolved" || !workspace.canWrite) return null;
  const treatment = proposedTreatment.safeParse(single(params.treatment));
  if (!treatment.success) return null;
  // An address is applied whole or not at all: a treatment without a line comes alone; « Chiffré » and « Inclus
  // ailleurs » come with one line of this estimate that the requirement does not link yet.
  if (!LINE_TREATMENTS.has(treatment.data)) {
    return params.targetKind === undefined && params.targetId === undefined
      ? { requirementId: requirement.id, treatment: treatment.data, target: null } : null;
  }
  const targetId = z.uuid().safeParse(single(params.targetId));
  if (single(params.targetKind) !== "line" || !targetId.success) return null;
  if (requirement.links.some((link) => link.kind === "line" && link.itemId === targetId.data)) return null;
  const target = await proposedLine(auth, workspace.versionId, targetId.data, signal);
  return target ? { requirementId: requirement.id, treatment: treatment.data, target } : null;
}
