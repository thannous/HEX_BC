import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { ApiError, conflict, forbidden, internalError, mapSupabaseError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database, Json } from "@/types/database";
import {
  ITEM_LIST_LIMITS,
  itemListEntries,
  posteFromStoredEntry,
  proposeItemListRevision,
  storedItemListRevision,
  withAddedItem,
  type ItemListContinuity,
  type StoredItemListEntry,
} from "./item-list";
import { hasUsableDpgf, readItemListDpgfGeneration, resolveDpgfItemListSource, resolveItemListSources,
  type ItemListSourceState } from "./item-list-sources-server";
import type { ItemListTemplateChoice } from "./item-list-template-contracts";
import type { ItemTemplateKey } from "./item-template";
import { readPublishedItemTemplate } from "./item-template-server";
import { listPersonalItemTemplates } from "./personal-item-template-server";
import type { TakeoffPreparationSource } from "./preparation";
import type { DpgfPosteProjection } from "./poste-list-dpgf";
import type { DpgfPosteOrigin, Poste, PosteListScope, PosteOrigin, PosteQualifiers, PosteRevision } from "./poste-list";
import { asRecord } from "@/lib/value-guards";

type Client = SupabaseClient<Database>;

export type StoredItemListRevisionRow = {
  id: string; revision: number; cause: "initial" | "proposal" | "item_added" | "item_removed"; sources: Json; item_count: number;
  content_sha256: string; created_by: string; created_at: string; intent_key: string;
};

export type StoredItemList = {
  row: StoredItemListRevisionRow;
  revision: PosteRevision;
  entries: readonly StoredItemListEntry[];
  history: StoredItemListRevisionRow[];
  continuities: Array<{ source_key: string; item_id: string; accepted_in_revision: number; accepted_by: string; accepted_at: string }>;
  /** Every origin key the affaire's registry holds: a key already known is never offered as a new continuity. */
  registeredKeys: Set<string>;
  registeredSources: ReadonlyMap<string, string>;
};

const PAGE = 1000;

/** Every row of an ordered read, page by page, checked against its exact count (a write meanwhile refuses the read). */
export async function readOrdered<Row>(query: (from: number, to: number) => PromiseLike<{
  data: Row[] | null; error: unknown; count: number | null;
}>): Promise<Row[]> {
  const rows: Row[] = [];
  let expected: number | null = null;
  while (expected === null || rows.length < expected) {
    const { data, error, count } = await query(rows.length, rows.length + PAGE - 1);
    if (error) throw mapSupabaseError(error as Parameters<typeof mapSupabaseError>[0], "Impossible de lire la liste des postes.");
    if (count === null || (expected !== null && count !== expected)) {
      throw internalError("La liste des postes a changé pendant sa lecture : rechargez la page.");
    }
    expected = count;
    rows.push(...(data ?? []));
    if (!data?.length) break;
  }
  if (rows.length !== expected) throw internalError("La liste des postes a changé pendant sa lecture : rechargez la page.");
  return rows;
}

/** The latest stored revision of an affaire's list, read with the client given (a member's session reads it under RLS). */
export async function readStoredItemList(client: Client, scope: PosteListScope): Promise<StoredItemList | null> {
  const { data: history, error } = await client.from("takeoff_list_revisions")
    .select("id, revision, cause, sources, item_count, content_sha256, created_by, created_at, intent_key")
    .eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId).order("revision", { ascending: false }).limit(20);
  if (error) throw mapSupabaseError(error, "Impossible de lire la liste des postes.");
  const [row] = (history ?? []) as StoredItemListRevisionRow[];
  if (!row) return null;
  const [entries, continuities] = await Promise.all([
    readOrdered<StoredItemListEntry>((from, to) => client.from("takeoff_list_revision_entries")
      .select("item_id, source_key, label, expected_unit, measurement_basis, qualifiers, sections, synonyms, origin, reference_quantity",
        { count: "exact" })
      .eq("revision_id", row.id).order("position").range(from, to) as never),
    readOrdered<StoredItemList["continuities"][number] & { kind: "origin" | "continuity" }>((from, to) =>
      client.from("takeoff_list_item_sources")
        .select("source_key, item_id, kind, accepted_in_revision, accepted_by, accepted_at", { count: "exact" })
        .eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId).order("source_key").range(from, to) as never),
  ]);
  if (entries.length !== row.item_count) throw internalError("La liste des postes enregistrée est incomplète.");
  const accepted = continuities.filter(({ kind }) => kind === "continuity")
    .map(({ source_key, item_id, accepted_in_revision, accepted_by, accepted_at }) =>
      ({ source_key, item_id, accepted_in_revision, accepted_by, accepted_at }));
  const aliases = Object.fromEntries(accepted.map(({ source_key, item_id }) => [source_key, item_id]));
  return {
    row, entries, history: (history ?? []) as StoredItemListRevisionRow[], continuities: accepted,
    registeredKeys: new Set(continuities.map(({ source_key }) => source_key)),
    registeredSources: new Map(continuities.map(({ source_key, item_id }) => [source_key, item_id])),
    revision: storedItemListRevision(scope, { revision: row.revision, entries, aliases }),
  };
}

/**
 * The items of a revision a launch request sealed (lot 4: the worker of one of its jobs reads them, with the server's
 * client), in the revision's order: its row checked against the affaire and the count the request sealed, then its
 * entries, every position present once. Nothing else of the list is read; a later revision changes nothing here.
 */
export async function readSealedItemListItems(client: Client, input: {
  tenantId: string; projectId: string; revisionId: string; itemCount: number;
}): Promise<Poste[]> {
  const { data: row, error } = await client.from("takeoff_list_revisions").select("id, item_count")
    .eq("id", input.revisionId).eq("tenant_id", input.tenantId).eq("project_id", input.projectId).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire la liste des postes de cette analyse.");
  if (!row || row.item_count !== input.itemCount) throw internalError("La liste des postes scellée par cette analyse est introuvable.");
  const entries = await readOrdered<StoredItemListEntry & { position: number }>((from, to) => client.from("takeoff_list_revision_entries")
    .select("item_id, position, source_key, label, expected_unit, measurement_basis, qualifiers, sections, synonyms, origin, reference_quantity",
      { count: "exact" })
    .eq("revision_id", input.revisionId).eq("tenant_id", input.tenantId).eq("project_id", input.projectId)
    .order("position").range(from, to) as never);
  if (entries.length !== input.itemCount || entries.some((entry, index) => entry.position !== index)) {
    throw internalError("La liste des postes scellée par cette analyse est incomplète.");
  }
  return entries.map(posteFromStoredEntry);
}

