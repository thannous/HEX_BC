"use server";

import { z } from "zod";
import { normalizeEstimateCurrency } from "@/lib/money";
import { requireEstimateEngineVersion } from "../engine/capabilities";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "../read-all-items-server";
import { getAuthenticatedContext, getEditorVersionAccessOrThrow } from "../server-context";
import { assertCanWriteEstimateWorkflows } from "../write-access";
import { readMeasurements } from "./measurements-server";
import { collectSupplies } from "./needs";
import { priceBook } from "./price-book-server";
import { resolveEstimateBatchMaxOperations } from "../batch";
import { workspaceSchema } from "./drafts";

// Only the version id comes from the browser. No project, user, price id or destination is accepted.
export async function readSupplyConsultation(versionId: string) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const { version, project } = await getEditorVersionAccessOrThrow(supabase, z.uuid().parse(versionId), context);
  if (project.is_archived || version.status !== "draft" || requireEstimateEngineVersion(version) !== 3)
    throw new Error("Brouillon V3 requis.");
  const items = await readAllEstimateItems({ supabase, tenantId, versionId, fresh: true });
  const currency = normalizeEstimateCurrency(version.currency ?? "EUR");
  if (!currency) throw new Error("Devise du devis inconnue.");
  const [book, takeoff] = await Promise.all([
    priceBook(context, items, currency),
    readMeasurements(context, project.id, versionId),
  ]);
  await assertEstimateVersionUnchanged({ supabase, version });
  return { maxOperations: resolveEstimateBatchMaxOperations(), scope: [tenantId, userId, versionId].join("/"), currency, today: book.today, note: takeoff.note,
    groups: collectSupplies(items, takeoff.measures, book) };
}

export async function readMyConsultationTemplate(scope: string) {
  const { readConsultationTemplates } = await import("@/lib/material-requests/consultation-templates-server");
  const { templateInForce } = await import("@/lib/material-requests/consultation-template-contracts");
  return templateInForce(await readConsultationTemplates(scope.split("/").slice(0, 2).join("/")));
}

export async function readAcceptedConsultation(versionId: string, expectedAccount: string) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, userId, tenantId } = context;
  const { version, project } = await getEditorVersionAccessOrThrow(supabase, z.uuid().parse(versionId), context);
  if (expectedAccount !== tenantId + "/" + userId || project.is_archived || version.status !== "accepted" || requireEstimateEngineVersion(version) !== 3)
    throw new Error("Devis accepté requis.");
  const { data, error } = await supabase.from("supplier_consultation_workspaces").select("workspace")
    .match({ user_id: userId, version_id: version.id, project_id: project.id, tenant_id: tenantId }).maybeSingle();
  if (error) throw new Error("Lecture de l’historique impossible.");
  return data ? workspaceSchema.parse(data.workspace).batches : [];
}
