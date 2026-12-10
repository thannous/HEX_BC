import { createHash, randomUUID } from "node:crypto";

import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { buildAffaireIntakeStoragePath } from "@/lib/affaires/intake";
import { buildPlanFileStoragePath, sanitizePlanPdfFilename } from "@/lib/takeoff/plan-file-display-name";
import { PLUMBING_TEMPLATE, templatePosteDrafts } from "@/lib/takeoff/plumbing-template";
import { posteOriginKey, posteSourceId, type PosteOrigin } from "@/lib/takeoff/poste-list";
import { createEmptyTakeoffPreparation } from "@/lib/takeoff/preparation";
import type { VectorItemRecord, VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

import { querySql } from "../local/calculation-gate-support";
import type { DedicatedOwner } from "../local/dedicated-owner";

// Lot 4, the send of one plan by item (« Envoyer ce plan au devis »), on the owned stack: an affaire whose list of items
// was read on several plans in one request, each plan published as the worker publishes its answers
// (public.publish_takeoff_item_answers), as item-table-support.ts seeds one plan. The reading against a list is not
// activated: the request, its dispatch, its claims and its publications run here through the database's own functions,
// in one transaction that adds the activations they need and removes those it added before its commit, leaving the ones
// it found. Fictional values only.

export type SendSeedPlan = {
  /** Its file name; the plans are read in this order (the dispatcher's display-name order). */
  name: string;
  /** What it measured, by item label: a quantity on a page; an item it does not name is not found on it. */
  measures: Record<string, { quantity: number; page: number; outcome?: "measured" } |
    { quantity: number | null; page: number | null; outcome: "uncertain" }>;
  vectorSurfaces?: Array<{ page: number; pageId: string; vectorId: string; itemLabel?: string;
    reading: VectorPageRecord; record: VectorItemRecord }>;
  /** The bytes of the plan, stored where the dossier stores them (a location is attested on them). */
  pdf?: Buffer;
  revision?: string;
  pageCount?: number;
  intakePiece?: true;
  /** The plan whose bytes this one is a copy of: the same document, page for page, for the page guard. */
  copyOf?: string;
};

export type SeededSend = {
  projectId: string;
  planSetId: string;
  items: Record<string, string>;
  plans: Array<{ name: string; fileId: string; jobId: string; digest: string; documentId?: string }>;
};

/** A fictional plan of `pages` pages, each saying its number. */
export async function fictionalSendPlanPdf(label: string, pages = 9) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= pages; page += 1) document.addPage([595, 842]).drawText(`${label} — page ${page} (fictif)`, { x: 60, y: 760, size: 18, font });
  return Buffer.from(await document.save());
}

const literal = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const text = (value: string) => `'${value.replaceAll("'", "''")}'`;
const PAGES = [2, 7];

