import "server-only";

import { createHash } from "node:crypto";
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
  head: Awaited<ReturnType<typeof reviewDpgfHead>>, selected?: string) {
  const { source, mapping, candidates } = head;
  const { coverage } = dossier;
  const deposit = sources.filter(s => s.kind === "dpgf");
  const document = (id: string | null) => deposit.find(d => d.document_id === id);
  const entries = candidates.map(c => {
    const piece = document(c.documentId);
    const date = c.created_at.slice(0, 10).split("-").reverse().join("/");
    const label = [piece ? pieceLabel(piece) : c.filename, "import du " + date, c.row_count + (c.row_count === 1 ? " ligne" : " lignes"),
      c.status !== "completed" && "incomplet"].filter(Boolean).join(" · ");
    return { id: c.id, label };
  });
  for (const piece of deposit) {
    if (!candidates.some(c => c.documentId === piece.document_id)) {
      entries.push({ id: "document:" + piece.document_id, label: pieceLabel(piece) + " · sans import identifié" });
    }
  }
  const labels = Map.groupBy(entries, entry => entry.label);
  const options = entries.map(({ id, label }) => ({ id, label: labels.get(label)!.length === 1 ? label : label + " · " + id.slice(-8) }));
  const choice = selected ? options.find(o => o.id === selected) : options.length === 1 ? options[0] : undefined;
  dossier.revisions.push([head, selected]);
  coverage.dpgf = { options, selected: choice?.id, explicit: !!selected, status: "unread", reason: "Lecture indisponible." };
  const skipped = choice ? coverage.excluded : coverage.unread;
  for (const option of options) {
    if (option.id !== choice?.id) skipped.push("DPGF · " + option.label);
  }
  const fail = (note: string) => {
    coverage.dpgf!.reason = note;
    dossier.notes.push(note);
    if (choice) coverage.unread.push("DPGF · " + choice.label + " · " + note);
    return false;
  };
  if (!choice) return fail(selected ? "La DPGF choisie est indisponible. Choisissez une nouvelle référence."
    : options.length ? "Plusieurs DPGF ou imports. Choisissez la référence contractuelle pour comparer les quantités."
    : "DPGF liée absente. Contrôle exhaustif des postes et quantités impossible.");
  if (!source || choice.id !== source.id) return fail("DPGF reçue sans import lié. Impossible de rapprocher ses lignes.");
  const chosen = source;
  if (mapping?.status !== "validated" || chosen.status !== "completed")
    return fail("Import incomplet ou correspondance des colonnes non validée. Rapprochement impossible.");
  const piece = document(chosen.documentId);
  if (!piece && (deposit.length || chosen.documentId))
    return fail("La pièce d’origine de cet import ne peut pas être confirmée dans le dossier.");
  const rows = await reviewDpgfRows(access, head, piece?.document_id ?? null);
  if (!rows) return fail("Import incomplet ou pièce différente. Quantités non valorisées.");
  const start = dossier.notes.length;
  if (!piece) dossier.notes.push("Seules les lignes importées ont été lues. Vérifiez l’indice sur la pièce originale.");
  const count = mappedDemands(dossier, rows, chosen, items, piece ? [piece.document_id] : []);
  const reasons = dossier.notes.slice(start);
  coverage.dpgf.reason = reasons.join(" ");
  if (!count) {
    coverage.unread.push("DPGF · " + chosen.filename + " · aucun article exploitable");
    return false;
  }
  coverage.dpgf.status = reasons.length ? "partial" : "compared";
  dossier.pieces.push("DPGF · " + choice.label + (selected ? " · référence choisie" : " · import unique"));
  return true;
}

async function registerSnapshot(projectId: string, versionId: string, signal: AbortSignal) {
  const entries = [];
  let cursor: { id: string; updatedAt: string } | undefined;
  for (let i = 0; i < 4; i++) {
    signal.throwIfAborted();
    const page = await fetchAffaireRegisterPage({ projectId, versionId, revalidationRequired: true, size: 25, cursor });
    entries.push(...page.items);
    const last = page.items.at(-1);
    if (page.nextCursor && !last) throw stale();
    cursor = page.nextCursor && last ? { id: last.id, updatedAt: last.updatedAt } : undefined;
    if (!cursor) break;
  }
  if (new Set(entries.map(e => e.id)).size !== entries.length) throw stale();
  const active = entries.filter(isAffaireRegisterEntryRevalidationRequired);
  return { active, partial: !!cursor, revision: JSON.stringify([cursor, active.map(e => [e.id, e.updatedAt, e.revalidationRequest])]) };
}

