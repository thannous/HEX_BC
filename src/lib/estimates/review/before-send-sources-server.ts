import "server-only";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { fetchAffaireRegisterPage } from "@/lib/affaires/register-read-server";
import { isAffaireRegisterEntryRevalidationRequired } from "@/lib/affaires/register";
import { AssistantToolError } from "@/lib/assistant/loop";
import { reviewDpgfHead, reviewDpgfRows } from "./before-send-dpgf-server";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { readAffaireItemTable } from "@/lib/takeoff/item-table-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";
import { readPreparationIntakeDocuments } from "@/lib/takeoff/preparation-repository";
import { toPreparationIntakeSource } from "@/lib/takeoff/preparation-sources";
import { dossierReview, type Dossier } from "./before-send-documents";
import { mappedDemands, reviewTable, type PlanProofs } from "./before-send-takeoff";
import { inspectTexts, pieceLabel } from "./before-send-text-server";
import type { Item } from "./lines";
import { reviewPlanSelection } from "./plans-server";
import { includeRequirements, requirements } from "./requirements-server";

type Selection = Awaited<ReturnType<typeof reviewPlanSelection>>;
type Sources = ReturnType<typeof toPreparationIntakeSource>[];
const stale = () => new AssistantToolError("Les pièces du dossier ont changé. Relancez la revue.");

async function intake({ context, project }: AffaireAccess) {
  const rows = await readPreparationIntakeDocuments(context, project.id);
  return rows.filter(r => !["plans", "plan"].includes(r.document_kind)).map(toPreparationIntakeSource);
}
const signature = (sources: Sources) => sources.map(s => [s.document_id, s.source_version, s.revision, s.document_name, s.kind]);

async function readDpgf(dossier: Dossier, access: AffaireAccess, items: Item[], sources: Sources,
  head: Awaited<ReturnType<typeof reviewDpgfHead>>) {
  const { source, mapping, ambiguous } = head;
  const deposit = sources.filter(s => s.kind === "dpgf");
  dossier.revisions.push(head);
  if (ambiguous || deposit.length > 1) {
    dossier.notes.push("Plusieurs DPGF ou imports. Impossible d’identifier la référence à comparer.");
    return false;
  }
  if (!source) {
    dossier.notes.push(deposit.length
      ? "DPGF reçue sans import lié. Impossible de rapprocher toutes ses lignes · " + deposit.map(pieceLabel).slice(0, 3).join(", ")
      : "DPGF liée absente. Contrôle exhaustif des postes et quantités impossible.");
    return false;
  }
  if (mapping?.status !== "validated" || source.status !== "completed") {
    dossier.notes.push("DPGF " + source.filename + " · correspondance des colonnes non validée. Rapprochement complet impossible.");
    return false;
  }
  const rows = await reviewDpgfRows(access, head, deposit[0]?.document_id ?? null);
  if (!rows) {
    dossier.notes.push("DPGF " + source.filename + " · import incomplet ou pièce différente. Quantités non valorisées.");
    return false;
  }
  dossier.pieces.push("DPGF · " + (deposit[0] ? pieceLabel(deposit[0]) : source.filename) + " · import du " + source.created_at.slice(0, 10));
  mappedDemands(dossier, rows, source, items, sources.map(p => p.document_id));
  return dossier.demands.some(d => d.kind === "DPGF");
}

async function register(dossier: Dossier, projectId: string, versionId: string) {
  const page = await fetchAffaireRegisterPage({ projectId, versionId, revalidationRequired: true, size: 100 });
  const active = page.items.filter(isAffaireRegisterEntryRevalidationRequired);
  const documents = new Set<string>();
  for (const entry of active) {
    const trigger = entry.revalidationRequest!;
    const addendum = trigger.cause === "addendum_received";
    if (addendum && trigger.triggerDocumentId) documents.add(trigger.triggerDocumentId);
    dossier.cards.push({ registre: entry.id, titre: (addendum ? "Additif" : "Pièce modifiée") + " · décision à revoir",
      niveau: "alerte", constat: [trigger.triggerFileName, entry.scopeLabel, entry.text].filter(Boolean).join(" · ") });
  }
  dossier.revisions.push(active.map(e => [e.id, e.updatedAt, e.revalidationRequest?.requestedAt]));
  dossier.checks.push("Registre · " + active.length + " décision(s) à réexaminer après modification des pièces.");
  if (page.nextCursor) dossier.notes.push("Registre partiellement lu. D’autres décisions sont à revoir.");
  return documents;
}