/** An affaire of the dedicated owner, its list of items (unit « u »), read on `plans`, nothing accepted yet. */
export async function seedItemSendAffaire(owner: DedicatedOwner, input: { name: string; labels: string[]; plans: SendSeedPlan[];
  /** Items the list took from a DPGF import (a fictional one, never imported into an estimate). */
  dpgfLabels?: string[]; referenceQuantities?: Record<string, number>; dpgfReferences?: Record<string, string>;
  sectionPaths?: Record<string, string[]>; unit?: "u" | "m" | "m2"; itemUnits?: Record<string, "u" | "ens" | "m" | "m2">; shippedTemplateSource?: boolean; initiallyDistinct?: readonly [string, string];
  shippedTemplateEntries?: boolean;
  /** An item's network, material and diameter, as its list entry states them (none by default). */
  qualifiers?: Record<string, { network?: string; material?: string; diameter?: string }>;
  pages?: number[];
  calibration?: { planName: string; page: number; referenceMetres: number; paperMillimetres: number };
}): Promise<SeededSend> {
  const ids = { project: randomUUID(), upload: randomUUID(), brief: randomUUID(), planSet: randomUUID(), revision: randomUUID(),
    intent: randomUUID(), listIntent: randomUUID() };
  const host = `urn:uuid:${randomUUID()}`;
  const templateEntries = new Map((input.shippedTemplateEntries ? templatePosteDrafts(PLUMBING_TEMPLATE) : [])
    .map(entry => [entry.label, entry]));
  const scope = { tenantId: owner.tenantId, projectId: ids.project };
  const items = Object.fromEntries(input.labels.map(label => {
    const template = templateEntries.get(label);
    return [label, template ? posteSourceId(scope, template.origin) : randomUUID()];
  }));
  const dpgfImport = randomUUID();
  const unit = input.unit ?? "u";
  const pages = input.pages ?? PAGES;
  const listSource = input.shippedTemplateSource || input.shippedTemplateEntries
    ? { kind: "template", templateKey: "plomberie", title: "Plomberie", version: 1, publicationId: null } : {};
  const originOf = (label: string, intent: string): PosteOrigin => (input.dpgfLabels ?? []).includes(label)
    ? { kind: "dpgf", importId: dpgfImport, mappingId: randomUUID(), rawRowId: randomUUID(), mappedRowId: randomUUID(), rowIndex: 1,
      sheetName: null, sourceRowNumber: 2, sourcePage: null, tableIndex: null, documentId: null,
      reference: input.dpgfReferences?.[label] ?? "1.1", sourceUnit: input.itemUnits?.[label] ?? unit,
      measurementNotesDigest: null, factsDigest: "f".repeat(64) }
    // Each item added by hand, as the list's write function records it (its intent, its author, in which revision).
    : templateEntries.get(label)?.origin ??
      { kind: "manual", intentId: intent, addedBy: owner.userId, addedAt: new Date().toISOString(), addedInRevision: 1 } as const;
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const { storage } = createClient(backend.origin, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const plans: Array<SeededSend["plans"][number] & { token: string; path: string; storedName: string; size: number; spec: SendSeedPlan; intakePath?: string }> = [];
  for (const spec of input.plans) {
    const fileId = randomUUID();
    const original = spec.copyOf ? plans.find((plan) => plan.name === spec.copyOf) : undefined;
    if (spec.copyOf && !original) throw new Error("A copy names a plan seeded before it.");
    const digest = original?.digest ?? createHash("sha256").update(spec.pdf ?? fileId).digest("hex");
    const storedName = spec.intakePiece ? sanitizePlanPdfFilename(spec.name) : spec.name;
    const path = buildPlanFileStoragePath({ tenantId: owner.tenantId, setId: ids.planSet, fileId, fileName: storedName });
    if (spec.pdf && (await storage.from("plan-files").upload(path, spec.pdf, { contentType: "application/pdf" })).error) {
      throw new Error("The plan's bytes were not stored.");
    }
    const documentId = spec.intakePiece ? randomUUID() : undefined;
    const intakePath = documentId ? buildAffaireIntakeStoragePath({ tenantId: owner.tenantId, projectId: ids.project,
      uploadId: ids.upload, documentId, fileName: spec.name }) : undefined;
    if (intakePath && (!spec.pdf || (await storage.from("affaire-intake").upload(intakePath, spec.pdf, { contentType: "application/pdf" })).error)) {
      throw new Error("The dossier piece's bytes were not stored.");
    }
    plans.push({ name: spec.name, fileId, jobId: randomUUID(), digest, token: randomUUID(), path, storedName, size: spec.pdf?.length ?? 8, spec, documentId, intakePath });
  }
  const selection = { profileId: "profil-fictif", model: "modele-fictif", reasoningEffort: null, hostId: host,
    authorizationId: "autorisation-fictive" };
  const preparation = createEmptyTakeoffPreparation({ estimateVersionId: null });
  preparation.objective = unit === "m2" ? "measure_area" : unit === "m" ? "measure_length" : "count";
  preparation.objective_confirmed = true;
  preparation.scope = { ...preparation.scope, lots: ["Plomberie"], confirmed: true };
  preparation.conventions = { ...preparation.conventions, unit, confirmed: true,
    ...((unit === "m2" || unit === "m") && { measurement_basis: "dimensioned" as const }) };
  if (input.calibration) {
    const { planName, page, referenceMetres, paperMillimetres } = input.calibration;
    const source = plans.find(plan => plan.name === planName);
    if (!source) throw new Error("The calibration must name a seeded plan.");
    preparation.conventions = { ...preparation.conventions, measurement_basis: "calibrated",
      calibration: { document_id: source.fileId, page, reference_length: referenceMetres,
        reference_unit: "m", measured_span: paperMillimetres, measured_span_unit: "paper_mm" } };
  }
  preparation.destination = { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true };
  preparation.processing = { level: "C", provider: "chatgpt" };
  preparation.sources = plans.map((plan) => ({ document_id: plan.fileId, document_name: plan.name, kind: "plan" as const, revision: plan.spec.revision ?? "A",
    source_version: "version-fictive-1", pages, active: true, confirmed: true, plan_set_id: ids.planSet, file_path: plan.path,
    page_count: plan.spec.pageCount ?? 9, logical_document_id: null, content_hash: plan.digest, source_updated_at: null, mime_type: "application/pdf",
    page_triage: null }));
  if (input.initiallyDistinct) {
    const [left, right] = input.initiallyDistinct.map((name) => {
      const match = plans.find((plan) => plan.name === name);
      if (!match) throw new Error("The revision decision must name seeded plans.");
      return { document_id: match.fileId, content_hash: match.digest };
    });
    preparation.plan_revision_decisions = [{ left, right, choice: "distinct" }];
  }
  const unitBudget = { tokens: 100_000, cost_cents: 500 };
  const manifest = {
    format_version: 2, intent: "initial",
    order: { kind: "item_list", version: 2, list: { revision_id: ids.revision, revision: 1, content_sha256: "1".repeat(64),
      item_count: input.labels.length } },
    dispatch: { order: "display_name", version: 1 },
    units: plans.map((plan, index) => ({ key: `plan:${plan.fileId}`, ordinal: index + 1, plans: [plan.fileId], pages, page_count: plan.spec.pageCount ?? 9,
      vector_pages: new Set(plan.spec.vectorSurfaces?.map(({ pageId }) => pageId)).size, budget: unitBudget })),
    plans: plans.map((plan) => ({ entry_key: plan.fileId, plan_file_id: plan.fileId, name: plan.name, logical_id: plan.documentId ?? plan.fileId,
      intake_document_id: plan.documentId ?? null, generation: "generation-fictive-1", content_sha256: plan.digest, pages, page_count: plan.spec.pageCount ?? 9 })),
    // The request's budget is its plans' (the seal compares the sum of the units' budgets with it).
    coverage: { plans_retained: plans.length, plans_omitted: [] }, references: [],
    budget: { tokens: unitBudget.tokens * plans.length, cost_cents: unitBudget.cost_cents * plans.length },
  };
  const jobs = plans.map((plan) => ({ id: plan.jobId, plan_set_id: ids.planSet, launch_unit_key: `plan:${plan.fileId}`,
    source_file_name: plan.name, source_file_type: "application/pdf", source_file_size_bytes: plan.size, prompt_version: "fixture",
    execution_host_id: host }));
  const result = { extracted_json: {}, warnings: [], tables: [], provider_meta: {}, confidence: null, token_count: 10, cost_cents: 0,
    duration_ms: 5, job_duration_ms: 6, run_metrics: [] };

  const publications = plans.map((plan) => {
    const rows: Array<Record<string, unknown>> = [];
    const answers = input.labels.map((label) => {
      const measure = plan.spec.measures[label];
      const base = { item_id: items[label], searched_pages: pages, unreadable_pages: [] as number[], candidate: null, quantity: null };
      if (!measure) {
        return { ...base, outcome: "not_found", observations: [],
          reasons: [{ code: "NO_INDICATION", by: "model", text: "Aucun indice sur les pages lues (fictif).", chunk_id: "f1-b1" }] };
      }
      const unit = input.itemUnits?.[label] ?? input.unit ?? "u";
      const evidence = unit === "m" ? "Tronçon EF mesuré à l’axe sur la feuille témoin" : unit === "m2" ? "Sol net fictif, contour et réservations visibles sur la feuille" : "Symboles relevés (fictif)";
      const basis = unit === "m2" ? "sol net" : null;
      const alternatives = (plan.spec.vectorSurfaces ?? []).filter(({ itemLabel }) => itemLabel === label).map((vector) => ({
        page: vector.page, evidence: vector.record.item.evidence ?? evidence, method: "vector_reading", confidence: 0.9,
        quantity: vector.record.item.quantity, unit, measurement_basis: null, role: "alternative", source: "vector",
        chunk_id: null, vector_key: vector.vectorId, takeoff_item_id: null,
      }));
      const unreadablePage = measure.page === 7 ? 2 : 7;
      if (measure.outcome === "uncertain") return { ...base, outcome: "uncertain", unreadable_pages: [unreadablePage],
        searched_pages: PAGES.filter(page => page !== unreadablePage),
        candidate: measure.quantity === null ? null : { value: measure.quantity, unit },
        reasons: [{ code: "PAGES_UNREADABLE", by: "worker", text: null, chunk_id: null }],
        observations: [
          ...(measure.page === null ? [] : [{ page: measure.page, evidence, method: "scaled_measure", confidence: 0.6,
            quantity: measure.quantity, unit, measurement_basis: null, role: "candidate", source: "model", chunk_id: "f1-b1",
            vector_key: null, takeoff_item_id: null }]),
          ...alternatives,
        ],
      };
      const rowId = randomUUID();
      rows.push({ id: rowId, designation: label, quantity: measure.quantity, unit, confidence: 0.9, evidence,
        source_file_name: plan.name, source_page: measure.page, metadata: {} });
      return { ...base, outcome: "measured", reasons: [], quantity: { value: measure.quantity, unit }, observations: [{ page: measure.page,
        evidence, method: unit === "m" ? "scaled_measure" : unit === "m2" ? "area_measurement" : "symbol_count", confidence: 0.9, quantity: measure.quantity, unit,
        measurement_basis: basis, role: "contribution", source: "model", chunk_id: "f1-b1", vector_key: null, takeoff_item_id: rowId }, ...alternatives] };
    });
    const vectors = plan.spec.vectorSurfaces;
    const vector = vectors?.length ? literal({
      pages: [...new Map(vectors.map(row => [row.pageId, row])).values()].map(({ pageId, page, reading }) => ({ id: pageId, plan_file_id: plan.fileId, source_file_name: plan.name,
        source_page: page, reading, schema_version: 1 })),
      items: vectors.map(({ vectorId, record, page }) => ({ ...record.item, id: vectorId, source_file_name: plan.name, source_page: page,
        is_excluded: true, exclusion_reason: "Lecture vectorielle", rules_stale: false })),
      geometries: vectors.map(({ vectorId, pageId, record }) => ({ takeoff_item_id: vectorId, vector_page_id: pageId,
        geometry: record.geometry, schema_version: 1 })), choices: [],
    }) : "null";
    return `select job_id from public.dispatch_next_takeoff_host_job(${text(host)});
select count(*) from public.claim_observed_local_takeoff_job('${plan.jobId}', '${owner.tenantId}', ${text(host)}, clock_timestamp(),
  '${plan.token}', clock_timestamp() + interval '30 minutes', 'modele-fictif', 'fixture', 'pending', 0);
select answer_count from public.publish_takeoff_item_answers('${plan.jobId}', '${plan.token}', now(), 'modele-fictif',
  'takeoff-c-postes-v1', '{"schema_version":"v2","prompt_version":"takeoff-c-postes-v1"}'::jsonb, array[${pages.join(", ")}], ${literal(answers)},
  '[]'::jsonb, ${literal(result)}, ${literal(rows)}, ${vector});
-- The server evaluated the rules of the rows: none fails.
update public.takeoff_items set rules_stale = false, rules_evaluated_at = now(), rule_results = '[]'::jsonb where job_id = '${plan.jobId}';`;
  });

  const sql = `begin;
insert into public.feature_flags (tenant_id, flag_key, enabled) values ('${owner.tenantId}', 'TAKEOFF_MODULE_ENABLED', true)
on conflict (tenant_id, flag_key) do update set enabled = true;
insert into public.estimate_projects (id, tenant_id, user_id, name) values ('${ids.project}', '${owner.tenantId}', '${owner.userId}', ${text(input.name)});
insert into public.affaire_intake_uploads (id, project_id, created_by, status) values ('${ids.upload}', '${ids.project}', '${owner.userId}', 'ready');
insert into public.affaire_intake_documents (id, upload_id, created_by, file_name, mime_type, size_bytes, storage_path, content_sha256,
  upload_status, classification_status, document_kind, classification_source, classified_at, classified_by)
select (p->>'id')::uuid, '${ids.upload}', '${owner.userId}', p->>'name', 'application/pdf', (p->>'size')::integer,
  p->>'path', p->>'hash', 'uploaded', 'classified', 'plans', 'manual', now(), '${owner.userId}'
from jsonb_array_elements(${literal(plans.filter((plan) => plan.documentId).map((plan) => ({
  id: plan.documentId, name: plan.name, size: plan.size, path: plan.intakePath, hash: plan.digest,
})))}) as x(p);
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
values ('${ids.brief}', '${ids.project}', '${ids.upload}', 'confirme', 'Résumé fictif', 'Objet fictif', now(), '${owner.userId}');
insert into public.plan_sets (id, tenant_id, project_id, name) values ('${ids.planSet}', '${owner.tenantId}', '${ids.project}', 'Plans du dossier');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count, file_hash, metadata)
select (p->>'id')::uuid, '${owner.tenantId}', '${ids.planSet}', p->>'name', p->>'path', 'application/pdf', (p->>'size')::integer,
  (p->>'pageCount')::integer, p->>'hash', case when d.id is null then '{}'::jsonb else jsonb_build_object(
    'source','affaire-intake','intake_document_id',d.id,'intake_storage_path',d.storage_path,'intake_generation',d.plan_copy_generation,
    'original_file_name',d.file_name) end
from jsonb_array_elements(${literal(plans.map((plan) => ({ id: plan.fileId, name: plan.storedName, path: plan.path, size: plan.size,
  hash: plan.spec.pdf ? plan.digest : null, pageCount: plan.spec.pageCount ?? 9, documentId: plan.documentId,
})))}) as x(p) left join public.affaire_intake_documents d on d.id=(p->>'documentId')::uuid;
-- The list as its write function stores it (its digest is fictional: the seal compares it with itself).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select (item ->> 'id')::uuid, '${owner.tenantId}', '${ids.project}', item ->> 'kind', 1, '${owner.userId}'
from jsonb_array_elements(${literal(input.labels.map((label) => ({ id: items[label], kind: originOf(label, "").kind })))}) as x(item);
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256, gesture_sha256,
  intent_key, created_by)
values ('${ids.revision}', '${owner.tenantId}', '${ids.project}', 1, 'item_added', ${literal(listSource)}, ${input.labels.length}, repeat('1', 64), repeat('a', 64),
  '${ids.listIntent}', '${owner.userId}');
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label, expected_unit,
  sections, origin_kind, origin, reference_quantity, qualifiers)
select '${ids.revision}', '${owner.tenantId}', '${ids.project}', (entry ->> 'id')::uuid, (position - 1)::integer, entry ->> 'sourceKey',
  entry ->> 'label', entry ->> 'unit', entry -> 'sections', entry #>> '{origin,kind}', entry -> 'origin', (entry ->> 'reference')::numeric,
  coalesce(entry -> 'qualifiers', '{}'::jsonb)
from jsonb_array_elements(${literal(input.labels.map(label => {
    const template = templateEntries.get(label);
    const origin = originOf(label, randomUUID());
    return {
      id: items[label], label, unit: input.itemUnits?.[label] ?? template?.expectedUnit ?? unit, reference: input.referenceQuantities?.[label],
      qualifiers: input.qualifiers?.[label],
      sourceKey: template ? posteOriginKey(origin) : `manual:${items[label]}`, origin,
      sections: template?.sections ?? input.sectionPaths?.[label]?.map((title, index) => ({ id: title, title, order: index + 1 }))
        ?? [{ id: "appareils", title: "Appareils sanitaires", order: 1 }],
    };
  }))})
  with ordinality as e(entry, position);
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by, updated_by)
select '${owner.tenantId}', '${ids.project}', 1, snapshot -> 'preparation', snapshot, now(), '${owner.userId}', '${owner.userId}'
from (select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', '${owner.userId}',
  'confirmed_at', now(), 'execution_selection', ${literal(selection)},
  'readiness', '{"status":"ready","can_launch":true,"blockers":[],"reservations":[]}'::jsonb,
  'preparation', jsonb_set(${literal(preparation)}, '{sources}', (select jsonb_agg(s.source || jsonb_build_object('source_updated_at',
    to_jsonb(f.updated_at)) order by s.n) from jsonb_array_elements(${literal(preparation.sources)}) with ordinality as s(source, n)
    join public.plan_files f on f.id = (s.source ->> 'document_id')::uuid))) as snapshot) s;
set local session_replication_role = origin;
${input.shippedTemplateEntries ? `
-- Restore the canonical association needed to carry these measured items into a later list revision.
insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
select tenant_id, project_id, source_key, item_id, 'origin', 1, '${owner.userId}'
from public.takeoff_list_revision_entries
where revision_id = '${ids.revision}' and origin_kind = 'template';` : ""}

-- What the second measuring order needs, for this transaction only: the activations it adds are removed before its
-- commit, and those it found stay as they were.
create temporary table seed_activations_added (name text not null) on commit drop;
with added as (insert into private.takeoff_launch_activation (active_from) values (now() - interval '1 minute') on conflict do nothing
  returning 1) insert into seed_activations_added select 'launch' from added;
with added as (insert into private.takeoff_completion_activation (active_from) values (now() - interval '1 minute') on conflict do nothing
  returning 1) insert into seed_activations_added select 'completion' from added;
with added as (insert into private.takeoff_plan_dispatch_activation (active_from) values (now() - interval '1 minute') on conflict do nothing
  returning 1) insert into seed_activations_added select 'dispatch' from added;
with added as (insert into private.takeoff_item_list_order_activation (active_from) values (now() - interval '1 minute') on conflict do nothing
  returning 1) insert into seed_activations_added select 'item_list' from added;

select outcome from public.launch_manual_takeoff_plan_request('${owner.tenantId}', '${ids.project}', '${owner.userId}', '${ids.intent}',
  'initial', null, ${text(host)}, ${literal(selection)}, jsonb_set(${literal(manifest)},'{plans}',(
    select jsonb_agg(case when d.id is null then p else p || jsonb_build_object('generation',d.plan_copy_generation) end order by n)
    from jsonb_array_elements(${literal(manifest.plans)}) with ordinality as x(p,n)
    left join public.affaire_intake_documents d on d.id=(p->>'intake_document_id')::uuid
  )),
  (select confirmed_snapshot from public.takeoff_preparations where project_id = '${ids.project}'), ${literal(jobs)},
  '${ids.planSet}', 1, array[${plans.map((plan) => `'${plan.fileId}'::uuid`).join(", ")}]);
${publications.join("\n")}

delete from private.takeoff_item_list_order_activation where exists (select 1 from seed_activations_added where name = 'item_list');
delete from private.takeoff_plan_dispatch_activation where exists (select 1 from seed_activations_added where name = 'dispatch');
delete from private.takeoff_completion_activation where exists (select 1 from seed_activations_added where name = 'completion');
delete from private.takeoff_launch_activation where exists (select 1 from seed_activations_added where name = 'launch');
commit;
select 'ITEM_SEND_SEEDED';
`;
  const output = await querySql(sql);
  if (!output.includes("ITEM_SEND_SEEDED")) throw new Error("The item send seed did not commit.");
  return { projectId: ids.project, planSetId: ids.planSet, items,
    plans: plans.map(({ name, fileId, jobId, digest, documentId }) => ({ name, fileId, jobId, digest, ...(documentId && { documentId }) })) };
}

/** A newer request for the same logical plan, without a published answer. */
export async function seedUnansweredPlanRevision(owner: DedicatedOwner, affair: SeededSend, originalName: string, name: string) {
  const original = affair.plans.find(plan => plan.name === originalName);
  if (!original) throw new Error("The prior physical plan is required.");
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const workerKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname) || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST || !workerKey) {
    throw new Error("An owned local stack is required.");
  }
  const fileId = randomUUID();
  const requestId = randomUUID();
  const jobId = randomUUID();
  const bytes = await fictionalSendPlanPdf(name);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const path = `${owner.tenantId}/${affair.planSetId}/${fileId}/${name}`;
  const storage = createClient(backend.origin, workerKey, { auth: { persistSession: false } }).storage.from("plan-files");
  if ((await storage.upload(path, bytes, { contentType: "application/pdf" })).error) throw new Error("The new plan was not stored.");
  await querySql(`begin;
set local session_replication_role = replica;
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count, file_hash)
values ('${fileId}', '${owner.tenantId}', '${affair.planSetId}', ${text(name)}, ${text(path)}, 'application/pdf', ${bytes.length}, 9, '${hash}');
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, command_digest, state,
  confirmed_by, payer_id, mandate_kind, execution_host_id, mandate_selection, mandated_at, mandate_revision, manifest,
  manifest_digest, preparation_snapshot, units_expected, token_budget, cost_budget_cents, admitted_at, item_list_revision_id)
select '${requestId}', r.tenant_id, r.project_id, 'manual', 'reread_plans', gen_random_uuid(), repeat('c', 64), 'admitted',
  r.confirmed_by, r.payer_id, 'command', r.execution_host_id, r.mandate_selection, now(), 1,
  r.manifest || jsonb_build_object('intent', 'reread_plans',
    'plans', jsonb_build_array(p.value || jsonb_build_object('entry_key', '${fileId}', 'plan_file_id', '${fileId}', 'name', ${text(name)},
      'generation', 'generation-fictive-C', 'content_sha256', '${hash}')),
    'units', jsonb_build_array(u.value || jsonb_build_object('key', 'plan:${fileId}', 'ordinal', 1, 'plans', jsonb_build_array('${fileId}')))),
  repeat('c', 64), j.preparation_snapshot, 1, r.token_budget, r.cost_budget_cents, now(), r.item_list_revision_id
from public.takeoff_jobs j join public.takeoff_launch_requests r on r.id = j.launch_request_id
cross join lateral jsonb_array_elements(r.manifest -> 'plans') p(value)
cross join lateral jsonb_array_elements(r.manifest -> 'units') u(value)
where j.id = '${original.jobId}' and p.value ->> 'plan_file_id' = '${original.fileId}' and u.value ->> 'key' = j.launch_unit_key;
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, created_by, level, status, execution_provider, execution_host_id,
  processing_strategy, source_file_name, launch_request_id, launch_unit_key, preparation_snapshot)
select '${jobId}', j.tenant_id, j.project_id, j.plan_set_id, j.created_by, j.level, 'pending', j.execution_provider, j.execution_host_id,
  j.processing_strategy, ${text(name)}, '${requestId}', 'plan:${fileId}', j.preparation_snapshot
from public.takeoff_jobs j where j.id = '${original.jobId}';
commit;`);
  return { fileId, jobId };
}

