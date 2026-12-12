import "server-only";

import { AssistantToolError } from "@/lib/assistant/loop";
import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { loadItemLines } from "@/lib/takeoff/item-table-server";
import { readPlanTraces } from "@/lib/takeoff/plan-traces/server";
import { readPreparationRecord, readPreparationPlanFiles } from "@/lib/takeoff/preparation-repository";
import { getPreparationPlanSourceVersion } from "@/lib/takeoff/preparation-sources";
import { parsePreparationSnapshot } from "@/lib/takeoff/preparation-source-loader";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";
import { compareSheets, detailByPage, routes, type Reading } from "./sheets";
import type { Analysis, Card, ReviewQuery } from "./contract";

export async function reviewPlanSelection(access: AffaireAccess, projectId: string) {
  const [record, files] = await Promise.all([
    readPreparationRecord(access.context, projectId), readPreparationPlanFiles(access.context, projectId),
  ]);
  const snapshot = parsePreparationSnapshot(record?.confirmed_snapshot);
  const versions = new Map(files.filter(f => String(f.metadata?.intake_cleanup_pending) !== "true").map(file => [file.id, getPreparationPlanSourceVersion(file)]));
  const issues = await readPlanRevisionSelection(access.context, projectId, record);
  const selected = snapshot?.preparation.sources.filter(s => s.kind === "plan" && s.active && s.confirmed) ?? [];
  const usable = selected.filter(s => s.content_hash && s.source_version === versions.get(s.document_id) && !issues(s).length);
  const index = new Map(usable.map(s => [s.document_id, s]));
  return { selected, usable, index, revision: record?.revision, versions: [...versions],
    confirmed: snapshot?.preparation.sources.filter(s => s.active && s.confirmed) ?? [] };
}