async function takeoff(dossier: Dossier, access: AffaireAccess, plans: Selection, items: Item[], mapped: boolean, signal: AbortSignal) {
  const { context: { tenantId, supabase }, project: { id: projectId } } = access;
  const lines = [];
  let revision: string | null | undefined;
  let total: number | undefined;
  do {
    signal.throwIfAborted();
    const table = await readAffaireItemTable(projectId, {
      scope: { kind: "affaire" }, filter: {}, offset: lines.length, limit: 250, focusItemId: null,
    }, false, false, { includeGapUnit: true, includeVerticalPart: true });
    const key = table.list?.revisionId ?? null;
    if (table.projectId !== projectId || table.page.offset !== lines.length ||
        (revision !== undefined && (revision !== key || table.page.total !== total))) throw stale();
    if (table.list && !lines.length) dossier.pieces.push("Liste de métré · révision " + table.list.revision);
    revision = key;
    total = table.page.total;
    lines.push(...table.page.lines);
    if (!table.page.lines.length) break;
  } while (lines.length < total && lines.length < 1000);
  if (lines.length < total) dossier.notes.push("Métré · contrôle limité à " + lines.length + " postes sur " + total + ".");
  if (new Set(lines.map(l => l.itemId)).size !== lines.length) throw stale();
  const ids = [...new Set(lines.flatMap(l => l.readings.flatMap(r => r.answer ? [r.answer.answerId] : [])))];
  const result = await selectInChunks(ids, chunk => supabase.from("takeoff_item_answers")
    .select("id,plan_file_id,plan_content_sha256").match({ project_id: projectId, tenant_id: tenantId })
    .in("id", chunk).eq("comparison_only", false).abortSignal(signal));
  if (result.error) throw result.error;
  const proofs: PlanProofs = new Map();
  for (const row of result.data) {
    const source = plans.index.get(row.plan_file_id);
    if (source && source.content_hash === row.plan_content_sha256)
      proofs.set(row.id, { pages: source.pages.length ? source.pages :
        Array.from({ length: source.sealed_page_count ?? source.page_count ?? 0 }, (_, i) => i + 1), label: pieceLabel(source) });
  }
  dossier.revisions.push([revision, lines.map(l => [l.itemId, l.decision, l.retained, l.reference, l.entry?.revision,
    l.readings.map(r => [r.answer?.revision, r.decision?.revision, r.verifiedMarks?.revision, r.entry?.revision])])]);
  const vertical = lines.some(l => l.verticalPart?.status === "counted") ? await loadTakeoffVerticalRegister({ projectId }) : undefined;
  dossier.revisions.push([vertical?.revision, vertical?.stack_revision]);
  reviewTable(dossier, lines, proofs, items, mapped, vertical);
}

/** A failed reader leaves a named gap. A change of edition invalidates the entire report. */
export async function beforeSendSources(projectId: string, versionId: string, items: Item[], signal: AbortSignal, local: boolean) {
  const dossier = dossierReview();
  const access = await requireAffaireAccess(projectId, "read");
  if (access.project.id !== projectId) throw stale();
  async function optional<T>(name: string, read: () => Promise<T>) {
    signal.throwIfAborted();
    try { return await read(); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof AssistantToolError) throw error;
      dossier.notes.push(name + " · lecture indisponible. Contrôle incomplet.");
    }
  }
  const coverage = await optional("Exigences du CCTP", () => requirements(versionId, signal));
  if (coverage) await optional("Fiches du CCTP", () => includeRequirements(dossier, coverage, versionId, signal, local));
  // The tool keeps the same document access as the contradictions theme. No raw files, notes or manual quantities.
  if (!local) {
    dossier.notes.push("Ouvrez la revue avant envoi dans le devis pour confronter la DPGF, les plans retenus, les métrés et les additifs. Les pièces ne sont pas jointes à ce résultat.");
    return dossier;
  }
  const sources = await optional("Inventaire des pièces", () => intake(access));
  const addenda = await optional("Registre des additifs", () => register(dossier, projectId, versionId));
  const head = await optional("Imports DPGF", () => reviewDpgfHead(access));
  const mapped = sources && head && await optional("DPGF", () => readDpgf(dossier, access, items, sources, head));
  const selection = await optional("Plans et métrés", async () => {
    const member = await getAuthenticatedTakeoffContext();
    if (member.tenantId !== access.context.tenantId || member.userId !== access.context.userId) throw stale();
    return reviewPlanSelection(access, projectId);
  });
  if (selection) {
    dossier.revisions.push([selection.revision, selection.versions, selection.usable.map(s => [s.document_id, s.content_hash, s.pages])]);
    for (const plan of selection.usable) dossier.pieces.push("Plan · " + pieceLabel(plan) +
      (plan.pages.length ? " · p. " + plan.pages.slice(0, 10).join(", ") + (plan.pages.length > 10 ? "…" : "") : ""));
    if (!selection.usable.length) dossier.notes.push("Aucun plan confirmé à jour. Contrôle des mesures sur plan impossible.");
    if (selection.selected.length !== selection.usable.length) dossier.notes.push("Plans remplacés ou ambigus écartés · " +
      selection.selected.filter(p => !selection.index.has(p.document_id)).map(pieceLabel).slice(0, 5).join(", "));
    await optional("Postes du métré", () => takeoff(dossier, access, selection, items, mapped ?? false, signal));
  }
  await optional("CCTP et additifs", () => inspectTexts(dossier, {
    projectId, versionId, signal, sources: sources ?? [], confirmed: selection?.confirmed ?? [],
    reference: coverage, addenda: addenda ?? new Set(),
  }));
  if (coverage) {
    const after = await optional("Actualité du CCTP", () => requirements(versionId, signal));
    if (after && JSON.stringify(coverage) !== JSON.stringify(after)) throw stale();
  }
  if (selection) {
    const current = await reviewPlanSelection(access, projectId);
    if (selection.revision !== current.revision || JSON.stringify(selection.versions) !== JSON.stringify(current.versions) ||
        JSON.stringify(selection.usable) !== JSON.stringify(current.usable)) throw stale();
  }
  if (head && JSON.stringify(head) !== JSON.stringify(await reviewDpgfHead(access))) throw stale();
  if (sources) {
    const before = signature(sources);
    dossier.revisions.push(before);
    if (JSON.stringify(before) !== JSON.stringify(signature(await intake(access)))) throw stale();
  }
  return dossier;
}
