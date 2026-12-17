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
  return { scope: [tenantId, userId, versionId].join("/"), currency, today: book.today, note: takeoff.note,
    groups: collectSupplies(items, takeoff.measures, book) };
}

export async function consultationVersions(projectId: string) {
  const { supabase, tenantId, userId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);
  const query = supabase.from("estimate_versions")
    .select("id, version_number, estimate_projects!inner(user_id,is_archived)")
    .eq("tenant_id", tenantId).eq("project_id", z.uuid().parse(projectId))
    .eq("estimate_projects.is_archived", false).eq("status", "draft").eq("calc_engine_version", 3)
    .order("version_number", { ascending: false });
  if (tenantRole !== "admin") query.eq("estimate_projects.user_id", userId);
  const { data, error } = await query;
  if (error) throw new Error("Lecture des versions impossible.");
  return data.map(v => ({ id: v.id, number: v.version_number }));
}