/**
 * The member accepts the measured items of one plan, in that plan's scope, through the table's own command in their
 * session (its claims), as « Accepter les mesurés sans anomalie » does: what is retained, and only that, is sent.
 */
export async function acceptOnPlan(owner: DedicatedOwner, projectId: string, plan: { fileId: string; jobId: string; documentId?: string }, itemIds: string[]) {
  const targets = itemIds.map((itemId) => `jsonb_build_object('item_id', '${itemId}', 'entry_revision', 0,
    'answers', (select jsonb_agg(jsonb_build_object('answer_id', a.id, 'decision_revision', 0, 'entry_revision', 0))
      from public.takeoff_item_answers a where a.item_id = '${itemId}' and a.job_id = '${plan.jobId}'))`);
  const output = await querySql(`begin;
select set_config('request.jwt.claims', ${text(JSON.stringify({ role: "authenticated", sub: owner.userId }))}, true);
select set_config('request.jwt.claim.sub', '${owner.userId}', true);
set local role authenticated;
select public.review_takeoff_items('${owner.tenantId}', '${projectId}', jsonb_build_object('command_version', 1,
  'intent_key', '${randomUUID()}', 'gesture', 'accept_measured', 'scope', jsonb_build_object('kind', 'plan', 'plan_logical_id', '${plan.documentId ?? plan.fileId}'),
  'targets', jsonb_build_array(${targets.join(", ")}), 'apply', ${literal(itemIds)}, 'skipped', '[]'::jsonb)) ->> 'outcome';
commit;`);
  if (!output.includes("applied")) throw new Error(`The acceptance on plan ${plan.fileId} was not applied: ${output.slice(-400)}`);
}