/**
 * The items of a plan's manual answers (« Nouveau poste »), each read from the list revision its answer names (the
 * revision that created it, never the one the analysis sealed), in the order given. An answer whose entry cannot be read
 * is refused: the send never guesses a poste's unit or section.
 */
export async function readManualAnswerItems(client: Client, input: {
  tenantId: string; projectId: string; answerIds: readonly string[];
}): Promise<Poste[]> {
  if (input.answerIds.length === 0) return [];
  const failure = "Impossible de lire les postes ajoutés à la main sur ce plan.";
  const { data: answers, error } = await client.from("takeoff_item_answers").select("id, item_id, list_revision_id")
    .eq("tenant_id", input.tenantId).eq("project_id", input.projectId).in("id", [...input.answerIds]);
  if (error) throw mapSupabaseError(error, failure);
  // The exact (revision, item) pairs only, read revision by revision: each creation revision holds every poste added
  // before it, so crossing all revisions with all items would read far more rows than the API answers at once.
  const byRevision = new Map<string, string[]>();
  for (const answer of answers ?? []) byRevision.set(answer.list_revision_id, [...(byRevision.get(answer.list_revision_id) ?? []), answer.item_id]);
  const reads = [...byRevision].flatMap(([revisionId, itemIds]) => {
    const unique = [...new Set(itemIds)];
    return Array.from({ length: Math.ceil(unique.length / 500) }, (_, index) => ({ revisionId, itemIds: unique.slice(index * 500, index * 500 + 500) }));
  });
  const entries: Array<Record<string, unknown> & { revision_id: string; item_id: string }> = [];
  for (let start = 0; start < reads.length; start += 8) {
    const answered = await Promise.all(reads.slice(start, start + 8).map(({ revisionId, itemIds }) => client.from("takeoff_list_revision_entries")
      .select("revision_id, item_id, source_key, label, expected_unit, measurement_basis, qualifiers, sections, synonyms, origin, reference_quantity")
      .eq("tenant_id", input.tenantId).eq("project_id", input.projectId).eq("revision_id", revisionId).in("item_id", itemIds)));
    for (const { data, error: entriesError } of answered) {
      if (entriesError) throw mapSupabaseError(entriesError, failure);
      entries.push(...((data ?? []) as typeof entries));
    }
  }
  return input.answerIds.map((answerId) => {
    const answer = answers?.find(({ id }) => id.toLowerCase() === answerId.toLowerCase());
    const entry = answer && entries.find((row) => row.revision_id === answer.list_revision_id && row.item_id === answer.item_id);
    if (!entry) throw internalError(failure);
    return posteFromStoredEntry(entry as unknown as StoredItemListEntry);
  });
}

/** The reasons a row of the DPGF was left out of the list as its structure, never as a reading of its content. */
const STRUCTURAL_EXCLUSIONS = new Set(["footer", "ignored", "parameters", "header", "empty", "unreadable_designation"]);

/**
 * What a revision says it was made from: identifiers, states and row positions only, never a row's content. The
 * structure decisions applied and the rows left out (with their reason) are copied, so that the revision still says
 * why a row is not an item once the import or its mapping is gone.
 */
export function sourcesSummary(sources: ItemListSourceState): Json {
  switch (sources.kind) {
    case "dpgf": {
      const applied = sources.decisions.status === "applied" ? sources.decisions : null;
      return { kind: "dpgf", filename: sources.filename, importId: sources.importId, mappingId: sources.mappingId, sourceFormat: sources.sourceFormat,
        decisions: sources.decisions.status,
        ...(applied ? { confirmationId: applied.confirmationId, confirmedAt: applied.confirmedAt } : {}),
        structure: {
          decisions: (applied?.decisions ?? []).map(({ rowIndex, kind, level }) => ({ rowIndex, kind, level })),
          // Where each row left out is, by position only, for a reader to find it once the import is gone.
          exclusions: sources.projection.issues.flatMap(({ rowIndex, reason, sourceRowNumber, sheetRowNumber, sourcePage }) =>
            rowIndex !== null && STRUCTURAL_EXCLUSIONS.has(reason)
              ? [{ rowIndex, reason, sourceRowNumber: sourceRowNumber ?? null, sheetRowNumber: sheetRowNumber ?? null,
                sourcePage: sourcePage ?? null }]
              : []),
        } };
    }
    case "template": return { kind: "template", templateKey: sources.template.key, version: sources.template.version,
      publicationId: sources.template.publicationId, title: sources.template.definition.title };
    case "prepare": return { kind: "pending", reason: sources.reason };
    case "choose": return { kind: "pending", reason: "several_dpgf" };
  }
}

function sourceDrafts(sources: ItemListSourceState) {
  return sources.kind === "dpgf" || sources.kind === "template" ? sources.drafts : null;
}

export async function memberNames(client: Client, ids: Iterable<string>) {
  const people = [...new Set(ids)].filter(Boolean);
  const names: Record<string, string> = {};
  if (!people.length) return names;
  const { data, error } = await selectInChunks(people, ids => client.from("profiles").select("id, full_name").in("id", ids));
  if (error) throw mapSupabaseError(error, "Impossible de lire les auteurs de la liste des postes.");
  for (const profile of data ?? []) if (profile.full_name?.trim()) names[profile.id] = profile.full_name.trim();
  return names;
}

/** An item as its readers receive it: without the digests that are the server's own (an import's notes among them). */
export type ItemListViewPoste = Omit<Poste, "origin"> & {
  origin: Exclude<PosteOrigin, { kind: "dpgf" }> | Omit<DpgfPosteOrigin, "measurementNotesDigest" | "factsDigest">;
};

function forReaders(item: Poste): ItemListViewPoste {
  if (item.origin.kind !== "dpgf") return item as ItemListViewPoste;
  const { measurementNotesDigest: _notes, factsDigest: _facts, ...origin } = item.origin;
  void _notes;
  void _facts;
  return { ...item, origin };
}