function register(dossier: Dossier, { active, partial, revision }: Awaited<ReturnType<typeof registerSnapshot>>) {
  const documents = new Set<string>();
  for (const entry of active) {
    const trigger = entry.revalidationRequest!;
    const addendum = trigger.cause === "addendum_received";
    if (addendum && trigger.triggerDocumentId) documents.add(trigger.triggerDocumentId);
    dossier.cards.push({ registre: entry.id, titre: (addendum ? "Additif" : "Pièce modifiée") + " · décision à revoir",
      niveau: "alerte", constat: [trigger.triggerFileName, entry.scopeLabel, entry.text].filter(Boolean).join(" · ") });
  }
  dossier.revisions.push(revision);
  dossier.checks.push("Registre · " + active.length + " décision(s) à réexaminer après modification des pièces.");
  if (partial) dossier.notes.push("Registre limité aux 100 premières décisions à revoir.");
  return documents;
}

async function takeoffSnapshot(projectId: string, signal: AbortSignal) {
  const lines = [];
  let revision: string | null | undefined;
  let total: number | undefined;
  let listRevision: number | undefined;
  const digest = createHash("sha256");
  do {
    signal.throwIfAborted();
    const table = await readAffaireItemTable(projectId, {
      scope: { kind: "affaire" }, filter: {}, offset: lines.length, limit: 250, focusItemId: null,
    }, false, false, { includeGapUnit: true, includeVerticalPart: true });
    const key = table.list?.revisionId ?? null;
    if (table.projectId !== projectId || table.page.offset !== lines.length ||
        (revision !== undefined && (revision !== key || table.page.total !== total))) throw stale();
    if (table.list && !lines.length) listRevision = table.list.revision;
    revision = key;
    total = table.page.total;
    digest.update(JSON.stringify([table.list, total, table.page.lines]));
    lines.push(...table.page.lines);
    if (!table.page.lines.length) break;
  } while (lines.length < total && lines.length < 1000);
  if (new Set(lines.map(l => l.itemId)).size !== lines.length) throw stale();
  const vertical = lines.some(l => l.verticalPart?.status === "counted") ? await loadTakeoffVerticalRegister({ projectId }) : undefined;
  digest.update(JSON.stringify([vertical?.revision, vertical?.stack_revision]));
  return { lines, total, listRevision, vertical, revision: digest.digest("hex") };
}

async function takeoff(dossier: Dossier, access: AffaireAccess, plans: Selection, items: Item[], mapped: boolean, signal: AbortSignal) {
  const { context: { tenantId, supabase }, project: { id: projectId } } = access;
  const { lines, total, listRevision, vertical, revision } = await takeoffSnapshot(projectId, signal);
  const ids = [...new Set(lines.flatMap(l => l.readings.flatMap(r => r.answer ? [r.answer.answerId] : [])))];
  const result = await selectInChunks(ids, chunk => supabase.from("takeoff_item_answers")
    .select("id,plan_file_id,plan_content_sha256").match({ project_id: projectId, tenant_id: tenantId })
    .in("id", chunk).eq("comparison_only", false).abortSignal(signal));
  if (result.error) throw result.error;
  const proofs: PlanProofs = new Map();
  for (const row of result.data) {
    const source = plans.index.get(row.plan_file_id);
    if (source && source.content_hash === row.plan_content_sha256)
      proofs.set(row.id, { pages: source.pages, pageCount: source.sealed_page_count ?? source.page_count, label: pieceLabel(source) });
  }
  if (lines.length < total) dossier.notes.push("Métré · contrôle limité à " + lines.length + " postes sur " + total + ".");
  if (listRevision != null) dossier.pieces.push("Liste de métré · révision " + listRevision);
  dossier.revisions.push(revision);
  reviewTable(dossier, lines, proofs, items, mapped, vertical);
  return revision;
}

