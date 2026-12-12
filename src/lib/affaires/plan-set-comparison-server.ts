import "server-only";

import { createHash } from "node:crypto";
import { canWriteAffaireItemList, requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { readFrozenQuote } from "./accepted-quote-server";
import { comparisonEstimateLines } from "@/lib/affaires/plan-comparison-estimate-lines";
import {
  comparisonDraftError, planComparisonDraftSchema, planComparisonSaveSchema,
  type ComparisonSelection,
} from "@/lib/affaires/plan-set-comparison";
import { requireEstimateEngineVersion, usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { badRequest, conflict, forbidden, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { normalizeEstimateCurrency } from "@/lib/money";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { fetchPlanSetsForProject, listPlanFiles } from "@/lib/takeoff/plans";

const acceptedColumns = "id, tenant_id, project_id, title, version_number, currency, calc_engine_version, content_revision, updated_at, status";

async function comparisonAccess(projectId: string) {
  const access = await requireAffaireAccess(projectId, "read");
  if (!await isTakeoffEnabled(access.context.tenantId)) throw notFound("Comparaison de plans indisponible.");
  return access;
}

export async function listPlanComparisonChoices(projectId: string) {
  const { context: { supabase, tenantId }, project } = await comparisonAccess(projectId);
  const [sets, versions, quotes, canEdit] = await Promise.all([
    fetchPlanSetsForProject(project.id),
    supabase.from("estimate_versions").select("id, title, version_number")
      .eq("tenant_id", tenantId).eq("project_id", project.id).eq("status", "accepted")
      .order("version_number", { ascending: false }),
    supabase.from("affaire_accepted_quotes").select("id,document_id,file_name,sha256")
      .eq("tenant_id", tenantId).eq("project_id", project.id).order("confirmed_at", { ascending: false }),
    canWriteAffaireItemList(project.id),
  ]);
  if (quotes.error) throw mapSupabaseError(quotes.error, "Impossible de charger les devis repris.");
  if (versions.error) throw mapSupabaseError(versions.error, "Impossible de charger les devis acceptés.");
  return {
    project,
    canEdit,
    estimates: [
      ...versions.data.map(version => ({ id: version.id, label: versionLabel(version), documentId: null })),
      ...quotes.data.map(quote => ({ id: quote.id, label: importedLabel(quote), documentId: quote.document_id })),
    ],
    sets: sets.filter(set => set.file_count > 0).map(set => ({
      id: set.id, name: set.name, fileCount: set.file_count, estimateId: set.estimate_version_id,
    })),
  };
}

function versionLabel(version: { version_number: number; title: string | null }) {
  return `V${version.version_number}${version.title ? ` · ${version.title}` : ""}`;
}

function importedLabel(quote: { file_name: string; sha256: string }) {
  return `Reprise · ${quote.file_name} · ${quote.sha256.slice(0, 8)}`;
}

async function readSources(access: AffaireAccess, selection: ComparisonSelection) {
  const { context: { supabase, tenantId }, project } = access;
  const { referenceId, revisedId, estimateId } = selection;
  if (referenceId === revisedId) throw badRequest("Choisissez deux jeux de plans différents.");
  const [sets, estimate] = await Promise.all([
    supabase.from("plan_sets").select("id, name").eq("tenant_id", tenantId)
      .eq("project_id", project.id).in("id", [referenceId, revisedId]),
    supabase.from("estimate_versions").select(acceptedColumns).eq("tenant_id", tenantId)
      .eq("project_id", project.id).eq("id", estimateId).eq("status", "accepted").maybeSingle(),
  ]);
  if (sets.error) throw mapSupabaseError(sets.error, "Impossible de charger les jeux de plans.");
  if (estimate.error) throw mapSupabaseError(estimate.error, "Impossible de charger le devis accepté.");
  const quote = estimate.data ? null : await readFrozenQuote(access, "id", estimateId);
  if ((!estimate.data && !quote) || sets.data.length !== 2) throw badRequest("Choisissez les jeux de plans et un devis accepté de cette affaire.");
  const version = estimate.data;
  const currency = normalizeEstimateCurrency(version?.currency ?? quote?.currency);
  if (!currency) throw badRequest("La devise du devis accepté est indisponible.");
  const [beforeResult, afterResult, items] = await Promise.all([
    listPlanFiles({ setId: referenceId }), listPlanFiles({ setId: revisedId }),
    version ? readAllEstimateItems({ supabase, tenantId, versionId: estimateId }) : [],
  ]);
  const files = (list: typeof beforeResult.plan_files) => list.map(file => ({
    id: file.id, setId: file.plan_set_id, name: getPlanFileDisplayName(file),
    hash: file.file_hash, pages: file.page_count, updatedAt: file.updated_at,
  })).sort((a, b) => a.id.localeCompare(b.id));
  const before = files(beforeResult.plan_files);
  const after = files(afterResult.plan_files);
  if (!before.length || !after.length) throw badRequest("Les deux jeux doivent contenir des plans PDF.");
  if (version) await assertEstimateVersionUnchanged({ supabase, version });

  const lineItems = version
    ? comparisonEstimateLines(items, usesSaleCoefficients(requireEstimateEngineVersion(version)))
    : quote!.lines.map(({ id, title, unit, quantity, priceCents }, index) => ({
      id, title: `${index + 1} · ${title}`, unit, quantity, priceCents,
    }));
  const estimateRevision = version ? version.content_revision : `reprise:${quote!.sha256}`;
  const sources = { selection, estimateRevision, before, after };
  const fingerprints = (files: typeof before) => files.map(file => [file.id, file.hash ?? file.updatedAt, file.pages]);
  const sourceKey = createHash("sha256").update(JSON.stringify([
    selection, estimateRevision, fingerprints(before), fingerprints(after),
  ])).digest("hex");
  const labels = {
    estimate: version ? versionLabel(version) : importedLabel(quote!),
    reference: sets.data.find(set => set.id === referenceId)?.name ?? "",
    revised: sets.data.find(set => set.id === revisedId)?.name ?? "",
  };
  return { before, after, sources, sourceKey, currency, lineItems, labels };
}

export async function loadPlanComparison(projectId: string, selection: ComparisonSelection) {
  const access = await comparisonAccess(projectId);
  const { context: { supabase, tenantId }, project } = access;
  const { before, after, sourceKey, currency, lineItems, labels } = await readSources(access, selection);
  const { data, error } = await supabase.from("affaire_plan_comparisons").select("revision, decisions")
    .eq("tenant_id", tenantId).eq("project_id", project.id).eq("source_key", sourceKey).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de charger les décisions enregistrées.");
  const parsed = planComparisonDraftSchema.safeParse(data?.decisions);
  if (data && !parsed.success) throw internalError("Les décisions enregistrées sont illisibles.");
  return {
    before, after, sourceKey, currency, lineItems, labels,
    revision: data?.revision ?? 0,
    draft: parsed.data ?? { partial: true, referenceConfirmed: false, pairings: [], rows: [] },
  };
}

export async function savePlanComparison(projectId: string, input: unknown) {
  const parsed = planComparisonSaveSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Vérifiez les feuilles et les quantités avant d’enregistrer.");
  const { selection, sourceKey, revision, draft } = parsed.data;
  const access = await comparisonAccess(projectId);
  const { context: { tenantId, userId }, project } = access;
  if (!await canWriteAffaireItemList(project.id)) throw forbidden("Vous pouvez consulter cette comparaison.");
  const current = await readSources(access, selection);
  if (current.sourceKey !== sourceKey) throw conflict("Les plans ou le devis de référence ont changé. Rouvrez la comparaison.");
  const issue = comparisonDraftError(draft, current.before, current.after, current.lineItems);
  if (issue) throw badRequest(issue);

  const service = createServiceRoleClient();
  const scope = { tenant_id: tenantId, project_id: project.id, source_key: sourceKey };
  const record = {
    ...scope, revision: revision + 1, decisions: draft, sources: current.sources,
    updated_by: userId, updated_at: new Date().toISOString(),
  };
  const result = await (revision === 0
    ? service.from("affaire_plan_comparisons").insert(record)
    : service.from("affaire_plan_comparisons").update(record).match(scope).eq("revision", revision))
    .select("revision").maybeSingle();
  if (result.error?.code === "23505" || (!result.error && !result.data)) {
    throw conflict("Cette comparaison a été enregistrée ailleurs. Rouvrez-la pour retrouver les décisions enregistrées.");
  }
  if (result.error) throw mapSupabaseError(result.error, "Impossible d’enregistrer les décisions.");
  return { revision: result.data!.revision };
}