/** Why a revision left rows of its DPGF out: its own facts, which remain once the import or its mapping is gone. */
export type ItemListRevisionOmissions = {
  /** The format of the import the revision was made from (its rows are worded by it, whatever the source is today). */
  sourceFormat: string | null;
  decisions: number;
  exclusions: Array<{ rowIndex: number; reason: string; sourceRowNumber: number | null; sheetRowNumber: number | null;
    sourcePage: number | null }>;
};

function positiveInteger(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function revisionOmissions(sources: Json): ItemListRevisionOmissions | null {
  const record = asRecord(sources);
  const structure = asRecord(record?.structure);
  if (record?.kind !== "dpgf" || !structure) return null;
  return {
    sourceFormat: typeof record.sourceFormat === "string" ? record.sourceFormat : null,
    decisions: Array.isArray(structure.decisions) ? structure.decisions.length : 0,
    exclusions: (Array.isArray(structure.exclusions) ? structure.exclusions : []).flatMap((entry) => {
      const exclusion = asRecord(entry);
      return exclusion && typeof exclusion.rowIndex === "number" && typeof exclusion.reason === "string"
        ? [{ rowIndex: exclusion.rowIndex, reason: exclusion.reason, sourceRowNumber: positiveInteger(exclusion.sourceRowNumber),
          sheetRowNumber: positiveInteger(exclusion.sheetRowNumber), sourcePage: positiveInteger(exclusion.sourcePage) }]
        : [];
    }),
  };
}

/** The proof copied to the affaire, without a reference to the member's private template. */
type AppliedTemplate = { kind: "personal" | "company"; title: string; version: number };

function appliedTemplate(sources: Json | undefined): AppliedTemplate | null {
  const source = asRecord(sources);
  if (source?.kind !== "template" || (source.templateScope !== "personal" && source.templateScope !== "company")) return null;
  const version = positiveInteger(source.version);
  return typeof source.title === "string" && version !== null ? { kind: source.templateScope, title: source.title, version } : null;
}

function proposalDrafts(sources: ItemListSourceState, stored: StoredItemList | null) {
  const recorded = stored?.row.sources;
  // A validated plan list or explicit template application stays put unless a usable DPGF offers a revision.
  if (!hasUsableDpgf(sources) && (asRecord(recorded)?.kind === "dossier" || asRecord(recorded)?.kind === "manual" || appliedTemplate(recorded))) return null;
  return sourceDrafts(sources);
}

export type ItemListProposalView = {
  cause: "initial" | "proposal";
  basedOnRevision: number;
  digest: string;
  items: ItemListViewPoste[];
  added: ItemListViewPoste[];
  removed: ItemListViewPoste[];
  changes: Array<{ previous: ItemListViewPoste; current: ItemListViewPoste; moved: boolean; measurementChanged: boolean;
    referenceChanged: boolean; targetChanged: boolean;
    /** The notes of the DPGF row changed: their digests differ (neither digest nor text is sent to readers). */
    notesChanged: boolean }>;
  continuities: Array<{ previousItemId: string; nextItemId: string; ambiguous: boolean }>;
};

type ProjectionView = Pick<DpgfPosteProjection, "counts" | "issues">;

export type AffaireItemListView = {
  originLine?: string | null;
  projectId: string;
  canProposeFromPlans: boolean;
  fallbackConfirmed: boolean;
  canWrite: boolean;
  /** Only loaded for the affaire's chooser. Personal choices are read under the operator's own session. */
  templateOptions?: Array<{ source: ItemListTemplateChoice; title: string }> | null;
  templateOptionsUnavailable?: ItemListTemplateChoice["kind"][];
  current: (Omit<StoredItemListRevisionRow, "sources" | "intent_key"> & { items: ItemListViewPoste[];
    omissions: ItemListRevisionOmissions | null; templateApplication: AppliedTemplate | null;
    personalTemplate: Omit<AppliedTemplate, "kind"> | null }) | null;
  history: Array<Omit<StoredItemListRevisionRow, "sources" | "content_sha256" | "intent_key">
    & { omissions: ItemListRevisionOmissions | null; templateApplication: AppliedTemplate | null;
      personalTemplate: Omit<AppliedTemplate, "kind"> | null }>;
  continuities: StoredItemList["continuities"];
  // The projection's counts and row reasons only: its items are the proposal's, sent without the server's digests.
  sources: Extract<ItemListSourceState, { kind: "choose" }>
    | (Omit<Extract<ItemListSourceState, { kind: "prepare" }>, "projection"> & { projection: ProjectionView | null })
    | (Omit<Extract<ItemListSourceState, { kind: "dpgf" }>, "drafts" | "projection"> & { projection: ProjectionView })
    | { kind: "template"; template: { key: string; version: number; publicationId: string | null; publishedAt: string | null;
      publishedBy: string | null; title: string } };
  proposal: ItemListProposalView | null;
  names: Record<string, string>;
};

/** Describe the source of the stored list even when today's proposed source is different. */
async function itemListOriginLine(service: Client, scope: PosteListScope, sources: Json,
  template: { title?: string; count: number }, noDpgf?: boolean) {
  const source = asRecord(sources);
  if (source?.kind === "dpgf") {
    if (typeof source.filename === "string") return `Liste issue du DPGF ${source.filename}.`;
    const file = await service.from("dpgf_imports").select("filename").eq("tenant_id", scope.tenantId)
      .eq("project_id", scope.projectId).eq("id", String(source.importId)).maybeSingle();
    if (file.error) throw mapSupabaseError(file.error, "Impossible de lire la source DPGF.");
    return file.data ? `Liste issue du DPGF ${file.data.filename}.` : "Liste issue d’un DPGF retiré du dossier.";
  }
  if (source?.kind === "dossier") return "Liste issue des plans de l’affaire, validée avant mesure.";
  if (source?.kind !== "template") return null;
  const applied = appliedTemplate(sources);
  if (applied) {
    const name = applied.kind === "personal" ? "Gabarit personnel" : "Gabarit d’entreprise";
    return `${name} appliqué · ${applied.title} · version ${applied.version}.`;
  }
  if (source.fallback === true) return `Gabarit de repli validé · ${source.title ?? template.title} · version ${source.version}.`;
  if (noDpgf === undefined) {
    const [imports, docs] = await Promise.all([
      service.from("dpgf_imports").select("id").eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId).limit(1),
      service.from("affaire_intake_documents").select("id").eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId)
        .eq("document_kind","dpgf").eq("classification_status","classified").eq("upload_status","uploaded")
        .is("deleted_at",null).is("deletion_token",null).limit(1),
    ]);
    if (imports.error || docs.error) throw mapSupabaseError((imports.error ?? docs.error)!, "Impossible de lire la source des postes.");
    noDpgf = !imports.data.length && !docs.data.length;
  }
  const title = source.title ?? template.title ?? source.templateKey;
  return `${noDpgf ? "Aucun DPGF dans le dossier : liste" : "Liste"} issue du gabarit ${title}, version ${source.version} (${template.count} poste${template.count === 1 ? "" : "s"}).`;
}