/** A failed reader leaves a named gap. A change of edition invalidates the entire report. */
export async function beforeSendSources(projectId: string, versionId: string, items: Item[], signal: AbortSignal, local: boolean, dpgfReference?: string) {
  const dossier = dossierReview();
  const access = await requireAffaireAccess(projectId, "read");
  if (access.project.id !== projectId) throw stale();
  async function optional<T>(name: string, read: () => Promise<T>) {
    signal.throwIfAborted();
    try { return await read(); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof AssistantToolError) throw error;
      dossier.coverage.unread.push(name + " · lecture indisponible");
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
  const decisions = await optional("Registre des additifs", () => registerSnapshot(projectId, versionId, signal));
  const addenda = decisions && register(dossier, decisions);
  const head = await optional("Imports DPGF", () => reviewDpgfHead(access, dpgfReference));
  const mapped = sources && head && await optional("DPGF", () => readDpgf(dossier, access, items, sources, head, dpgfReference));
  const selection = await optional("Plans et métrés", async () => {
    const member = await getAuthenticatedTakeoffContext();
    if (member.tenantId !== access.context.tenantId || member.userId !== access.context.userId) throw stale();
    return reviewPlanSelection(access, projectId);
  });
  let measured: string | undefined;
  if (selection) {
    if (local) dossier.coverage.plans = selection.usable.flatMap(p => p.plan_set_id && p.content_hash
      ? [{ id: p.document_id, setId: p.plan_set_id, name: pieceLabel(p), hash: p.content_hash,
        pages: p.pages, count: p.page_count ?? null }] : []);
    dossier.revisions.push([selection.revision, selection.versions, selection.usable.map(s => [s.document_id, s.content_hash, s.pages])]);
    for (const plan of selection.selected) {
      if (!selection.index.has(plan.document_id)) dossier.coverage.excluded.push("Plan · " + pieceLabel(plan) + " · remplacé ou ambigu");
    }
    const unselected = selection.versions.filter(([id]) => !selection.selected.some(plan => plan.document_id === id)).length;
    if (unselected) dossier.coverage.excluded.push(unselected + " plan(s) hors de la sélection confirmée");
    for (const plan of selection.usable) dossier.pieces.push("Plan · indice vérifié · " + pieceLabel(plan) +
      (plan.pages.length ? " · p. " + plan.pages.slice(0, 10).join(", ") + (plan.pages.length > 10 ? "…" : "") : ""));
    if (!selection.usable.length) dossier.notes.push("Aucun plan confirmé à jour. Contrôle des mesures sur plan impossible.");
    if (selection.selected.length !== selection.usable.length) dossier.notes.push("Plans remplacés ou ambigus écartés · " +
      selection.selected.filter(p => !selection.index.has(p.document_id)).map(pieceLabel).slice(0, 5).join(", "));
    measured = await optional("Postes du métré", () => takeoff(dossier, access, selection, items, mapped ?? false, signal));
  }
  await optional("CCTP et additifs", () => inspectTexts(dossier, {
    projectId, versionId, signal, sources: sources ?? [], confirmed: selection?.confirmed ?? [],
    reference: coverage, addenda: addenda ?? new Set(),
  }));
  if (coverage) {
    if (JSON.stringify(coverage) !== JSON.stringify(await requirements(versionId, signal))) throw stale();
  }
  if (decisions && decisions.revision !== (await registerSnapshot(projectId, versionId, signal)).revision) throw stale();
  if (measured && measured !== (await takeoffSnapshot(projectId, signal)).revision) throw stale();
  if (selection) {
    const current = await reviewPlanSelection(access, projectId);
    if (selection.revision !== current.revision || JSON.stringify(selection.versions) !== JSON.stringify(current.versions) ||
        JSON.stringify(selection.usable) !== JSON.stringify(current.usable)) throw stale();
  }
  if (head && JSON.stringify(head) !== JSON.stringify(await reviewDpgfHead(access, dpgfReference))) throw stale();
  if (sources) {
    const before = signature(sources);
    dossier.revisions.push(before);
    if (JSON.stringify(before) !== JSON.stringify(signature(await intake(access)))) throw stale();
  }
  return dossier;
}
