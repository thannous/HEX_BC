import "server-only";

import { affaireOwnerFilter, requireAffaireAccess } from "@/lib/affaires/access-server";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAccessOwnerResource, getVersionAccessOrThrow } from "@/lib/estimates/server-context";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { conflict, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { formatCurrency } from "@/lib/money";
import { ITEM_REVIEW_LIMITS } from "@/lib/takeoff/item-table";
import { readAffaireItemTable, type ItemTableQuery } from "@/lib/takeoff/item-table-server";

import { businessItemRevision, destinationForAction, type BusinessCommand, type BusinessScope } from "./business-command";
import { businessLabel, mentionsBusinessLabel } from "./business-label";
import { loadEstimateReading, resolveAssistantEstimateProjectId } from "./estimate-reading-server";
import { AssistantToolError } from "./loop";
import { readAssistantTakeoffDpgf, readAssistantTakeoffRight } from "./takeoff-review-server";
import { assertWorkflowOwner } from "./workflow-server";

type Member = AuthenticatedTenantContext;

async function findProject(member: Member, command: BusinessCommand, scope: BusinessScope) {
  if (!command.affaire) {
    if (scope.projectId) return scope.projectId;
    if (scope.versionId) return resolveAssistantEstimateProjectId(member, scope.versionId);
    throw new AssistantToolError("Indiquez le nom ou la référence de l’affaire à ouvrir.");
  }
  // Separate exact filters, never a PostgREST expression supplied by the model.
  const literal = command.affaire.replace(/[\\%_]/g, "\\$&");
  const owner = affaireOwnerFilter(member, "read");
  const matches = await Promise.all((["name", "reference"] as const).map(async column => {
    let query = member.supabase.from("estimate_projects").select("id")
      .eq("tenant_id", member.tenantId).eq("is_archived", false).limit(2);
    // PostgREST also treats * as a wildcard for ilike. A literal asterisk must never broaden a name.
    query = command.affaire!.includes("*") ? query.eq(column, command.affaire!) : query.ilike(column, literal);
    if (owner) query = query.eq("user_id", owner);
    const { data, error } = await query;
    if (error) throw mapSupabaseError(error, "Impossible de chercher l’affaire.");
    return data.map(row => row.id);
  }));
  const ids = [...new Set(matches.flat())];
  if (!ids.length) throw notFound("Aucune affaire accessible sous ce nom. Vérifiez le nom complet ou la référence.");
  if (ids.length > 1) throw new AssistantToolError("Plusieurs affaires correspondent. Indiquez une référence unique.");
  return ids[0];
}

async function resolveVersion(member: Member, projectId: string, command: BusinessCommand, scope: BusinessScope) {
  let query = member.supabase.from("estimate_versions")
    .select("id, version_number, status, updated_at").eq("tenant_id", member.tenantId).eq("project_id", projectId);
  if (command.version) query = query.eq("version_number", command.version);
  else if (scope.versionId && (!command.affaire || scope.projectId === projectId)) query = query.eq("id", scope.versionId);
  else if (command.action === "simuler_prix") query = query.eq("status", "draft");
  const { data, error } = await query.order("version_number", { ascending: false }).limit(5);
  if (error) throw mapSupabaseError(error, "Impossible de lire la version du devis.");
  if (!data.length) throw notFound("Aucune version de devis disponible pour cette demande.");
  if (data.length !== 1) throw new AssistantToolError("Plusieurs devis correspondent. Précisez la version, par exemple V" + data[0].version_number + ".");
  return data[0];
}

async function resolveItem(projectId: string, command: BusinessCommand, scope: BusinessScope) {
  const { action, lot, libelle } = command;
  const query: ItemTableQuery = {
    scope: { kind: "affaire" }, filter: {}, offset: 0, limit: ITEM_REVIEW_LIMITS.items, focusItemId: null,
  };
  let section: string | null = null;
  if (lot) {
    const overview = await readAffaireItemTable(projectId, { ...query, limit: 25 }, false, true);
    const sections = overview.facets.sections?.filter(entry => businessLabel(entry.value) === businessLabel(lot)) ?? [];
    if (sections.length !== 1) throw new AssistantToolError("Précisez le nom exact d’un seul lot de cette affaire.");
    section = sections[0].value;
    query.filter.sections = [section];
  }
  const currentId = !libelle && !lot && projectId === scope.projectId && action !== "verifier_ecarts" ? scope.itemId : null;
  if (command.ecartAVerifier || action === "verifier_ecarts" || (action === "preparer_mesure" && !currentId && !libelle)) query.filter.gap = "review";
  const table = await readAffaireItemTable(projectId, query, false, false, { includeVerticalPart: true });
  if (table.page.total > table.page.lines.length) throw new AssistantToolError("Trop de postes. Précisez le lot à consulter.");
  const matches = table.page.lines.filter(line => (!currentId || line.itemId === currentId) &&
    (!libelle || mentionsBusinessLabel(line.label, libelle) || line.reference?.dpgfReference === libelle));
  if (!matches.length) throw new AssistantToolError("Aucun poste ne correspond dans cette vue. Vérifiez le lot et le libellé.");
  if (matches.length > 1 && (libelle || action !== "verifier_ecarts")) {
    throw new AssistantToolError("Plusieurs postes correspondent. Précisez le lot et le libellé ou ouvrez le poste.");
  }
  const [line] = matches;
  const proposal = action === "proposer_dpgf" ? await readAssistantTakeoffDpgf(projectId, line.itemId) : null;
  if (proposal && !proposal.canEnter) throw new AssistantToolError("Ce poste ne propose plus la saisie de la quantité DPGF.");
  return {
    id: line.itemId, section, label: line.label, gap: Boolean(line.gap?.requiresReview && !currentId),
    observed: line.observed?.quantity ?? null, reference: line.reference?.quantity ?? null,
    revision: businessItemRevision(line.targets), proposal: proposal?.proposal ?? null,
  };
}

/**
 * Called under the current member's session for both chat and WebMCP, again when
 * following a destination. No raw URL, query, model-supplied ID or write access.
 */
export async function resolveBusinessTarget(member: Member, command: BusinessCommand, scope: BusinessScope) {
  if ((command.libelle || command.lot) && (command.action.startsWith("ouvrir_") || command.action === "lire_total_devis")) {
    throw new AssistantToolError("Cette action porte sur la page ou le devis entier. Précisez l’action à effectuer sur ce lot ou cette ligne.");
  }
  if (command.ecartAVerifier && command.action !== "preparer_mesure" && command.action !== "verifier_ecarts") {
    throw new AssistantToolError("Le filtre des écarts est réservé à la revue du métré.");
  }
  const projectId = await findProject(member, command, scope);
  const { project, context } = await requireAffaireAccess(projectId, "read");
  assertWorkflowOwner(context, member);
  const base = { projectId: project.id, project: project.name, reference: project.reference };
  const page = destinationForAction(command.action);
  if (page !== "devis" && command.version) throw new AssistantToolError("Cette action ne vise pas une version du devis.");
  if (page === "metre") {
    const canReview = await readAssistantTakeoffRight(context, project.id);
    if (canReview === null || (!canReview && ["proposer_dpgf", "preparer_mesure"].includes(command.action))) {
      throw new AssistantToolError("Vos droits ne permettent pas cette action de métré.");
    }
    const item = command.action === "ouvrir_metre" ? null : await resolveItem(project.id, command, scope);
    return { ...base, page: "metre" as const, item };
  }
  if (page !== "devis") return { ...base, page } as const;
  const version = await resolveVersion(context, project.id, command, scope);
  const estimate = { ...base, page: "devis" as const, versionId: version.id, number: version.version_number,
    revision: version.updated_at, editor: canAccessOwnerResource({ context, resourceUserId: project.user_id }) };
  if (command.action === "lire_total_devis") {
    const { totals, version: read, warnings, capped } = await loadEstimateReading({ versionId: version.id, projectId: project.id });
    const check = await resolveVersion(context, project.id, command, scope);
    if (check.id !== version.id || check.updated_at !== version.updated_at) throw conflict("Le devis a changé. Relancez la lecture.");
    if (capped) throw new AssistantToolError("Le devis dépasse le plafond de stockage. Le montant affiché est inférieur au montant réel.");
    if (totals.totalHtCents === null || totals.totalTtcCents === null) throw new AssistantToolError("Totaux du devis indisponibles.");
    return { ...estimate, totals: { ht: formatCurrency(totals.totalHtCents, read.currency),
      ttc: formatCurrency(totals.totalTtcCents, read.currency), currency: read.currency, basis: read.amountsBasis, warnings } };
  }
  if (command.action === "ouvrir_devis" && !estimate.editor) return estimate;
  const { version: verified } = await getVersionAccessOrThrow(context.supabase, version.id, context);
  if (verified.project_id !== project.id || verified.updated_at !== version.updated_at) throw conflict("Le devis a changé. Relancez la demande.");
  if (command.action === "simuler_prix" && (!canWriteEstimateWorkflows(context.tenantRole) || verified.status !== "draft")) {
    throw new AssistantToolError("La simulation exige un brouillon que vous pouvez chiffrer.");
  }
  return estimate;
}

export type BusinessTarget = Awaited<ReturnType<typeof resolveBusinessTarget>>;