/** A revision as its readers see it: never its sources' identifiers, but the rows it left out and why. */
function revisionView(row: StoredItemListRevisionRow) {
  const templateApplication = appliedTemplate(row.sources);
  return { id: row.id, revision: row.revision, cause: row.cause, item_count: row.item_count, created_by: row.created_by,
    created_at: row.created_at, omissions: revisionOmissions(row.sources), templateApplication,
    personalTemplate: templateApplication?.kind === "personal" ? { title: templateApplication.title, version: templateApplication.version } : null };
}

function proposalView(proposal: ReturnType<typeof proposeItemListRevision>, basedOnRevision: number): ItemListProposalView {
  return {
    cause: proposal.cause, basedOnRevision, digest: proposal.candidate.digest, items: proposal.candidate.items.map(forReaders),
    added: proposal.comparison.added.map(forReaders), removed: proposal.comparison.removed.map(forReaders),
    changes: proposal.comparison.changes.filter((change) => change.moved || change.measurementChanged || change.referenceChanged
      || change.targetChanged).map(({ previous, current, moved, measurementChanged, referenceChanged, targetChanged }) =>
      ({ previous: forReaders(previous), current: forReaders(current), moved, measurementChanged, referenceChanged,
        targetChanged, notesChanged: previous.origin.kind === "dpgf" && current.origin.kind === "dpgf"
          && previous.origin.measurementNotesDigest !== current.origin.measurementNotesDigest })),
    continuities: proposal.comparison.continuities,
  };
}

async function loadItemListTemplateOptions(context: AuthenticatedTenantContext, service: Client, sources: ItemListSourceState) {
  const [company, personal] = await Promise.allSettled([
    sources.kind === "template" ? sources.template : readPublishedItemTemplate(service, context.tenantId, "plomberie"),
    listPersonalItemTemplates(context),
  ]);
  const options: NonNullable<AffaireItemListView["templateOptions"]> = [];
  const unavailable: ItemListTemplateChoice["kind"][] = [];
  if (company.status === "fulfilled") {
    const { key, version, definition } = company.value;
    options.push({ source: { kind: "company", template_key: key, template_revision: version }, title: definition.title });
  } else {
    unavailable.push("company");
  }
  if (personal.status === "fulfilled") {
    for (const { id, revision, title } of personal.value) {
      options.push({ source: { kind: "personal", template_id: id, template_revision: revision }, title });
    }
  } else {
    unavailable.push("personal");
  }
  return {
    templateOptions: options.length > 0 ? options : null,
    ...(unavailable.length > 0 && { templateOptionsUnavailable: unavailable }),
  };
}

/**
 * The list of an affaire for any of its readers: the stored revision, its history and the decisions about its sources
 * (the import and its confirmation, the template version, the continuities an operator accepted), and the revision
 * the sources propose now, never applied on its own.
 */
export async function loadAffaireItemList(projectId: string, { includePersonalTemplates = false } = {}): Promise<AffaireItemListView> {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const scope = { tenantId: context.tenantId, projectId: project.id };
  const service = createServiceRoleClient();
  const [sources, stored, mayWrite] = await Promise.all([
    resolveItemListSources(scope, service),
    readStoredItemList(context.supabase as unknown as Client, scope),
    service.rpc("takeoff_item_list_may_write", { p_tenant_id: scope.tenantId, p_project_id: scope.projectId,
      p_actor: context.userId }),
  ]);
  if (mayWrite.error) throw mapSupabaseError(mayWrite.error, "Impossible de vérifier les droits sur la liste des postes.");
  const drafts = proposalDrafts(sources, stored);
  const proposal = drafts ? proposeItemListRevision({ scope, current: stored?.revision ?? null, sourceDrafts: drafts,
    registeredKeys: stored?.registeredKeys }) : null;
  const authors = [
    ...(stored?.history.map(({ created_by }) => created_by) ?? []),
    ...(stored?.continuities.map(({ accepted_by }) => accepted_by) ?? []),
    ...(stored?.revision.items.flatMap(({ origin }) => origin.kind === "manual" ? [origin.addedBy] : []) ?? []),
    ...(sources.kind === "template" && sources.template.publishedBy ? [sources.template.publishedBy] : []),
  ];
  const view: AffaireItemListView["sources"] = sources.kind === "dpgf"
    ? { kind: "dpgf", importId: sources.importId, mappingId: sources.mappingId, filename: sources.filename,
      sourceFormat: sources.sourceFormat, decisions: sources.decisions,
      projection: { counts: sources.projection.counts, issues: sources.projection.issues } }
    : sources.kind === "template"
      ? { kind: "template", template: { key: sources.template.key, version: sources.template.version,
        publicationId: sources.template.publicationId, publishedAt: sources.template.publishedAt,
        publishedBy: sources.template.publishedBy, title: sources.template.definition.title } }
      : sources.kind === "prepare"
        ? { ...sources, projection: sources.projection
          ? { counts: sources.projection.counts, issues: sources.projection.issues } : null }
        : sources;
  const template = stored?.revision.items.filter(item => item.origin.kind === "template");
  const canWrite = mayWrite.data === true;
  const canProposeFromPlans = !hasUsableDpgf(sources);
  const [originLine, names, templateOptions] = await Promise.all([
    stored ? itemListOriginLine(service, scope, stored.row.sources,
      { title: template?.[0]?.sections[0]?.title, count: template?.length ?? 0 }, sources.kind === "template") : null,
    memberNames(context.supabase as unknown as Client, authors),
    includePersonalTemplates && canWrite && canProposeFromPlans ? loadItemListTemplateOptions(context, service, sources) : undefined,
  ]);
  return {
    projectId: project.id,
    canProposeFromPlans,
    fallbackConfirmed: asRecord(stored?.row.sources)?.fallback === true,
    originLine,
    canWrite,
    ...templateOptions,
    current: stored ? { ...revisionView(stored.row), content_sha256: stored.row.content_sha256,
      items: stored.revision.items.map(forReaders) } : null,
    history: stored?.history.map(revisionView) ?? [],
    continuities: stored?.continuities ?? [],
    sources: view,
    proposal: proposal?.changed ? proposalView(proposal, stored?.row.revision ?? 0) : null,
    names,
  };
}