async function json<T>(sql: string): Promise<T> {
  return JSON.parse((await querySql(sql)).at(-1) || "[]") as T;
}

/** A line's own entries, which a send by item never changes (only its quantity, and what engine 3 derives from it). */
// `h_mo` is not among them: under engine 3 it is the line's total hours, derived from its hours per unit and its quantity.
const LINE_INPUTS = ["unit_price_ht_cents", "pu_ht_cents", "h_mo_per_unit", "h_mo_atelier_per_unit", "h_mo_chantier_per_unit",
  "tax_rate_bp", "k_fo", "k_fo_manual", "k_mo", "k_mo_atelier", "k_mo_chantier", "fo_price_origin", "pricing_status",
  "selected_supplier_price_id", "product_id", "line_nature", "title", "unit_code", "parent_id"];

export type OwnedLine = { id: string; version_id: string; item_type: string; parent_id: string | null; title: string | null; quantity: number;
  position: number; inputs: Record<string, unknown> };

/** Every version of the affaire. */
export const readOwnedVersions = (projectId: string) => json<Array<{ id: string; version_number: number; status: string;
  calc_engine_version: number }>>(`select coalesce(jsonb_agg(to_jsonb(v) order by v.version_number), '[]')
  from (select id, version_number, status, calc_engine_version from public.estimate_versions where project_id = '${projectId}') v;`);

