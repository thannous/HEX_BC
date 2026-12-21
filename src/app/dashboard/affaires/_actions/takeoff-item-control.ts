"use server";

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { affaireOwnerFilter, requireAffaireAccess } from "@/lib/affaires/access-server";
import { CONTROL_LIMIT, readMoreControls } from "@/lib/affaires/analysis-progress-jobs";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { conflict, forbidden } from "@/lib/http/api-response";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { confirmControlledItem, type ControlDecision } from "@/lib/takeoff/confirm-controlled-item-server";
import { CONTROL_HOLD, interruptedControl } from "@/lib/takeoff/control-hold";
import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { currentItemCheck } from "@/lib/takeoff/item-recheck";
import { itemCheckOffer, runItemCheck, type offerSchema } from "@/lib/takeoff/item-recheck-server";
import { readTakeoffItemForPatch } from "@/lib/takeoff/item-patch-repository";
import { batchUpdateTakeoffItems } from "@/lib/takeoff/item-patch-server";
import { requireReviewer, runItemReviewCommand } from "@/lib/takeoff/item-review-commands-server";
import { itemReviewCommandSchema } from "@/lib/takeoff/item-table-contracts";
import { loadItemLines } from "@/lib/takeoff/item-table-server";
import { getTakeoffJobDetailByIdOrThrow, normalizeTakeoffItemRow } from "@/lib/takeoff/job-read-server";
import { planReviewHref } from "@/lib/takeoff/plan-review-navigation";
import { quantityEntrySchema } from "@/lib/takeoff/quantity-entry";
import { attestedTakeoffPlanHref } from "@/lib/takeoff/review-href";
import { validNote } from "@/lib/takeoff/rules/acceptance-note";
import { assertTakeoffOperatorActionRole } from "@/lib/takeoff/server-helpers";
import { asRecord } from "@/lib/value-guards";

const address = z.object({ viewerKey: z.string().max(128), projectId: z.uuid(), jobId: z.uuid(), itemId: z.uuid(), answerId: z.uuid().optional() });
type Address = z.infer<typeof address>;
const note = z.string().trim().max(500).refine(validNote);
const measurement = z.strictObject({
  kind: z.literal("measure"), note, category: quantityEntrySchema.shape.category.exclude(["hypothesis"]),
  quantity: z.string().trim().regex(/^\d{1,9}([,.]\d{1,3})?$/).transform(value => Number(value.replace(",", "."))).pipe(z.number().positive()),
});
const decision = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("exclude"), note: note.refine(value => value !== CONTROL_HOLD) }),
  measurement.extend({ unit: z.string().trim().min(1).max(16).optional() }),
  measurement.extend({ kind: z.literal("confirm") }),
]);
const changed = "Cet ouvrage a changé ou a déjà été traité. Actualisez le suivi avant de continuer.";

export async function moreItemControlsAction(viewerKey: string, after: string) {
  return runSafeTakeoffAction(async () => {
    const context = await getAuthenticatedContext();
    const { tenantId, userId, tenantRole, supabase } = context;
    if (viewerKey !== tenantId + ":" + userId) throw forbidden("Votre session a changé. Rechargez la page.");
    assertTakeoffOperatorActionRole(tenantRole);
    await assertTakeoffEnabled(tenantId, { supabase });
    const rows = await readMoreControls({ tenantId, supabase, owner: affaireOwnerFilter(context, "read") }, z.uuid().parse(after));
    return { items: rows.slice(0, CONTROL_LIMIT), more: rows.length > CONTROL_LIMIT };
  }, "Impossible de charger les autres ouvrages. Actualisez le suivi.");
}

// Use the very same scope, permissions, eligibility and revision checks as the item workshop.
async function heldPoste(input: Address) {
  const { projectId, jobId, itemId, viewerKey, answerId } = address.parse(input);
  if (!answerId) throw conflict(changed);
  const access = await requireReviewer(projectId);
  const { tenantId, userId, tenantRole, supabase } = access.context;
  if (viewerKey !== tenantId + ":" + userId) throw forbidden("Votre session a changé. Rechargez la page.");
  assertTakeoffOperatorActionRole(tenantRole);
  await assertTakeoffEnabled(tenantId, { supabase });
  const { data: gap, error } = await supabase.from("takeoff_poste_holds").select("plan_logical_id,reason")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("job_id", jobId)
    .eq("item_id", itemId).eq("id", answerId).maybeSingle();
  if (error || !gap?.plan_logical_id || !gap.reason) throw conflict(changed);
  const scope = { kind: "plan" as const, planKey: gap.plan_logical_id };
  const { lines: [line] } = await loadItemLines(access, { scope, itemIds: [itemId] });
  const reading = line?.readings.find(r => r.planKey === scope.planKey);
  if (!line || line.itemId !== itemId || line.entry || line.wholeEntry || line.targets.answers.length !== 1 ||
    line.targets.answers[0].answerId !== answerId || reading?.answer?.answerId !== answerId ||
    reading.answer.jobId !== jobId || reading.sent || reading.entry || reading.answer.outcome !== "uncertain") throw conflict(changed);
  const updatedAt = createHash("sha256").update(JSON.stringify([scope, line.targets, line.label, line.expectedUnit])).digest("hex");
  return { scope, line, updatedAt, reason: gap.reason, file: reading.planName };
}