/** The table of items and its finds only need the revision, section choices and source, without definitions or history. */
export async function readItemListOverview(member: Client, service: Client, scope: PosteListScope) {
  const head = await member.from("takeoff_list_revisions").select("id,revision,item_count,sources")
    .eq("tenant_id",scope.tenantId).eq("project_id",scope.projectId).order("revision",{ascending: false}).limit(1).maybeSingle();
  if (head.error) throw mapSupabaseError(head.error, "Impossible de lire la liste des postes.");
  const latest = head.data;
  const entries = latest ? await readOrdered<{item_id: string; sections: Json; origin_kind: string}>((from,to) =>
    member.from("takeoff_list_revision_entries").select("item_id,sections,origin_kind",{count:"exact"})
      .eq("revision_id",latest.id).order("position").range(from,to)) : [];
  const sections = new Map<string,{itemId: string; name: string}>();
  let title: string | undefined;
  let count = 0;
  for (const item of entries) {
    const path = Array.isArray(item.sections) ? item.sections.map(asRecord) : [];
    if (item.origin_kind === "template") {
      count++;
      if (!title && typeof path[0]?.title === "string") title = path[0].title;
    }
    if (path.length) sections.set(JSON.stringify(path.map(s => s?.id)),
      { itemId: item.item_id, name: path.map(s => s?.title).join(" › ") });
  }
  return { projectId: scope.projectId, revisionId: latest?.id ?? null, revision: latest?.revision ?? null, itemCount: latest?.item_count ?? null,
    sections: [...sections.values()], originLine: latest ? await itemListOriginLine(service,scope,latest.sources,{title,count}) : null };
}

/** The refusals of the list's write function, by their own code: a fixed French answer, never the database's text. */
export function listWriteFailure(error: { message?: string }): never {
  const message = error.message ?? "";
  if (message.includes("TAKEOFF_ITEM_LIST_INTENT_CONFLICT")) intentConflict();
  if (message.includes("TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND")) {
    throw notFound("Gabarit personnel introuvable.", undefined, "TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND");
  }
  if (message.includes("TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE") || message.includes("TAKEOFF_ITEM_TEMPLATE_STALE")) {
    throw conflict("Le gabarit a changé. Générez un nouvel aperçu.", undefined, "TAKEOFF_ITEM_LIST_TEMPLATE_REVIEW_STALE");
  }
  if (message.includes("TAKEOFF_ITEM_LIST_DPGF_CHANGED")) {
    throw conflict("La DPGF de l’affaire a changé. Rechargez la liste avant d’appliquer un gabarit.", undefined,
      "TAKEOFF_ITEM_LIST_DPGF_CHANGED");
  }
  if (message.includes("TAKEOFF_ITEM_LIST_FORBIDDEN")) {
    throw forbidden("Seuls un administrateur de l’entreprise ou l’ingénieur propriétaire de l’affaire modifient sa liste de postes.");
  }
  if (message.includes("TAKEOFF_ITEM_LIST_STALE") || message.includes("TAKEOFF_ITEM_LIST_IDENTITY_CONFLICT")) {
    throw conflict("La liste des postes a changé depuis votre lecture : rechargez-la.", undefined, "TAKEOFF_ITEM_LIST_STALE");
  }
  if (message.includes("TAKEOFF_ITEM_LIST_INVALID")) {
    throw unprocessableEntity("Ce poste n’est pas valide : vérifiez sa désignation et son unité.", undefined,
      "TAKEOFF_ITEM_LIST_INVALID");
  }
  throw internalError("Impossible d’enregistrer la liste des postes.");
}

type TemplateApplication =
  | { kind: "personal"; id: string; version: number }
  | { kind: "company"; key: ItemTemplateKey; version: number; publicationId: string | null };

