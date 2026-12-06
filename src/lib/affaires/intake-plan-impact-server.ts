import "server-only";

import type { AffaireAccess } from "@/lib/affaires/access-server";
import type { IntakePlanRevisionImpact, intakePlanRevisionHistory } from "@/lib/affaires/intake-plan-revisions";
import { revisionContribution } from "@/lib/affaires/intake-revision-contribution";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readTakeoffVisibleSources } from "@/lib/takeoff/source-visibility-server";

type RevisionHistory = ReturnType<typeof intakePlanRevisionHistory>;

export async function readIntakePlanRevisionImpacts({ context, project }: AffaireAccess, sources: RevisionHistory["earlierCopies"]) {
  const impacts = new Map<string, IntakePlanRevisionImpact[]>();
  if (!sources.size || !await isTakeoffEnabled(context.tenantId, { supabase: context.supabase })) return impacts;
  const previous = [...new Set([...sources.values()].flatMap((copy) => [...copy.keys()]))];
  const { supabase, tenantId } = context;
  const projectId = project.id;
  const scope = { tenant_id: tenantId, project_id: projectId };
  const errorMessage = "Impossible de relire les postes liés aux plans.";
  const list = await supabase.from("takeoff_list_revisions").select("id")
    .match(scope).order("revision", { ascending: false }).limit(1).maybeSingle();
  if (list.error) throw mapSupabaseError(list.error, errorMessage);
  if (!list.data) return impacts;
  const listId = list.data.id;

  const [answers, contributions] = await Promise.all([
    readAllRowsInChunks(previous, (chunk) => supabase.from("takeoff_item_answers")
      .select("id,item_id,plan_logical_id,plan_file_id,reading_revision,job_id,searched_pages,unreadable_pages", { count: "exact" })
      .match(scope).in("plan_logical_id", chunk).eq("comparison_only", false)),
    readAllRowsInChunks([...previous, ...sources.keys()], (chunk) => supabase.from("takeoff_item_send_parts")
      .select("id,plan_logical_id,item_id,answer_id,pages", { count: "exact" }).match(scope).in("plan_logical_id", chunk).eq("state", "live")),
  ]);
  if (answers.error) throw mapSupabaseError(answers.error, errorMessage);
  if (contributions.error) throw mapSupabaseError(contributions.error, errorMessage);
  if (!answers.data?.length) return impacts;

  const latest = new Map<string, (typeof answers.data)[number]>();
  const sentPages = new Map<string, Set<number>>();
  const sentBySheet = new Map<string, Set<number>>();
  for (const contribution of contributions.data ?? []) {
    const key = `${contribution.plan_logical_id}:${contribution.item_id}`;
    const byAnswer = sentPages.get(contribution.answer_id) ?? new Set<number>();
    const bySheet = sentBySheet.get(key) ?? new Set<number>();
    for (const page of contribution.pages) {
      byAnswer.add(page);
      bySheet.add(page);
    }
    sentPages.set(contribution.answer_id, byAnswer);
    sentBySheet.set(key, bySheet);
  }
  const visible = await readTakeoffVisibleSources({ supabase, tenantId, projectId, ids: answers.data.map(({ plan_file_id }) => plan_file_id) });
  for (const answer of [...answers.data].sort((a, b) => b.reading_revision - a.reading_revision)) {
    if (visible !== "all" && !visible.planFiles.has(answer.plan_file_id)) continue;
    const key = `${answer.plan_logical_id}:${answer.item_id}`;
    const current = latest.get(key);
    if (!current || (sentPages.has(answer.id) && !sentPages.has(current.id))) latest.set(key, answer);
  }
  if (!latest.size) return impacts;

  const rows = [...latest.values()];
  const [entries, observations] = await Promise.all([
    readAllRowsInChunks(rows.map(({ item_id }) => item_id), (chunk) => supabase.from("takeoff_list_revision_entries")
      .select("item_id,label", { count: "exact" }).match(scope).eq("revision_id", listId).in("item_id", chunk), { primaryKey: "item_id" }),
    readAllRowsInChunks(rows.map(({ id }) => id), (chunk) => supabase.from("takeoff_item_answer_observations")
      .select(`id,answer_id,page,job_id,role,ordinal,vector_item_id,takeoff_item_id,quantity,unit,
        item:takeoff_items!takeoff_item_answer_observations_takeoff_item_id_fkey(job_id,source_page,is_excluded,quantity,unit,quantity_entry_category,binding:metadata->surface_deductions)`,
      { count: "exact" }).match(scope).in("answer_id", chunk).in("role", ["contribution", "candidate"])),
  ]);
  if (entries.error) throw mapSupabaseError(entries.error, errorMessage);
  if (observations.error) throw mapSupabaseError(observations.error, errorMessage);
  const labels = new Map(entries.data?.map(({ item_id, label }) => [item_id, label]));
  const observedPages = new Map<string, Set<number>>();
  const measured = new Map<string, NonNullable<IntakePlanRevisionImpact["contributions"]>>();
  const ordered = [...(observations.data ?? [])].sort((a, b) => Number(b.role === "contribution") - Number(a.role === "contribution") || a.ordinal - b.ordinal);
  for (const observation of ordered) {
    const { answer_id, page, role } = observation;
    const pages = observedPages.get(answer_id) ?? new Set<number>();
    pages.add(page);
    observedPages.set(answer_id, pages);
    if (role === "contribution") {
      const entries = measured.get(answer_id) ?? [];
      entries.push(revisionContribution(observation));
      measured.set(answer_id, entries);
    }
  }

  for (const [id, copies] of sources) {
    const posts = new Map<string, IntakePlanRevisionImpact>();
    for (const reading of rows) {
      const revision = copies.get(reading.plan_logical_id);
      const label = labels.get(reading.item_id);
      if (!revision || !label) continue;
      const live = sentPages.get(reading.id);
      if (posts.has(reading.item_id) && !live) continue;
      const evidence = [...(live ?? observedPages.get(reading.id) ?? [])];
      const pages = evidence.length ? evidence : reading.searched_pages.filter((page) => !reading.unreadable_pages.includes(page));
      if (!pages.length) continue;
      const sentOnNewIndex = sentBySheet.get(`${id}:${reading.item_id}`);
      if (!live && pages.every((page) => sentOnNewIndex?.has(page))) continue;
      posts.set(reading.item_id, { itemId: reading.item_id, label, answerId: reading.id, jobId: reading.job_id,
        documentId: reading.plan_logical_id, revision, page: pages[0], planFileId: reading.plan_file_id,
        contributions: measured.get(reading.id)?.filter(entry => pages.includes(entry.page)) ?? [] });
    }
    if (posts.size) impacts.set(id, [...posts.values()].sort((a, b) => a.label.localeCompare(b.label, "fr") || a.itemId.localeCompare(b.itemId)));
  }
  return impacts;
}