/** Every section and line of the affaire's versions, in document order, with each line's own entries. */
export const readOwnedLines = (projectId: string) => json<OwnedLine[]>(`select coalesce(jsonb_agg(to_jsonb(x) order by x.position, x.id), '[]')
  from (select i.id, i.version_id, i.item_type, i.parent_id, i.title, i.quantity::float8 as quantity, i.position,
      (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(i)) e where e.key = any(${`array[${LINE_INPUTS.map((key) => `'${key}'`).join(", ")}]`})) as inputs
    from public.estimate_items i join public.estimate_versions v on v.id = i.version_id
    where v.project_id = '${projectId}') x;`);

/** The live and replaced parts of the sends by item of the affaire: which job brought how much to which line. */
export const readOwnedParts = (projectId: string) => json<Array<{ job_id: string; quantity: number; state: string; estimate_item_id: string | null;
  item_id: string }>>(`select coalesce(jsonb_agg(to_jsonb(p) order by p.job_id, p.state), '[]')
  from (select p.job_id, p.quantity::float8 as quantity, p.state, t.estimate_item_id, p.item_id
    from public.takeoff_item_send_parts p join public.takeoff_item_send_targets t on t.id = p.target_id
    where p.project_id = '${projectId}') p;`);

export const countOwnedReceipts = async (projectId: string) =>
  Number((await querySql(`select count(*) from public.takeoff_item_send_receipts where project_id = '${projectId}';`)).at(-1));