type RecordInput = {
  scope: PosteListScope; actor: string; expectedRevision: number; intentKey: string;
  /** The server's digest of the gesture as the member asked it: the same key with another gesture is refused. */
  gestureSha256: string;
  cause: "initial" | "proposal" | "item_added"; sources: Json; revision: Pick<PosteRevision, "items">;
  continuities?: Array<{ sourceKey: string; itemId: string }>;
  templateApplication?: TemplateApplication & { dpgfGeneration: string };
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The digest of a whole gesture: what it read, what it chose and what it adds (selection, section, definition). */
export function itemListGestureDigest(gesture: Record<string, unknown>) {
  return createHash("sha256").update(`takeoff-item-list-gesture-v1:${canonicalJson(gesture)}`).digest("hex");
}

function acceptanceGesture(input: { expectedRevision: number; proposalDigest: string; continuities: ItemListContinuity[] }) {
  return itemListGestureDigest({ kind: "accept", expectedRevision: input.expectedRevision, proposalDigest: input.proposalDigest,
    continuities: input.continuities.map(({ previousItemId, nextItemId }) => [previousItemId, nextItemId]).sort() });
}

function additionGesture(input: ItemListAdditionInput) {
  return itemListGestureDigest({ kind: "add", ...(input.withoutTemplate && { withoutTemplate: true }), expectedRevision: input.expectedRevision, label: input.label.trim(),
    expectedUnit: input.expectedUnit, measurementBasis: input.measurementBasis, qualifiers: input.qualifiers,
    sectionOfItemId: input.sectionOfItemId });
}

/** One recorded revision (the database checks the right, the expected revision and the identity rule under its lock). */
export async function recordItemListRevision(service: Client, input: RecordInput) {
  if (input.revision.items.length > ITEM_LIST_LIMITS.items) {
    throw unprocessableEntity("La liste dépasse 10 000 postes : elle ne peut pas être enregistrée.", undefined,
      "TAKEOFF_ITEM_LIST_INVALID");
  }
  // The table's own bounds, named before the database refuses them as a whole.
  const oversized = input.revision.items.find((item) => item.label.length > ITEM_LIST_LIMITS.label
    || Buffer.byteLength(JSON.stringify(item.origin), "utf8") > ITEM_LIST_LIMITS.originBytes);
  if (oversized) {
    throw unprocessableEntity(`Le poste « ${oversized.label.slice(0, 80)}${oversized.label.length > 80 ? "…" : ""} » dépasse la `
      + "taille d’une ligne de la liste (désignation ou notes de la DPGF trop longues) : raccourcissez-la dans la DPGF.",
    undefined, "TAKEOFF_ITEM_LIST_INVALID");
  }
  const args = {
    p_tenant_id: input.scope.tenantId, p_project_id: input.scope.projectId, p_actor: input.actor,
    p_expected_revision: input.expectedRevision, p_intent_key: input.intentKey, p_gesture_sha256: input.gestureSha256,
    p_cause: input.cause, p_sources: input.sources,
    p_entries: itemListEntries(input.revision, input.continuities) as unknown as Json,
    p_continuities: (input.continuities ?? []).map(({ sourceKey, itemId }) => ({ source_key: sourceKey, item_id: itemId })),
  };
  const template = input.templateApplication;
  const { data, error } = template?.kind === "personal"
    ? await service.rpc("record_takeoff_personal_template_list_revision", {
      ...args, p_template_id: template.id, p_template_revision: template.version, p_dpgf_generation: template.dpgfGeneration,
    })
    : template?.kind === "company"
      ? await service.rpc("record_takeoff_company_template_list_revision", {
        ...args, p_template_key: template.key, p_template_version: template.version, p_dpgf_generation: template.dpgfGeneration,
        ...(template.publicationId && { p_template_publication_id: template.publicationId }),
      })
      : await service.rpc("record_takeoff_list_revision", args);
  if (error) listWriteFailure(error);
  const [recorded] = (data ?? []) as Array<{ revision_id: string; revision: number; content_sha256: string; replayed: boolean }>;
  if (!recorded) throw internalError("Impossible d’enregistrer la liste des postes.");
  return { revisionId: recorded.revision_id, revision: recorded.revision, contentSha256: recorded.content_sha256,
    replayed: recorded.replayed };
}

type Recorded = { revisionId: string; revision: number; contentSha256: string; replayed: boolean };

/** The revision a gesture's key recorded: its receipt when the gesture is the same, a conflict when it is another. */
export async function recordedByIntent(client: Client, scope: PosteListScope, intentKey: string, gestureSha256: string) {
  const { data, error } = await client.from("takeoff_list_revisions").select("id, revision, content_sha256, gesture_sha256")
    .eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId).eq("intent_key", intentKey).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire la liste des postes.");
  if (!data) return null;
  if (data.gesture_sha256 !== gestureSha256) intentConflict();
  return replay(data);
}

const replay = (row: { id: string; revision: number; content_sha256: string }): Recorded =>
  ({ revisionId: row.id, revision: row.revision, contentSha256: row.content_sha256, replayed: true });

/**
 * A read a gesture makes of its list, or of what it writes, that failed (the count of a paged read changed while another
 * call wrote the list, among others): this very gesture, recorded meanwhile by a concurrent call (a double click), is the
 * answer; any other failure stands as it was.
 */
export async function readOrReceipt<T>(read: () => Promise<T>, receipt: () => Promise<Recorded | null>):
  Promise<{ value: T; receipt?: never } | { receipt: Recorded; value?: never }> {
  try {
    return { value: await read() };
  } catch (error) {
    const recorded = await receipt();
    if (recorded) return { receipt: recorded };
    throw error;
  }
}

function intentConflict(): never {
  throw conflict("Cette action a déjà été enregistrée avec un autre contenu : rechargez la liste des postes.", undefined,
    "TAKEOFF_ITEM_LIST_INTENT_CONFLICT");
}

/** The right to write, the database's rule, read before anything a gesture could learn or replay. */
export async function requireListWriter(service: Client, scope: PosteListScope, actor: string) {
  const { data, error } = await service.rpc("takeoff_item_list_may_write", { p_tenant_id: scope.tenantId,
    p_project_id: scope.projectId, p_actor: actor });
  if (error) throw mapSupabaseError(error, "Impossible de vérifier les droits sur la liste des postes.");
  if (data !== true) listWriteFailure({ message: "TAKEOFF_ITEM_LIST_FORBIDDEN" });
}

