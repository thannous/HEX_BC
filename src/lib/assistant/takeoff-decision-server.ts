import "server-only";
import { readVerticalLineSources } from "@/lib/takeoff/vertical-line-source-server";
import { describeVerticalProof } from "@/lib/takeoff/vertical-line-source";
import { isRecord } from "@/lib/value-guards";

import { z } from "zod";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { assertEstimateVersionUnchanged } from "@/lib/estimates/read-all-items-server";
import { mapSupabaseError } from "@/lib/http/api-response";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { resolveItemDetailPlan } from "@/lib/takeoff/item-detail-plan-server";
import { loadItemLines } from "@/lib/takeoff/item-table-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";

import type { AssistantDocumentLedger } from "./document-citations";
import { AssistantToolError, isUserFacingRefusal } from "./loop";

import type { assistantTakeoffDecisionInput } from "./takeoff-decision-contract";

const writtenLine = z.object({
  estimate_item_id: z.uuid(), item_id: z.uuid(), target_key: z.string(),
});
const confirmedTarget = z.object({
  key: z.string(), item_id: z.uuid(), quantity_after: z.number(), unit_code: z.string(),
  quantity: z.object({ reference: z.number().nullable(), measured: z.number(), retained: z.number(), kept_entry: z.boolean() }),
});
const receiptResult = z.object({ lines: z.array(writtenLine) });
const receiptPlan = z.object({ targets: z.array(confirmedTarget) });
const revisionResult = z.object({ lines: z.array(z.object({
  estimate_item_id: z.uuid(), item_id: z.uuid(), quantity_after: z.number().nullable(), unit_code: z.string().optional(),
})) });
const redistributionResult = z.object({ destinations: z.array(z.object({ target_id: z.uuid(), line_id: z.uuid(), quantity: z.number() })) });
type ReportOperation = {
  id: string;
  date: string;
  type: "report" | "copie" | "correction" | "redistribution";
  quantity: number | null;
  unit: string;
};

const NO_RECEIPT = { report: null, message: "Aucun report par poste vérifiable pour cette ligne." };

const readError = (error: Parameters<typeof mapSupabaseError>[0]) =>
  mapSupabaseError(error, "Impossible de relire le report du métré.");