/** Another member of the tenant holds the editor's lease on the draft, as the editor holds it. */
export async function holdDraftElsewhere(input: { tenantId: string; versionId: string; userId: string }) {
  await querySql(`insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
    values ('${input.versionId}', '${input.userId}', '${input.tenantId}', now() + interval '10 minutes', '${randomUUID()}');`);
}

export async function releaseDraftElsewhere(versionId: string, userId: string) {
  await querySql(`delete from public.draft_locks where version_id = '${versionId}' and user_id = '${userId}';`);
}

// pagehide keepalives may bypass browser.route as their document is destroyed.
// Buffer each actual scoped DELETE across navigation so even the last one gets
// its server response before the test forwards the departed editor's POST.
export async function deferEditorDepartureReleases(browser: Browser, lockUrl: string) {
  await browser.evaluate((path) => {
    const key = `army-departure:${path}`;
    const sessions: (string | null)[] = [];
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (input === path && init?.method === "DELETE" && init.keepalive) {
        sessions.push(new Headers(init.headers).get("x-estimate-draft-lock-session-id"));
        sessionStorage.setItem(key, JSON.stringify(sessions));
        return new Promise<Response>(() => {});
      }
      return send(input, init);
    };
    return true;
  }, lockUrl);
}

export async function deliverEditorDepartureReleases(browser: Browser, lockUrl: string, editorSession: string) {
  return browser.evaluate(async ({ path, editor }) => {
    const key = `army-departure:${path}`;
    const sessions: unknown[] = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    sessionStorage.removeItem(key);
    const results = [];
    for (const session of sessions) {
      if (session !== editor) throw new Error("Unexpected departure lease identity");
      const response = await fetch(path, { method: "DELETE", headers: { "x-estimate-draft-lock-session-id": editor } });
      results.push({ status: response.status, released: (await response.json()).data?.released });
    }
    return results;
  }, { path: lockUrl, editor: editorSession });
}