/** A stable key derived from a gesture's key, for the first list it records before its own change. */
export function derivedIntent(intentKey: string, purpose: string) {
  const hex = createHash("sha256").update(`takeoff-item-list:${purpose}:${intentKey}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The first list of an affaire; another gesture that recorded one meanwhile wins, and its list is read. */
async function recordFirstList(service: Client, scope: PosteListScope, input: {
  actor: string; intentKey: string; sources: Json; revision: Pick<PosteRevision, "items">;
}): Promise<StoredItemList> {
  try {
    // The gesture of a first list is the list itself: a concurrent one from other sources is read, never replaced.
    await recordItemListRevision(service, { scope, actor: input.actor, expectedRevision: 0, intentKey: input.intentKey,
      gestureSha256: itemListGestureDigest({ kind: "initial", items: itemListEntries(input.revision) }),
      cause: "initial", sources: input.sources, revision: input.revision });
  } catch (error) {
    if (!(error instanceof ApiError)
      || (error.code !== "TAKEOFF_ITEM_LIST_STALE" && error.code !== "TAKEOFF_ITEM_LIST_INTENT_CONFLICT")) throw error;
  }
  const stored = await readStoredItemList(service, scope);
  if (!stored) throw internalError("Impossible d’enregistrer la liste des postes.");
  return stored;
}

/**
 * Accept the revision the sources propose, as the operator saw it (its digest, on the revision it read), with the
 * continuities they confirmed. The server recomputes it: a source changed since gives a conflict, nothing is written.
 */
export async function acceptItemListProposal(projectId: string, input: {
  expectedRevision: number; proposalDigest: string; intentKey: string; continuities: ItemListContinuity[];
}) {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const scope = { tenantId: context.tenantId, projectId: project.id };
  const service = createServiceRoleClient();
  await requireListWriter(service, scope, context.userId);
  // The same gesture again (a lost answer, a double click): the revision it recorded, if it is that acceptance with
  // the same proposal and the same continuities chosen.
  const gestureSha256 = acceptanceGesture(input);
  const earlier = await recordedByIntent(service, scope, input.intentKey, gestureSha256);
  if (earlier) return earlier;
  const read = await readOrReceipt(() => Promise.all([resolveItemListSources(scope, service), readStoredItemList(service, scope)]),
    () => recordedByIntent(service, scope, input.intentKey, gestureSha256));
  if (read.receipt) return read.receipt;
  const [sources, stored] = read.value;
  const drafts = proposalDrafts(sources, stored);
  const current = stored?.revision ?? null;
  if ((stored?.row.revision ?? 0) !== input.expectedRevision || !drafts) {
    // The list moved since the gesture's receipt was looked for: this very gesture, recorded meanwhile by a concurrent
    // call (a double click), is the answer; any other change is a conflict.
    const concurrent = await recordedByIntent(service, scope, input.intentKey, gestureSha256);
    if (concurrent) return concurrent;
    throw conflict("La liste des postes a changé depuis votre lecture : rechargez-la.", undefined, "TAKEOFF_ITEM_LIST_STALE");
  }
  const proposal = proposeItemListRevision({ scope, current, sourceDrafts: drafts, registeredKeys: stored?.registeredKeys });
  if (!proposal.changed || proposal.candidate.digest !== input.proposalDigest) {
    throw conflict("La révision proposée a changé depuis votre lecture : rechargez la liste.", undefined, "TAKEOFF_ITEM_LIST_STALE");
  }
  let accepted;
  try {
    accepted = proposeItemListRevision({ scope, current, sourceDrafts: drafts, continuities: input.continuities,
      registeredKeys: stored?.registeredKeys });
  } catch {
    throw conflict("Un rapprochement de postes n’est plus proposé : rechargez la liste.", undefined, "TAKEOFF_ITEM_LIST_STALE");
  }
  return recordItemListRevision(service, {
    scope, actor: context.userId, expectedRevision: input.expectedRevision, intentKey: input.intentKey, gestureSha256,
    cause: accepted.cause, sources: sourcesSummary(sources), revision: accepted.candidate, continuities: accepted.continuities,
  });
}

export type ItemListAdditionInput = {
  withoutTemplate?: boolean;
  expectedRevision: number;
  intentKey: string;
  label: string;
  expectedUnit: string | null;
  measurementBasis: string | null;
  qualifiers: PosteQualifiers;
  /** An item of the list whose section the new item joins; none for « Postes ajoutés ». */
  sectionOfItemId: string | null;
};

/**
 * Add an item by hand, at any date: before an analysis, during it or after a first sending. Its author is the member
 * of the session; no quantity or price is asked. A double click replays the same gesture. Without a stored list yet,
 * the first list the sources give is recorded first (an affaire's first list is its instantiation, never a revision
 * applied in its place).
 */
export async function addItemListPoste(projectId: string, input: ItemListAdditionInput) {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const scope = { tenantId: context.tenantId, projectId: project.id };
  const service = createServiceRoleClient();
  await requireListWriter(service, scope, context.userId);
  // The same gesture: the same definition in the same section on the revision it read; another one is a conflict.
  const gestureSha256 = additionGesture(input);
  const replayedAddition = () => recordedByIntent(service, scope, input.intentKey, gestureSha256);
  const earlier = await replayedAddition();
  if (earlier) return earlier;
  const read = await readOrReceipt(() => readStoredItemList(service, scope), replayedAddition);
  if (read.receipt) return read.receipt;
  let stored = read.value;
  // A first list this same gesture recorded (a double click on an affaire without a list) is its own, not a change.
  const ownFirst = input.expectedRevision === 0 && stored?.history.some(({ intent_key }) =>
    intent_key === derivedIntent(input.intentKey, "initial"));
  if ((stored?.row.revision ?? 0) !== input.expectedRevision && !ownFirst) {
    // The list moved since the receipt was looked for: this very gesture, recorded meanwhile by a concurrent call (a
    // double click), is the answer; any other change is a conflict.
    const concurrent = await replayedAddition();
    if (concurrent) return concurrent;
    throw conflict("La liste des postes a changé depuis votre lecture : rechargez-la.", undefined, "TAKEOFF_ITEM_LIST_STALE");
  }
  if (!stored) {
    const sources = await resolveItemListSources(scope, service);
    // The list form extends its visible template. The standalone review adds only the requested item.
    const manual = sources.kind === "template" && input.withoutTemplate;
    const first = proposeItemListRevision({ scope, current: null, sourceDrafts: manual ? [] : sourceDrafts(sources) ?? [] });
    const recorded = await readOrReceipt(() => recordFirstList(service, scope, { actor: context.userId,
      intentKey: derivedIntent(input.intentKey, "initial"),
      sources: manual ? { kind: "manual" } : sources.kind === "template"
        ? { ...asRecord(sourcesSummary(sources)), fallback: false } as Json : sourcesSummary(sources),
      revision: first.candidate }),
    replayedAddition);
    if (recorded.receipt) return recorded.receipt;
    stored = recorded.value;
  }
  const section = input.sectionOfItemId
    ? stored.revision.items.find(({ id }) => id === input.sectionOfItemId)?.sections ?? null : null;
  if (input.sectionOfItemId && !section) {
    throw conflict("La section choisie n’est plus dans la liste : rechargez-la.", undefined, "TAKEOFF_ITEM_LIST_STALE");
  }
  try {
    // Built here, inside the recovery: the list read may already hold this gesture's item, recorded by a concurrent call
    // (a double click) after this one looked for its receipt; its origin is then refused as a second definition.
    const next = withAddedItem(stored.revision, {
      intentId: input.intentKey, addedBy: context.userId, addedAt: new Date().toISOString(), label: input.label,
      expectedUnit: input.expectedUnit, measurementBasis: input.measurementBasis, qualifiers: input.qualifiers,
      sectionPath: section,
    });
    return await recordItemListRevision(service, {
      scope, actor: context.userId, expectedRevision: stored.row.revision, intentKey: input.intentKey, gestureSha256,
      cause: "item_added",
      sources: stored.row.sources, revision: next,
    });
  } catch (error) {
    // The same gesture recorded by a concurrent call (a double click): its revision is the answer.
    const concurrent = await replayedAddition();
    if (concurrent) return concurrent;
    throw error;
  }
}

type PlanScopeDigests = ReadonlyMap<string, string | undefined>;

function approvedDossierPlans(source: Record<string, unknown>, sources: readonly TakeoffPreparationSource[],
  limitToApproved: boolean, scopeDigests?: PlanScopeDigests) {
  const active = sources.filter(({ kind, active }) => kind === "plan" && active);
  const approved = Array.isArray(source.plans) ? source.plans.map(asRecord) : [];
  const covered = active.filter((plan) => approved.some((entry) => {
    if (entry?.id !== plan.document_id || entry.sha256 !== plan.content_hash || plan.plan_set_id !== source.planSetId) return false;
    // Earlier revisions approved pages only. A new approval also binds the contour, instruction and reading role.
    if (entry.scopeDigest !== undefined && entry.scopeDigest !== scopeDigests?.get(plan.document_id)) return false;
    const pages = Array.isArray(entry.pages) ? entry.pages : [];
    return plan.pages.length ? plan.pages.every((page) => pages.includes(page)) : entry.allPages === true;
  }));
  return covered.length > 0 && (limitToApproved || covered.length === active.length) ? covered.map(({ document_id }) => document_id) : null;
}

/** Additive copies retain the approval of the source revision they enrich. */
async function inheritedDossierApproval(service: Client, scope: PosteListScope, history: readonly StoredItemListRevisionRow[]) {
  const firstSource = history.find(({ sources }) => !appliedTemplate(sources));
  if (firstSource) {
    const source = asRecord(firstSource.sources);
    return source?.kind === "dossier" ? source : null;
  }
  const oldest = history.at(-1)?.revision ?? 1;
  if (oldest === 1) return null;
  // The reader loads only the last 20 revisions. Look before that window
  // when every revision in it only enriched the previous approval.
  const { data, error } = await service.from("takeoff_list_revisions").select("sources")
    .eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId)
    .lte("revision", oldest - 1).is("sources->>templateScope", null)
    .order("revision", { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de relire les plans approuvés pour cette liste.");
  const source = asRecord(data?.sources);
  return source?.kind === "dossier" ? source : null;
}

/** Gives each plan without a hash the one its launch's sealing would read (the plans unchanged otherwise). */
export type SealablePlanHasher = (plans: readonly TakeoffPreparationSource[]) => Promise<readonly TakeoffPreparationSource[]>;

/**
 * The list sealed at admission. A plan-derived list covers the approved plan pages and file versions. `readOnly`: only
 * says whether a launch would find one (the preparation's « Postes à mesurer »): a first list a usable DPGF would give
 * is not recorded, it answers `fromDpgf` instead.
 */
export async function resolveSealableItemList(service: Client, input: {
  tenantId: string; projectId: string; payerId: string; plans: readonly TakeoffPreparationSource[];
  limitToApprovedPlans?: boolean; readOnly?: boolean; scopeDigests?: PlanScopeDigests; expectedFirstDigest?: string;
  /**
   * The plans with the hashes their launch's sealing reads, for plans the caller holds without one (a preparation not
   * launched yet): called only when an approval from the plans is compared. A launch passes its sealed plans instead.
   */
  hashPlans?: SealablePlanHasher;
}) {
  const scope = { tenantId: input.tenantId, projectId: input.projectId };
  const blocked = { blocked: "ITEM_LIST_TO_PREPARE" as const, order: null };
  let stored = await readStoredItemList(service, scope);
  let recordedSource = asRecord(stored?.row.sources);
  if (!stored) {
    const sources = await resolveItemListSources(scope, service);
    if (sources.kind !== "dpgf" || !hasUsableDpgf(sources)) return blocked;
    if (input.readOnly) return { fromDpgf: true as const, order: null };
    const first = proposeItemListRevision({ scope, current: null, sourceDrafts: sources.drafts });
    if (input.expectedFirstDigest && input.expectedFirstDigest !== first.candidate.digest) return blocked;
    stored = await recordFirstList(service, scope, { actor: input.payerId,
      intentKey: derivedIntent(input.projectId, "sealed-initial"), sources: sourcesSummary(sources), revision: first.candidate });
    recordedSource = asRecord(stored.row.sources);
  }
  // Another session may have won the creation race. Check the persisted facts as well.
  if (input.expectedFirstDigest && (stored.row.revision !== 1 || stored.revision.digest !== input.expectedFirstDigest)) return blocked;
  let approvedPlanIds: string[] | null = null;
  let dpgfGeneration: string | null = null;
  const explicitCopy = appliedTemplate(stored.row.sources);
  const dossierApproval = recordedSource?.kind === "dossier" ? recordedSource
    : explicitCopy ? await inheritedDossierApproval(service, scope, stored.history) : null;
  if (dossierApproval) {
    const unhashed = input.plans.some(({ kind, active, content_hash }) => kind === "plan" && active && !content_hash);
    const plans = unhashed && input.hashPlans ? await input.hashPlans(input.plans) : input.plans;
    approvedPlanIds = approvedDossierPlans(dossierApproval, plans, input.limitToApprovedPlans === true, input.scopeDigests);
    if (!approvedPlanIds) return blocked;
  }
  if (recordedSource?.fallback === false) return blocked;
  if (recordedSource?.kind === "template") {
    dpgfGeneration = await readItemListDpgfGeneration(scope, service);
    const source = await resolveDpgfItemListSource(scope, service);
    if (hasUsableDpgf(source) || (!explicitCopy && recordedSource.fallback !== true
      && (source?.kind === "prepare" || source?.kind === "choose"))) return blocked;
  } else if (!dossierApproval && recordedSource?.fallback !== true) {
    const sources = await resolveItemListSources(scope, service);
    if (sources.kind === "prepare" || sources.kind === "choose" || recordedSource?.kind === "manual") return blocked;
  }
  return {
    order: {
      kind: "item_list" as const, version: 2 as const,
      ...(dpgfGeneration && { dpgf_generation: dpgfGeneration }),
      list: { revision_id: stored.row.id, revision: stored.row.revision, content_sha256: stored.row.content_sha256,
        item_count: stored.row.item_count },
    },
    /** The revision's items in its order: what the admission's bounds count. */
    items: stored.revision.items,
    ...(input.limitToApprovedPlans && approvedPlanIds && { approvedPlanIds }),
  };
}

/** Whether a launch of these plans would find a list to seal, by the very rule of the seal, without recording anything. */
export async function isItemListSealable(service: Client, input: {
  tenantId: string; projectId: string; payerId: string; plans: readonly TakeoffPreparationSource[]; hashPlans?: SealablePlanHasher;
  scopeDigests?: PlanScopeDigests;
}) {
  const sealed = await resolveSealableItemList(service, { ...input, readOnly: true });
  return sealed.order !== null || "fromDpgf" in sealed;
}