export async function planReview(projectId: string, query: ReviewQuery, signal: AbortSignal): Promise<Analysis> {
  const { tenantId, supabase } = await getAuthenticatedTakeoffContext();
  const access = await requireAffaireAccess(projectId, "read");
  const scope = { tenant_id: tenantId, project_id: projectId };
  const { selected, usable, index, revision } = await reviewPlanSelection(access, projectId);
  const notes = [`${usable.length} plan(s) confirmé(s) et à jour sur ${selected.length}. Les références ambiguës ou remplacées sont écartées.`];
  if (!usable.length) notes.push("Confirmez les plans dans la préparation du métré.");
  let result: Analysis;
  if (query.theme === "detail") {
    const { data, error, count } = await supabase.from("takeoff_count_pages")
      .select("plan_logical_id, plan_file_id, plan_content_sha256,takeoff_plan_traces!inner()", { count: "exact" })
      .match(scope).eq("takeoff_plan_traces.kind","length").is("takeoff_plan_traces.removed_at",null).order("id").limit(1000).abortSignal(signal);
    if (error) throw error;
    if ((count ?? 0) > 1000) notes.push("Lecture partielle des pages enregistrées (1 000 au maximum).");
    const keys = new Map((data ?? []).filter(p => index.get(p.plan_file_id)?.content_hash === p.plan_content_sha256)
      .map(row => [row.plan_logical_id + row.plan_content_sha256, row]));
    const cards: Card[] = [];
    const copies = [...keys.values()];
    if (copies.length > 30) notes.push("Lecture limitée aux 30 premières copies portant des repères.");
    for (const row of copies.slice(0, 30)) {
      signal.throwIfAborted();
      const plan = await readPlanTraces(projectId, { planLogicalId: row.plan_logical_id, planContentSha256: row.plan_content_sha256 });
      for (const p of plan.pages) {
        const source = index.get(p.planFileId);
        if (!source || source.content_hash !== plan.planContentSha256 || (source.pages.length && !source.pages.includes(p.page))) continue;
        cards.push(...detailByPage(p, plan.postes, plan.planLogicalId, source.document_name, query));
      }
    }
    result = { cards, notes: ["Hypothèses par feuille, hors verticales. Coudes dès 22,5°, tés aux sommets communs, un support à chaque extrémité. Vérifiez les croisements et les doublons."] };
  } else {
    const { data, error, count } = await supabase.from("takeoff_item_answers")
      .select("id, job_id, item_id, plan_file_id, plan_logical_id, plan_content_sha256, reading_revision", { count: "exact" })
      .match(scope).eq("comparison_only", false).order("reading_revision", { ascending: false }).order("id").limit(1000).abortSignal(signal);
    if (error) throw error;
    const answers = data ?? [];
    if ((count ?? 0) > answers.length) notes.push(`Lecture partielle · ${answers.length} réponses sur ${count}.`);
    const ids = [...new Set(answers.map(a => a.item_id))];
    if (query.theme === "reseaux") {
      const parts = await supabase.from("takeoff_item_vertical_parts").select("item_id", { count:"exact" })
        .match(scope).eq("active",true).order("item_id").limit(1000).abortSignal(signal);
      if (parts.error) throw parts.error;
      const seen = new Set(ids);
      const extra = (parts.data ?? []).filter(row => !seen.has(row.item_id));
      if ((parts.count ?? 0) > (parts.data?.length ?? 0) || ids.length + extra.length > 1000)
        notes.push("Lecture partielle des liaisons verticales, limitée à 1 000 postes avec les relevés.");
      ids.push(...extra.slice(0,1000-ids.length).map(row => row.item_id));
    }
    const { lines } = ids.length ? await loadItemLines(access, { scope: { kind: "affaire" }, itemIds: ids }) : { lines: [] };
    const byId = new Map(lines.map(l => [l.itemId,l]));
    const seen = new Set<string>(), rows: Reading[] = [];
    let leftOut = 0;
    for (const a of answers) {
      const key = a.item_id + "/" + a.plan_logical_id;
      if (seen.has(key)) continue;
      seen.add(key);
      const source = index.get(a.plan_file_id);
      const line = byId.get(a.item_id);
      const reading = line?.readings.find(r => r.answer?.answerId === a.id);
      if (!line || !source || source.content_hash !== a.plan_content_sha256 || !reading?.answer ||
          reading.decision?.kind === "set_aside" || reading.entry || line.entry || line.wholeEntry ||
          reading.quantityDecision?.source === "verified_count") { leftOut++; continue; }
      const answer = reading.answer;
      const add = (page: number, quantity: number | null, unit: string, evidence: string) => {
        if (source.pages.length && !source.pages.includes(page)) return;
        rows.push({ label: line.label, itemId: a.item_id, key: a.plan_logical_id, page, job: a.job_id,
          sheet: source.document_name + " · p. " + page, quantity, unit, evidence });
      };
      for (const part of answer.observations) {
        if (part.role !== "contribution" || !part.page || !part.row || part.row.isExcluded) continue;
        const accepted = !reading.attempt && reading.decision?.kind === "accepted" && answer.outcome === "measured"
          && !answer.anomalies.some(a => a === "rule_failed" || a === "rules_stale" || a === "unit_mismatch");
        add(part.page, accepted ? part.row.quantity : null, part.row.unit, accepted ? part.evidence ?? "" : "Relevé non validé, quantité à vérifier.");
      }
      for (const page of answer.unreadablePages) add(page, null, "", "Page illisible");
    }
    if (leftOut) notes.push(`${leftOut} lecture(s) écartée(s), remplacée(s) ou non ventilables par page.`);
    rows.sort((a,b) => a.sheet.localeCompare(b.sheet, "fr", { numeric: true }));
    const links = new Map(lines.flatMap(l => l.verticalPart?.active ? [[l.itemId,{...l.verticalPart,label:l.label}] as const] : []));
    result = query.theme === "repetitions" ? compareSheets(rows, query.recherche)
      : routes(rows, await loadTakeoffVerticalRegister({ projectId }), query.recherche, links);
  }
  signal.throwIfAborted();
  const current = await readPreparationRecord(access.context, projectId);
  if (current?.revision !== revision) throw new AssistantToolError("La préparation a changé. Relancez le contrôle.");
  return { cards: result.cards, notes: [...notes, ...result.notes] };
}