/** The confirmed report is durable evidence even when the question is asked in a new conversation. */
export async function readAssistantTakeoffDecision(
  projectId: string,
  { versionId, lineId }: z.infer<typeof assistantTakeoffDecisionInput>,
  documents: AssistantDocumentLedger,
  output: "voice" | undefined = undefined,
) {
  versionId = versionId.toLowerCase();
  lineId = lineId.toLowerCase();
  const { project, context } = await requireAffaireAccess(projectId, "read");
  const { supabase, tenantId } = context;
  const scope = { tenant_id: tenantId, project_id: project.id };
  if (!await isTakeoffEnabled(tenantId, { supabase })) return NO_RECEIPT;

  const version = await supabase.from("estimate_versions")
    .select("id,tenant_id,project_id,status,updated_at,content_revision")
    .match(scope).eq("id", versionId).maybeSingle();
  if (version.error) throw readError(version.error);
  if (!version.data) throw new AssistantToolError("Ce devis est introuvable dans cette affaire.");

  const [line, target] = await Promise.all([
    supabase.from("estimate_items").select("quantity,unit_code,source_metadata")
      .eq("tenant_id", tenantId).eq("version_id", versionId).eq("item_type", "line").eq("id", lineId).maybeSingle(),
    supabase.from("takeoff_item_send_targets").select("id,item_id,unit_code")
      .match(scope).eq("version_id", versionId).eq("estimate_item_id", lineId).maybeSingle(),
  ]);
  if (line.error) throw readError(line.error);
  if (target.error) throw readError(target.error);
  if (!line.data) throw new AssistantToolError("Cette ligne est introuvable dans ce devis.");
  if (!target.data) return NO_RECEIPT;

  if (isRecord(line.data.source_metadata) && line.data.source_metadata.takeoff_item_send) {
    const proofs = await readVerticalLineSources(supabase,tenantId,project.id,versionId,[lineId]);
    const proof = proofs.get(lineId);
    if (proof) {
      await assertEstimateVersionUnchanged({ supabase, version: version.data });
      return { report: describeVerticalProof(proof), devis: { quantite_actuelle: proof.quantity, unite: proof.unit } };
    }
  }

  const { id: targetId, item_id: itemId, unit_code: targetUnit } = target.data;

  // Read the line's latest operation separately from the contribution still feeding it.
  const part = await supabase.from("takeoff_item_send_parts")
    .select("receipt_id,job_id,answer_id,plan_logical_id,pages,kind,decision_revision,entry_revision,marks_revision,quantity,unit")
    .match(scope).eq("version_id", versionId).eq("target_id", targetId).eq("item_id", itemId)
    .eq("state", "live").order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
  if (part.error) throw readError(part.error);
  if (!part.data) return NO_RECEIPT;
  const contribution = part.data;

  const [receipt, redistribution, correction, actual, proof, selectRevision, otherParts] = await Promise.all([
    supabase.from("takeoff_item_send_receipts").select("id,write_plan,result,created_at,command_kind")
      .match(scope).eq("version_id", versionId).eq("id", contribution.receipt_id).maybeSingle(),
    supabase.from("takeoff_item_send_receipts").select("id,result,created_at")
      .match(scope).eq("version_id", versionId).eq("command_kind", "redistribute")
      .contains("result", { destinations: [{ target_id: targetId, line_id: lineId }] })
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("takeoff_item_send_receipts").select("id,result,created_at")
      .match(scope).eq("version_id", versionId).eq("command_kind", "revise")
      .contains("result", { lines: [{ estimate_item_id: lineId, item_id: itemId }] })
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
    loadItemLines({ project, context }, { scope: { kind: "plan", planKey: contribution.plan_logical_id }, itemIds: [itemId] }),
    resolveItemDetailPlan(project.id, {
      itemId, jobId: contribution.job_id, planKey: contribution.plan_logical_id, source: null,
    }).catch((error: unknown) => {
      if (isUserFacingRefusal(error)) return null;
      throw error;
    }),
    readPlanRevisionSelection(context, project.id),
    supabase.from("takeoff_item_send_parts").select("id")
      .match(scope).eq("version_id", versionId).eq("target_id", targetId).eq("state", "live")
      .neq("answer_id", contribution.answer_id).limit(1),
  ]);
  for (const result of [receipt, redistribution, correction, otherParts]) if (result.error) throw readError(result.error);
  if (!receipt.data) return NO_RECEIPT;

  const written = receipt.data.command_kind === "send" ? receiptResult.safeParse(receipt.data.result).data?.lines.find((entry) =>
    entry.estimate_item_id === lineId && entry.item_id === itemId) : undefined;
  const reported = written ? receiptPlan.safeParse(receipt.data.write_plan).data?.targets.find((entry) =>
    entry.key === written.target_key && entry.item_id === itemId) : undefined;
  const moved = redistributionResult.safeParse(redistribution.data?.result).data?.destinations.find((destination) =>
    destination.target_id === targetId && destination.line_id === lineId);
  const revised = revisionResult.safeParse(correction.data?.result).data?.lines.find((entry) =>
    entry.estimate_item_id === lineId && entry.item_id === itemId);

  const operations: ReportOperation[] = [];
  if (reported) operations.push({ id: receipt.data.id, date: receipt.data.created_at, type: "report",
    quantity: reported.quantity_after, unit: reported.unit_code });
  if (receipt.data.command_kind === "copy") operations.push({ id: receipt.data.id, date: receipt.data.created_at,
    type: "copie", quantity: null, unit: targetUnit });
  if (moved && redistribution.data) operations.push({ id: redistribution.data.id, date: redistribution.data.created_at,
    type: "redistribution", quantity: moved.quantity, unit: targetUnit });
  if (revised && correction.data) operations.push({ id: correction.data.id, date: correction.data.created_at,
    type: "correction", quantity: revised.quantity_after, unit: revised.unit_code ?? targetUnit });
  const latest = operations.sort((left, right) => Date.parse(right.date) - Date.parse(left.date) || right.id.localeCompare(left.id))[0];
  if (!latest) return NO_RECEIPT;
  const quantities = latest.type === "report" ? reported?.quantity : undefined;

  const fileId = proof?.plan.planFileId ?? null;
  const source = fileId
    ? await supabase.rpc("read_takeoff_plan_location_source", { p_project_id: project.id, p_plan_file_id: fileId })
    : { data: null, error: null };
  if (source.error) throw readError(source.error);

  const revisionIssues = fileId && proof ? selectRevision({
    document_id: fileId, document_name: proof.plan.name, revision: null, logical_document_id: contribution.plan_logical_id,
    content_hash: proof.plan.contentSha256, source_version: proof.plan.generation ?? "",
  }) : [];
  const replacement = revisionIssues.find(({ issue }) => issue === "replaced")?.other;
  const currentLine = actual.lines[0];
  const reading = currentLine?.readings.find(({ planKey }) => planKey === contribution.plan_logical_id);
  const copyCurrent = source.data?.[0]?.current_copy;
  const marksChanged = contribution.kind === "verified_count" && reading?.verifiedMarks !== undefined &&
    reading.verifiedMarks.revision !== contribution.marks_revision;
  const decision = reading?.decision;
  const acceptanceChanged = decision?.kind === "set_aside" || (contribution.kind !== "entered" &&
    (decision?.kind !== "accepted" || decision.revision !== contribution.decision_revision));
  // A verified count certifies its entry through the effective acceptance. Its part stores no entry revision.
  const entryChanged = contribution.kind !== "verified_count" && (currentLine?.entry?.revision ?? null) !== contribution.entry_revision;
  const reviewChanged = reading?.answer?.answerId === contribution.answer_id &&
    (acceptanceChanged || entryChanged || Boolean(currentLine?.wholeEntry));
  const reviewRequired = revisionIssues.length > 0 || copyCurrent === false || Boolean(reading?.attempt) ||
    Boolean(reading?.answer && reading.answer.answerId !== contribution.answer_id) || marksChanged || reviewChanged;
  const page = contribution.pages.find((value) =>
    proof?.reading?.answer?.scopePages.includes(value) && (proof.plan.pageCount === null || value <= proof.plan.pageCount));
  await assertEstimateVersionUnchanged({ supabase, version: version.data });

  const attestedPage = contribution.kind !== "entered" && proof?.document.kind === "attested" ? page ?? null : null;
  const citation = output !== "voice" && attestedPage !== null && fileId && proof
    ? documents.recordPlanProof({ jobId: contribution.job_id, fileId, page: attestedPage, name: proof.plan.name })
    : null;
  let cause = "Le report s’appuie sur la mesure confirmée.";
  if (contribution.kind === "entered") {
    const entry = currentLine?.entry;
    const cameFromDpgf = entry?.revision === contribution.entry_revision && entry?.category === "dpgf_cctp"
      && /^Source DPGF(?: ·|$)/u.test(entry.note ?? "");
    cause = cameFromDpgf ? "Le report reprend une quantité confirmée dont l’origine indiquée est la DPGF."
      : "Le report a repris une quantité saisie par le métreur.";
  }
  if (contribution.kind === "verified_count") cause = "Le report s’appuie sur les repères vérifiés et confirmés.";
  if (quantities && quantities.reference === quantities.retained && quantities.reference > quantities.measured) {
    cause = "La référence DPGF a été retenue lors du report.";
  }
  if (quantities?.kept_entry) cause = "Saisie du devis conservée lors du report.";

  const sourceCurrent = attestedPage !== null && copyCurrent === true && reading?.answer && otherParts.data?.length === 0;
  return {
    report: { date: latest.date, operation: latest.type,
      unite: latest.unit, dpgf: quantities?.reference ?? null,
      mesure: contribution.kind === "entered" ? null : quantities?.measured ?? null,
      retenue: quantities?.retained ?? null, quantite_ecrite: latest.quantity,
      motif: cause, apport: { quantite: contribution.quantity, unite: contribution.unit, nature: contribution.kind } },
    devis: { quantite_actuelle: line.data.quantity, unite: line.data.unit_code },
    source: {
      etat: reviewRequired ? "à revoir" : sourceCurrent ? "actuelle" : "à vérifier",
      plan: proof?.plan.name.slice(0, 140) ?? null, page: attestedPage, citation,
      remplacement: replacement ? { plan: replacement.document_name.slice(0, 140), indice: replacement.revision } : null,
    },
  };
}