/** The imported draft has the same raw and mapped row as the item the worker read. */
export async function seedRetainDestination(project: string, item: string, tenant: string, actor: string, reference: number,
  { label = "Lavabo", unit = "u", pu = 1000, initialQuantity = reference, saleCoefficientFo = 1.3 }:
    { label?: string; unit?: string; pu?: number; initialQuantity?: number; saleCoefficientFo?: number } = {}) {
  const version = randomUUID(), section = randomUUID(), line = randomUUID();
  await querySql(`begin;
    insert into public.estimate_versions(id,tenant_id,project_id,version_number,calc_engine_version,status,
      max_section_depth,currency,margin_mode,margin_multiplier,margin_bp,global_coefficient,discount_bp,discount_mode,tax_rate_bp,
      rounding_mode,rounding_step_cents,sale_coefficient_fo,sale_coefficient_mo,gross_ht_cents,discount_applied_cents,
      commercial_rounding_cents,total_ht_cents,total_tax_cents,total_ttc_cents)
    values ('${version}','${tenant}','${project}',1,3,'draft',3,'EUR','fixed',1,0,1,0,'simple',2000,'none',1,${saleCoefficientFo},1.2,0,0,0,0,0,0);
    insert into public.dpgf_imports(id,tenant_id,project_id,user_id,filename,source_format,status,row_count,parse_mode)
      select (origin->>'importId')::uuid,'${tenant}','${project}','${actor}','chiffrage-temoin.xlsx','xlsx','completed',1,'server'
      from public.takeoff_list_revision_entries where item_id='${item}';
    insert into public.dpgf_rows_raw(id,tenant_id,import_id,row_index,payload)
      select (origin->>'rawRowId')::uuid,'${tenant}',(origin->>'importId')::uuid,1,${literal({ designation: label })}
      from public.takeoff_list_revision_entries where item_id='${item}';
    insert into public.dpgf_rows_mapped(id,tenant_id,import_id,raw_row_id,payload,status)
      select (origin->>'mappedRowId')::uuid,'${tenant}',(origin->>'importId')::uuid,(origin->>'rawRowId')::uuid,
        jsonb_build_object('designation',${text(label)},'quantity',${reference},'unit',${text(unit)}),'mapped'
      from public.takeoff_list_revision_entries where item_id='${item}';
    select set_config('miaouffrage.estimate_v3_writer','${version}',true);
    insert into public.estimate_items(id,tenant_id,version_id,item_type,position,title)
      values ('${section}','${tenant}','${version}','section',1,'Appareils sanitaires');
    insert into public.estimate_items(id,tenant_id,version_id,parent_id,item_type,position,title,quantity,unit_code,
      unit_price_ht_cents,tax_rate_bp,k_fo,h_mo,k_mo,pu_ht_cents,line_total_ht_cents,line_tax_cents,line_total_ttc_cents,
      fo_provision,source_provider,source_metadata)
      select '${line}','${tenant}','${version}','${section}','line',1,${text(label)},${initialQuantity},${text(unit)},
        ${pu},2000,1,0,1,${pu},${initialQuantity * pu},${Math.round(initialQuantity * pu / 5)},${Math.round(initialQuantity * pu * 1.2)},1,'dpgf',
        jsonb_build_object('import_id',origin->>'importId','mapped_row_id',origin->>'mappedRowId','dpgf_source_quantity',${reference})
      from public.takeoff_list_revision_entries where item_id='${item}';
    select public.estimate_v3_complete_entry_for_writer('${version}',array['${line}'::uuid]);
    commit;`);
  return { version, line };
}