async function heldItem(input: Address) {
  if (input.answerId) throw conflict(changed);
  const { projectId, jobId, itemId, viewerKey } = address.parse(input);
  const { context: { tenantId, userId, tenantRole, supabase } } = await requireAffaireAccess(projectId, "write");
  if (viewerKey !== tenantId + ":" + userId) throw forbidden("Votre session a changé. Rechargez la page.");
  assertTakeoffOperatorActionRole(tenantRole);
  await assertTakeoffEnabled(tenantId, { supabase });
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, projectId, jobId });
  if (job.status !== "completed") throw conflict(changed);
  const current = await readTakeoffItemForPatch({ supabase, tenantId, jobId, itemId });
  if (!current.success) throw conflict(changed);
  const item = normalizeTakeoffItemRow(current.item);
  const reason = interruptedControl(item.metadata);
  if (!reason || !item.is_excluded || item.exclusion_reason !== CONTROL_HOLD) throw conflict(changed);
  return { jobId, projectId, job, item, reason, tenantId, userId, supabase };
}

export async function prepareItemCheckAction(input: Address, updatedAt: string) {
  return runSafeTakeoffAction(async () => {
    const scope = await heldItem(input);
    if (scope.item.updated_at !== updatedAt) throw conflict(changed);
    return itemCheckOffer(scope);
  }, "Contrôle IA indisponible sur cette instance. La vérification manuelle reste possible.");
}

export async function recheckItemAction(input: Address, updatedAt: string, offer: z.input<typeof offerSchema>) {
  return runSafeTakeoffAction(async () => runItemCheck(await heldItem(input), updatedAt, offer),
    "Résultat non confirmé. Actualisez le suivi avant de réessayer.");
}

export async function readItemControlAction(input: Address) {
  return runSafeTakeoffAction(async () => {
    if (input.answerId) {
      const { scope, line, updatedAt, file, reason } = await heldPoste(input);
      return {
        designation: line.label, reason, quantity: null, unit: line.expectedUnit, updatedAt, file, page: null, proof: null, preview: null,
        canEnter: line.eligibility.enter_quantity.eligible, canExclude: line.eligibility.set_aside.eligible, check: null, canCheck: false,
        href: `/dashboard/affaires/${input.projectId}/takeoff?poste=${line.itemId}&plan=${scope.planKey}&lecture=${input.jobId}`,
      };
    }
    const { jobId, projectId, job, item, reason, userId } = await heldItem(input);
    const check = currentItemCheck(item);
    const doc = asRecord(item.metadata.source_document);
    const file = z.uuid().safeParse(doc?.plan_file_id);
    const preview = item.source_page && doc?.kind === "plan_file" && file.success
      ? attestedTakeoffPlanHref(jobId, file.data) : null;
    return {
      preview,
      check: check && { state: check.state, quantity: check.quantity, unit: check.unit, evidence: check.evidence },
      canCheck: job.created_by === userId && !!item.source_page && asRecord(item.metadata.source_document)?.kind === "plan_file",
      designation: item.designation, reason, quantity: item.quantity, unit: item.unit, updatedAt: item.updated_at,
      file: item.source_file_name, page: item.source_page, canEnter: true, canExclude: true,
      proof: item.evidence?.split(/(?:^| · )Contrôle indépendant /)[0] || null,
      href: planReviewHref({ projectId, jobId, versionId: job.estimate_version_id,
        selectionKey: "job:" + jobId, returnQuery: "", itemId: item.id }),
    };
  }, "Impossible de charger cet ouvrage. Actualisez le suivi.");
}

export async function decideItemControlAction(input: Address, updatedAt: string, value: z.input<typeof decision>) {
  return runSafeTakeoffAction(async (): Promise<ControlDecision> => {
    const answer = decision.parse(value);
    if (input.answerId) {
      if (answer.kind === "confirm") throw conflict(changed);
      const current = await heldPoste(input);
      if (updatedAt !== current.updatedAt) throw conflict(changed);
      const { line, scope } = current;
      const gesture = answer.kind === "exclude" ? "set_aside" : "enter_quantity";
      if (!line.eligibility[gesture].eligible) throw conflict(changed);
      const result = await runItemReviewCommand(input.projectId, itemReviewCommandSchema.parse({
        command_version: 1, intent_key: randomUUID(), scope, targets: [line.targets], gesture,
        ...answer.kind === "exclude" ? { reason: "reading_error", note: answer.note } : {
          values: [{ item_id: line.itemId, quantity: answer.quantity, unit: line.expectedUnit || answer.unit }],
          entry: { category: answer.category, note: answer.note },
        },
      }));
      if (result.applied.length !== 1 || result.applied[0].itemId !== line.itemId) throw conflict(changed);
      return { status: "saved", message: answer.kind === "exclude" ? "Poste écarté sur ce plan." : "Quantité enregistrée sur ce plan. Aucun envoi au devis." };
    }
    const { jobId, item, userId } = await heldItem(input);
    if (item.updated_at !== updatedAt) throw conflict(changed);
    if (currentItemCheck(item)?.state === "running") throw conflict("Le contrôle IA est en cours. Attendez son résultat.");
    if (answer.kind === "confirm") return confirmControlledItem({ jobId, item, userId, answer });
    // An older tab asking only to save must never implicitly accept the quantity.
    const result = await batchUpdateTakeoffItems(jobId, { items: [{
      item_id: item.id, updated_at: updatedAt,
      fields: answer.kind === "exclude" ? { is_excluded: true, exclusion_reason: answer.note } : {
        quantity: answer.quantity, quantity_entry: { category: answer.category, note: answer.note }, is_excluded: false,
      },
    }] });
    if (result.succeeded !== 1) throw conflict(changed);
    return { status: "saved", message: answer.kind === "exclude" ? "Ouvrage écarté." : "Quantité enregistrée. Elle reste à valider dans la revue." };
  }, "Vérifiez la quantité et le justificatif avant de réessayer.");
}
