import "server-only";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "./errors";
import { takeoffModuleDefault } from "./feature-flags";
import { assertPreparationProjectAccess } from "./preparation-repository";
import { verticalPreviewLine, verticalPreviewRequest, verticalReceipt, type VerticalConfirmRequest } from "./vertical-send-contracts";
import { verticalSendPrices } from "./vertical-send-prices";
import { itemSendSectionPath } from "./item-send-plan";

function failed(error: { code: string; message: string }): never {
  if (error.code === "42501") throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN,
    message: "L’envoi au devis demande le droit de modifier le métré de cette affaire." });
  if (["40P01","55P03","40001","55000","23505","22003"].includes(error.code)) {
    const messages: Record<string,string> = {
      VERTICAL_SEND_LEASE: "Réservez le brouillon avant de confirmer.",
      VERTICAL_SEND_REQUEST_CONFLICT: "Cette intention a déjà servi pour une autre confirmation.",
      VERTICAL_SEND_AMOUNT_CHANGED: "Le montant calculé a changé. Relisez les centimes de l’aperçu.",
      VERTICAL_SEND_DRAFT: "Choisissez un brouillon ouvert du moteur 3.",
    };
    throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, retryable: true,
      message: messages[error.message] ?? "Le devis ou le métré a changé. Relisez l’aperçu et réessayez." });
  }
  throw mapSupabaseError(error, "Impossible de vérifier l’envoi des liaisons verticales.");
}

async function sendContext(projectId: string) {
  const ctx = await getAuthenticatedContext();
  await assertPreparationProjectAccess(ctx, projectId, true);
  return { ctx, args: { p_project: projectId, p_tenant: ctx.tenantId, p_actor: ctx.userId, p_module: takeoffModuleDefault() } };
}

const plannedLine = verticalPreviewLine.extend({
  with_dpgf: z.boolean(), list_sections: z.array(z.object({ id:z.string(),title:z.string() })).nullable(),
  compartment: z.string(),
});

export async function previewVerticalSend(projectId: string, input: z.infer<typeof verticalPreviewRequest>) {
  const { ctx, args } = await sendContext(projectId);
  const { data, error } = await ctx.supabase.from("estimate_versions").select("id,title,version_number,currency")
    .match({ project_id: projectId, tenant_id: ctx.tenantId, status: "draft", calc_engine_version: 3 })
    .is("seal_hash",null).order("version_number");
  if (error) failed(error);
  const versions = data.map(v => ({ id:v.id, label: `V${v.version_number}${v.title ? " · "+v.title : ""}`, currency:v.currency }));
  const version = input.version_id ?? (versions.length === 1 ? versions[0].id : null);
  if (!version) return { versions, version_id: null, lines: [], amounts: null, digest: null };
  const { data: payload, error: previewError } = await createServiceRoleClient().rpc("preview_takeoff_vertical_send",
    { ...args, p_version: version, p_choices: input.choices });
  if (previewError) failed(previewError);
  const preview = z.object({ digest: z.string(), pricing: z.unknown(), plan: z.object({ lines:z.array(plannedLine) }) }).parse(payload);
  for (const line of preview.plan.lines) {
    const expected = itemSendSectionPath(line.list_sections ?? [], { key:line.compartment, label:"Non réparti" },line.with_dpgf);
    if (expected.some((step,index) => line.sections[index]?.key !== step.key || line.sections[index]?.title !== step.title)
      || expected.length !== line.sections.length) failed({code:"40001",message:"VERTICAL_SEND_STALE"});
  }
  const lines = preview.plan.lines.map(line => verticalPreviewLine.parse(line));
  try {
    return { versions, version_id: version, lines, digest: preview.digest, amounts: verticalSendPrices(preview.pricing,lines) };
  } catch {
    failed({ code:"22003", message:"VERTICAL_SEND_AMOUNT_CHANGED" });
  }
}

export async function confirmVerticalSend(projectId: string, input: VerticalConfirmRequest) {
  const { args } = await sendContext(projectId);
  const { data, error } = await createServiceRoleClient().rpc("confirm_takeoff_vertical_send", {
    ...args, p_version:input.version_id, p_choices:input.choices, p_digest:input.digest, p_request:input.request_id, p_amounts:input.amounts,
  });
  if (error) failed(error);
  return verticalReceipt.parse(data);
}