/**
 * « Détails du poste », the bubble of ⓘ in the « Poste sélectionné » window's heading, opened (if it is not yet) on `tab`:
 * the terms, the state, the source (« Résumé »), the proof (« Preuve ») and the journal (« Historique »).
 */
export async function openPosteDetails(browser: Browser, tab: "Résumé" | "Preuve" | "Historique" = "Résumé") {
  const bubble = browser.locator('[data-testid="poste-detail-bulle"]');
  // Read from its ⓘ, not from the bubble: a bubble closing still shows for its fade.
  const trigger = browser.locator('[data-testid="poste-details"]');
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  await browser.locator(`[data-testid="poste-detail-bulle"] [role="tab"]:text-is("${tab}")`).click();
  return bubble;
}

/** « Détails du poste » closed again (its ⓘ pressed), so that the plan and the window take the next gestures: it lies
 *  over the window while open. */
export async function closePosteDetails(browser: Browser) {
  const trigger = browser.locator('[data-testid="poste-details"]');
  if (await trigger.getAttribute("aria-expanded") === "true") await trigger.click();
  await expect(browser.locator('[data-testid="poste-detail-bulle"]')).toBeHidden();
}

/**
 * The value « Détails du poste » gives one of the poste's figures (« Mesuré sur plan », « Prévu à la DPGF », « Écart »,
 * « Quantité retenue »): its « Résumé » lists them as terms and values, opened here.
 */
export async function posteFigure(browser: Browser, term: string) {
  await openPosteDetails(browser);
  return browser.locator(`[data-testid="poste-detail-bulle"] dl[data-slot="definition-list"] > dt:text-is("${term}") + dd`);
}
