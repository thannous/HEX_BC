import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { executeEstimateBatch, getEstimateBatchReceipt } from "@/lib/estimates/batch";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import type { CataloguePriceSuggestion } from "@/lib/estimates/catalogue-suggestions";
import { usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";
import { computeEstimateV3LinesAlone } from "@/lib/estimates/engine-v3";
import { articleFoTypeId } from "@/lib/estimates/fo-price-origin";
import {
  priceProposalApplySchema, priceProposalPreviewSchema, type PriceProposalApplyInput, type PriceProposalApplyResult,
  type PriceProposalPreview,
} from "@/lib/estimates/price-proposal-contracts";
import {
  cataloguePriceProposals, isLineWithoutPrice, matchPreviousEstimateLines, planPriceProposalOperations, priceProposalCurrency,
  priceProposalRequestFingerprint, priceProposalUnitToken, requiresExplicitChoice,
  PRICE_PROPOSAL_MAX_CANDIDATES, PriceProposalPlanError, previousEstimateConfidence, previousLineScope, priceProposalOperation,
  rankPriceProposalCandidates, type PlannedPriceProposal, type PriceProposalCandidate, type PriceProposalOperation,
  type PriceProposalPlanErrorCode,
} from "@/lib/estimates/price-proposal-plan";
import { PRICE_REUSE_COPIED_FIELDS, planPriceReuseOperations, PriceReusePlanError, type PriceReuseRole } from "@/lib/estimates/price-reuse-plan";
import { sectionPaths } from "@/lib/estimates/section-paths";
import { listEstimateImportSources, readAllItemsForCopy } from "@/lib/estimates/section-copy-read-server";
import {
  assertDraftLockOwnedByCurrentUser, assertDraftStatus, getAuthenticatedContext, getEditorVersionAccessOrThrow,
  getVersionAccessOrThrow,
} from "@/lib/estimates/server-context";
import { readSupplierOfferConditions, type SupplierOfferConditions } from "@/lib/estimates/supplier-offer-conditions";
import { suggestEstimateCataloguePrices } from "@/lib/estimates/supplier-comparison-server";
import { buildEstimateV3Input } from "@/lib/estimates/v3-persistence";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import { resolveEstimateV3LineContext } from "@/lib/estimates/version-totals";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { ApiError, badRequest, conflict, mapSupabaseError } from "@/lib/http/api-response";
import type { Database } from "@/types/database";

// Proposer les prix d'un brouillon (TI-808, docs/metier/reprise-des-prix.md#proposer-les-prix-dun-brouillon). La
// recherche lit seulement, dans l'entreprise active : le catalogue par la recherche du menu de la ligne, et les devis
// émis que le membre peut ouvrir. Le PU proposé est celui que l'écrivain de lot v3 écrirait, par sa simulation au jeton
// du brouillon. L'application recalcule les propositions des lignes choisies et n'écrit, par ce même écrivain, que
// celles qui n'ont pas changé.

type ItemRow = Database["public"]["Tables"]["estimate_items"]["Row"];
type BatchOperations = Parameters<typeof executeEstimateBatch>[1];
type Context = Awaited<ReturnType<typeof getAuthenticatedContext>>;
type Access = Awaited<ReturnType<typeof getVersionAccessOrThrow>>;

/** Recherches catalogue simultanées : chacune fait une dizaine de lectures. */
const CATALOGUE_CONCURRENCY = 6;
/** Devis émis retenus comme sources, les plus récents d'abord. */
const PREVIOUS_ESTIMATES_MAX = 10;
/** Devis émis lus ensemble pendant le parcours de la liste. */
const PREVIOUS_ESTIMATES_WINDOW = 5;
const ISSUED_STATUSES = new Set(["sent", "accepted"]);
const OFFER_CONDITIONS_CHUNK = 150;
/** Opérations par simulation de l'écrivain, bien sous ses limites de 1 000 opérations et de 1 Mio. */
const SIMULATION_CHUNK = 400;
/** Refus tolérés dans une simulation, chacun écartant sa proposition, avant d'écarter le reste du lot. */
const SIMULATION_MAX_REFUSALS = 5;

type SourceLabel = PriceProposalPreview["sources"]["previous_estimates"][number];
type PreviousSource = { access: Access; items: ItemRow[]; label: SourceLabel };
/** A candidate with where it comes from: the issued estimate of a reused line and the PU it was sold at. */
type SourcedCandidate = PriceProposalCandidate & { originVersionId: string | null; soldPuHtCents: number | null };
/** A proposal as the line would hold it: the writer's PU and its gross HT, quantity included, before the version discount. */
type ServerProposal = PlannedPriceProposal & SourcedCandidate & { grossHtCents: number };
type Proposals = { byLine: Map<string, ServerProposal[]>; currentGross: Map<string, number>; sources: PriceProposalPreview["sources"];
  origins: Map<string, SourceLabel> };
type PreviousRead = { source: PreviousSource } | { skipped: true } | { unreadable: true };

function assertV3(access: Access) {
  if (usesPerUnitLabor(resolveEstimateEngineVersion(access.version))) return;
  throw conflict("« Proposer les prix » est disponible pour les devis au moteur de calcul 3.", undefined, "PRICE_PROPOSAL_ENGINE_UNSUPPORTED");
}

async function mapLimited<T, R>(values: readonly T[], limit: number, run: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next;
      next += 1;
      results[index] = await run(values[index]!);
    }
  }));
  return results;
}

const queryOf = (title: string) => title.trim().replace(/\s+/g, " ").toLowerCase();

async function searchCatalogue(versionId: string, lines: readonly ItemRow[]) {
  const queries = [...new Set(lines.map((line) => queryOf(line.title)).filter((query) => query.length >= 2))];
  let failures = 0;
  const results = await mapLimited(queries, CATALOGUE_CONCURRENCY, async (query) => {
    try {
      const result = await suggestEstimateCataloguePrices(versionId, query, { withReferencePrices: true });
      return [query, { suggestions: result.suggestions as CataloguePriceSuggestion[], staleDays: result.stale_price_days }] as const;
    } catch (error) {
      // A title made only of unsupported characters is refused by the search: it simply finds nothing.
      if (!(error instanceof ApiError && error.status === 400)) failures += 1;
      return [query, { suggestions: [] as CataloguePriceSuggestion[], staleDays: 0 }] as const;
    }
  });
  return { byQuery: new Map(results), searches: queries.length, failures };
}

async function readConditions(context: Context, suggestions: Iterable<CataloguePriceSuggestion>) {
  const ids = new Set<string>();
  for (const suggestion of suggestions) {
    if (suggestion.supplier_price_id) ids.add(suggestion.supplier_price_id);
    for (const alternative of suggestion.alternatives) ids.add(alternative.supplier_price_id);
  }
  const all = [...ids];
  const slices = Array.from({ length: Math.ceil(all.length / OFFER_CONDITIONS_CHUNK) }, (_, index) =>
    all.slice(index * OFFER_CONDITIONS_CHUNK, (index + 1) * OFFER_CONDITIONS_CHUNK));
  const chunks = await mapLimited(slices, CATALOGUE_CONCURRENCY, (slice) =>
    readSupplierOfferConditions(context.supabase, context.tenantId, slice));
  const conditions = new Map<string, SupplierOfferConditions>();
  for (const chunk of chunks) for (const [id, value] of chunk) conditions.set(id, value);
  return conditions;
}

async function readSupplyTypes(context: Context) {
  const { data, error } = await context.supabase.from("supply_types").select("id, code, name").eq("tenant_id", context.tenantId);
  if (error) throw mapSupabaseError(error, "Impossible de charger les familles de fourniture.");
  return data ?? [];
}

async function readRoles(context: Context, userId: string): Promise<PriceReuseRole[]> {
  const { data, error } = await context.supabase.from("labor_roles").select("id, name")
    .eq("tenant_id", context.tenantId).eq("user_id", userId);
  if (error) throw new ApiError({ status: 503, code: "PRICE_PROPOSAL_READ_UNAVAILABLE", message: "Les rôles de main-d’œuvre sont indisponibles." });
  return data ?? [];
}

/** A refusal the search expects: a version the member cannot (or can no longer) open. */
const isAccessRefusal = (error: unknown) => error instanceof ApiError && (error.status === 403 || error.status === 404);

async function readPreviousEstimate(context: Context, item: { id: string; project_name: string; version_number: number;
  status: string }, currency: string): Promise<PreviousRead> {
  try {
    const access = await getEditorVersionAccessOrThrow(context.supabase, item.id, context);
    if (!usesPerUnitLabor(resolveEstimateEngineVersion(access.version))) return { skipped: true };
    // A price in another currency is not a price of this estimate: no conversion exists.
    if (priceProposalCurrency(access.version.currency) !== currency) return { skipped: true };
    const items = await readAllItemsForCopy(context.supabase, context.tenantId, access.version);
    return { source: { access, items, label: { version_id: item.id, project_name: item.project_name,
      version_number: item.version_number, status: item.status } } };
  } catch (error) {
    return isAccessRefusal(error) ? { skipped: true } : { unreadable: true };
  }
}

/**
 * Les devis émis (envoyés ou acceptés) au moteur 3 et dans la devise du brouillon que le membre peut ouvrir, les plus
 * récents d'abord, jusqu'à en retenir 10 ou épuiser la liste. Un devis illisible pour une autre raison qu'un refus
 * d'accès est compté : la recherche est alors partielle.
 */
async function readPreviousEstimates(context: Context, target: Access) {
  const listed = await listEstimateImportSources({ exclude_version_id: target.version.id });
  const issued = listed.items.filter((item) => ISSUED_STATUSES.has(item.status));
  const currency = priceProposalCurrency(target.version.currency);
  const sources: PreviousSource[] = [];
  let unreadable = 0;
  for (let start = 0; start < issued.length && sources.length < PREVIOUS_ESTIMATES_MAX; start += PREVIOUS_ESTIMATES_WINDOW) {
    const reads = await Promise.all(issued.slice(start, start + PREVIOUS_ESTIMATES_WINDOW)
      .map((item) => readPreviousEstimate(context, item, currency)));
    for (const read of reads) {
      if (sources.length >= PREVIOUS_ESTIMATES_MAX) break;
      if ("source" in read) sources.push(read.source);
      else if ("unreadable" in read) unreadable += 1;
    }
  }
  return { sources, unreadable };
}

const priceKey = (item: ItemRow) =>
  JSON.stringify([...PRICE_REUSE_COPIED_FIELDS, "fo_provision" as const].map((field) => (typeof item[field] === "number" ? Number(item[field]) : item[field] ?? null)));

async function previousEstimateProposals(context: Context, target: Access, lines: readonly ItemRow[], sources: readonly PreviousSource[]) {
  const candidates = new Map<string, SourcedCandidate[]>();
  if (sources.length === 0 || lines.length === 0) return candidates;
  const sourceOf = new Map(sources.flatMap((source) => source.items.map((item) => [item.id, source] as const)));
  const matches = matchPreviousEstimateLines({
    lines, references: sources.flatMap((source) => source.items.filter((item) => item.item_type === "line")), priceKey: (item) => priceKey(item as ItemRow),
  });
  const owners = [...new Set([target.project.user_id, ...sources.map((source) => source.access.project.user_id)])];
  const roles = new Map(await Promise.all(owners.map(async (owner) => [owner, await readRoles(context, owner)] as const)));
  for (const line of lines) {
    for (const match of matches.get(line.id) ?? []) {
      const reference = match.reference as ItemRow;
      const source = sourceOf.get(reference.id)!;
      let data;
      try {
        // The price reuse plan: inputs copied, roles mapped by name to this owner's roles. No PU is imposed here: another
        // client's sold price is shown for comparison, the PU comes from this estimate's coefficients. Both units are
        // read as the matching read them (« Pce » is « u », « m.l. » is « ml »); the plan never writes the unit, and a
        // real difference is still refused.
        [{ data }] = planPriceReuseOperations({
          targets: [{ ...line, unit_code: priceProposalUnitToken(line.unit_code) }],
          references: [{ ...reference, unit_code: priceProposalUnitToken(reference.unit_code) }],
          selections: [{ line_id: line.id, reference_line_id: reference.id }],
          targetRoles: roles.get(target.project.user_id) ?? [], referenceRoles: roles.get(source.access.project.user_id) ?? [],
          imposedPuByReferenceId: new Map([[reference.id, null]]),
        }).operations;
      } catch (error) {
        if (error instanceof PriceReusePlanError) continue;
        throw error;
      }
      if (!data) continue;
      const list = candidates.get(line.id) ?? [];
      list.push({
        proposalId: `estimate-line:${reference.id}`, source: "previous_estimate",
        confidence: previousEstimateConfidence(match.exact, match.score, match.severalPrices),
        exact: match.exact, score: match.score,
        differences: [...match.differences, ...(match.severalPrices ? ["Plusieurs prix pour cet article dans les devis précédents."] : [])],
        designation: reference.title, supplyCostCents: (reference.unit_price_ht_cents ?? 0) > 0 ? data.unit_price_ht_cents ?? null : null,
        hoursPerUnit: reference.h_mo_per_unit === null ? null : Number(reference.h_mo_per_unit), scope: previousLineScope(reference),
        priceDate: source.access.version.updated_at, isStale: false, supplierName: null, supplierReference: null, productReference: null,
        transportMode: null, data: data as PriceProposalCandidate["data"], foOrigin: null,
        originVersionId: source.label.version_id, soldPuHtCents: reference.pu_ht_cents ?? null,
      });
      candidates.set(line.id, list);
    }
  }
  return candidates;
}

/** Brut HT de chaque ligne, par le calcul de ligne du moteur 3 de la version. */
async function computeLines(context: Context, target: Access, rows: ItemRow[]) {
  const version = target.version;
  // Same reading as the price reuse (price-reuse-sold-pu-server.ts): neither the version discount nor its footer rounding
  // changes a line's PU or gross.
  const config = {
    ...version, margin_multiplier: 1, margin_mode: "fixed" as const, discount_bp: 0, discount_amount_cents: null,
    discount_mode: "simple" as const, discount_steps: [], global_coefficient: 1, rounding_mode: "none" as const,
    rounding_step_cents: 1, contractor_role: "principal",
  };
  const lineItems = rows.map((row) => ({ ...row, parent_id: null }));
  const { laborRatesById, laborSplitEnabled } = await resolveEstimateV3LineContext({
    supabase: context.supabase, tenantId: context.tenantId, projectUserId: target.project.user_id, version: config, lineItems,
  });
  return computeEstimateV3LinesAlone(buildEstimateV3Input({ version: config, lines: lineItems, laborRatesById, laborSplitEnabled }));
}

/**
 * Le PU que l'écrivain de lot écrirait pour chaque opération, par sa propre simulation au jeton de la recherche : K FO
 * automatique, provision FO et règles d'offre comprises. Une opération qu'il refuse vaut null. Rien n'est écrit.
 */
async function writerPus(target: Access, targetItems: readonly ItemRow[], operations: readonly PriceProposalOperation[]) {
  const pus = new Map<string, number | null>();
  for (let start = 0; start < operations.length; start += SIMULATION_CHUNK) {
    let pending = operations.slice(start, start + SIMULATION_CHUNK);
    for (let refusals = 1; pending.length > 0; refusals += 1) {
      const result = await executeEstimateBatch(target.version.id, pending as BatchOperations, {
        dryRun: true, concurrencyToken: target.version.updated_at, maxOperations: pending.length, targetItems,
      });
      if ("preview" in result) {
        const after = new Map(result.preview.lines.flatMap((line) =>
          "item_id" in line ? [[line.item_id, line.after?.pu_ht_cents ?? null] as const] : []));
        for (const operation of pending) pus.set(operation.id, after.get(operation.id) ?? null);
        break;
      }
      const refused = result.results.find((entry) => entry.status === "error")?.index;
      if (refused === undefined || refused >= pending.length || refusals >= SIMULATION_MAX_REFUSALS) {
        for (const operation of pending) pus.set(operation.id, null);
        break;
      }
      pus.set(pending[refused]!.id, null);
      pending = pending.filter((_, index) => index !== refused);
    }
  }
  return pus;
}

async function buildProposals(input: { context: Context; target: Access; targetItems: ItemRow[]; lines: ItemRow[];
  catalogue: boolean; previous: boolean; only?: ReadonlyMap<string, string> }): Promise<Proposals> {
  const { context, target, lines } = input;
  const currency = priceProposalCurrency(target.version.currency);
  const [search, supplyTypes, previousRead] = await Promise.all([
    input.catalogue ? searchCatalogue(target.version.id, lines) : Promise.resolve({ byQuery: new Map(), searches: 0, failures: 0 }),
    input.catalogue ? readSupplyTypes(context) : Promise.resolve([]),
    input.previous ? readPreviousEstimates(context, target) : Promise.resolve({ sources: [], unreadable: 0 }),
  ]);
  const previousSources = previousRead.sources;
  const [conditions, previous] = await Promise.all([
    readConditions(context, [...search.byQuery.values()].flatMap((entry) => entry.suggestions)),
    previousEstimateProposals(context, target, lines, previousSources),
  ]);
  const now = Date.now();
  const raw = new Map<string, SourcedCandidate[]>(lines.map((line) => {
    const found = search.byQuery.get(queryOf(line.title));
    const catalogue = found ? cataloguePriceProposals({
      line, suggestions: found.suggestions, conditions, currency, stalePriceDays: found.staleDays, now,
      supplyTypeIdOf: (suggestion) => articleFoTypeId({ supply_type_id: suggestion.product_supply_type_id, product_type: suggestion.product_type }, supplyTypes),
    }) : [];
    const sourced = catalogue.map((candidate) => ({ ...candidate, originVersionId: null, soldPuHtCents: null }));
    const ranked = rankPriceProposalCandidates([...(previous.get(line.id) ?? []), ...sourced]).slice(0, PRICE_PROPOSAL_MAX_CANDIDATES);
    // At application, only the chosen proposal is simulated, among those the search would show now.
    return [line.id, input.only ? ranked.filter((candidate) => candidate.proposalId === input.only!.get(line.id)) : ranked];
  }));
  // The PU shown and written is the writer's: each rank of proposals goes through its simulation. A proposal it refuses
  // or cannot price is not offered.
  const writerPu = new Map<SourcedCandidate, number>();
  const ranks = Math.max(0, ...[...raw.values()].map((list) => list.length));
  for (let rank = 0; rank < ranks; rank += 1) {
    const entries = lines.flatMap((line) => {
      const candidate = raw.get(line.id)?.[rank];
      return candidate ? [{ lineId: line.id, candidate }] : [];
    });
    const pus = await writerPus(target, input.targetItems,
      entries.map(({ lineId, candidate }) => priceProposalOperation(lineId, candidate, () => randomUUID())));
    for (const { lineId, candidate } of entries) {
      const pu = pus.get(lineId) ?? null;
      if (pu !== null && Number.isSafeInteger(pu) && pu > 0) writerPu.set(candidate, pu);
    }
  }
  // Gross HT of each line as it is, and with each proposal at the writer's PU (quantity × PU, rounded half up).
  const simulated: Array<{ id: string; lineId: string; candidate: SourcedCandidate | null; pu: number }> = [];
  const rows: ItemRow[] = [];
  for (const line of lines) {
    const current = randomUUID();
    simulated.push({ id: current, lineId: line.id, candidate: null, pu: 0 });
    rows.push({ ...line, id: current });
    for (const candidate of raw.get(line.id) ?? []) {
      const pu = writerPu.get(candidate);
      if (pu === undefined) continue;
      const id = randomUUID();
      simulated.push({ id, lineId: line.id, candidate, pu });
      rows.push({ ...line, ...(candidate.data as Partial<ItemRow>), imposed_pu_ht_cents: pu, id });
    }
  }
  const computed = rows.length > 0 ? await computeLines(context, target, rows) : new Map();
  const byLine = new Map<string, ServerProposal[]>();
  const currentGross = new Map<string, number>();
  for (const entry of simulated) {
    const gross = computed.get(entry.id)?.gross_ht_cents ?? null;
    if (!entry.candidate) {
      currentGross.set(entry.lineId, gross ?? 0);
      continue;
    }
    if (gross === null) continue;
    const list = byLine.get(entry.lineId) ?? [];
    list.push({ ...entry.candidate, puHtCents: entry.pu, grossHtCents: gross });
    byLine.set(entry.lineId, list);
  }
  const origins = new Map(previousSources.map((source) => [source.label.version_id, source.label]));
  return {
    byLine, currentGross, origins,
    sources: { catalogue_searches: search.searches, catalogue_failures: search.failures,
      previous_estimates: previousSources.map((source) => source.label), unreadable_previous_estimates: previousRead.unreadable },
  };
}

/** The writer's own conditions, checked before anything is read or searched: a member who can write estimates. */
async function readTarget(versionId: string) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const target = await getVersionAccessOrThrow(context.supabase, versionId, context);
  assertV3(target);
  return { context, target };
}

const readItems = (context: Context, target: Access) => readAllItemsForCopy(context.supabase, context.tenantId, target.version);

export async function previewPriceProposals(versionId: string): Promise<PriceProposalPreview> {
  const { context, target } = await readTarget(versionId);
  assertDraftStatus(target.version.status);
  // The search runs the writer's simulation: only the page that holds the draft's lease may run it.
  await assertDraftLockOwnedByCurrentUser({ supabase: context.supabase, tenantId: context.tenantId, versionId: target.version.id,
    userId: context.userId });
  const targetItems = await readItems(context, target);
  const lines = targetItems.filter(isLineWithoutPrice);
  const proposals = await buildProposals({ context, target, targetItems, lines, catalogue: true, previous: true });
  const path = sectionPaths(targetItems);
  return priceProposalPreviewSchema.parse({
    version: { id: target.version.id, updated_at: target.version.updated_at, total_ht_cents: target.version.total_ht_cents,
      currency: priceProposalCurrency(target.version.currency) },
    searched_line_count: lines.length,
    lines: lines.map((line) => ({
      line_id: line.id, title: line.title, unit_code: line.unit_code, quantity: line.quantity === null ? null : Number(line.quantity),
      section_path: path(line), line_nature: line.line_nature ?? null, current_gross_ht_cents: proposals.currentGross.get(line.id) ?? 0,
      proposals: (proposals.byLine.get(line.id) ?? []).map((proposal) => {
        const origin = proposal.originVersionId ? proposals.origins.get(proposal.originVersionId) : undefined;
        return {
          proposal_id: proposal.proposalId, source: proposal.source, confidence: proposal.confidence, exact: proposal.exact,
          score: proposal.score, differences: proposal.differences, designation: proposal.designation,
          supply_cost_cents: proposal.supplyCostCents, hours_per_unit: proposal.hoursPerUnit, pu_ht_cents: proposal.puHtCents,
          line_gross_ht_cents: proposal.grossHtCents,
          scope: proposal.scope, explicit_choice_required: requiresExplicitChoice(line, proposal),
          price_date: proposal.priceDate, is_stale: proposal.isStale, supplier_name: proposal.supplierName,
          supplier_reference: proposal.supplierReference, product_reference: proposal.productReference,
          transport_mode: proposal.transportMode,
          origin_estimate: origin ? { ...origin, sold_pu_ht_cents: proposal.soldPuHtCents } : null,
        };
      }),
    })),
    sources: proposals.sources,
  });
}

const PLAN_ERROR_STATUS: Record<PriceProposalPlanErrorCode, 400 | 403 | 409 | 413 | 422> = {
  PRICE_PROPOSAL_NOT_DRAFT: 403, PRICE_PROPOSAL_TOO_MANY: 413, PRICE_PROPOSAL_DUPLICATE_LINE: 400,
  PRICE_PROPOSAL_LINE_NOT_FOUND: 409, PRICE_PROPOSAL_LINE_ALREADY_PRICED: 409, PRICE_PROPOSAL_STALE: 409,
  PRICE_PROPOSAL_PRICE_CHANGED: 409, PRICE_PROPOSAL_INVALID_AMOUNT: 422,
};

type BatchResults = Extract<Awaited<ReturnType<typeof executeEstimateBatch>>, { committed: true }>["results"];

/** A name-based UUID (SHA-256, version 5 layout) of a key and a text: the same pair always gives the same UUID. */
function derivedUuid(key: string, text: string) {
  const hash = createHash("sha256").update(`${key.toLowerCase()}\n${text}`).digest().subarray(0, 16);
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function applyResult(input: PriceProposalApplyInput, items: readonly ItemRow[], lineIds: readonly string[],
  results: BatchResults, version: { id: string; updated_at: string }): PriceProposalApplyResult {
  const titleOf = new Map(items.map((item) => [item.id, item.title]));
  const saved = new Map(results.flatMap((entry) => {
    const item = entry.status === "ok" ? (entry.data as { item?: { id?: string; pu_ht_cents?: number | null } }).item : undefined;
    return item?.id ? [[item.id, item.pu_ht_cents ?? null] as const] : [];
  }));
  const proposalOf = new Map(input.selections.map((selection) => [selection.line_id.toLowerCase(), selection.proposal_id]));
  return priceProposalApplySchema.parse({
    applied_count: lineIds.length,
    lines: lineIds.map((id) => ({ line_id: id, title: titleOf.get(id) ?? "",
      proposal_id: proposalOf.get(id.toLowerCase())!, pu_ht_cents: saved.get(id) ?? null })),
    version: { id: version.id, updated_at: version.updated_at },
  });
}

export async function applyPriceProposals(versionId: string, request: PriceProposalApplyInput,
  concurrencyToken: string | null): Promise<PriceProposalApplyResult> {
  // UUIDs compare case-insensitively, like the fingerprint: the database's lines and proposals are lower case.
  const input: PriceProposalApplyInput = { ...request, selections: request.selections.map((selection) => ({
    ...selection, line_id: selection.line_id.toLowerCase(), proposal_id: selection.proposal_id.toLowerCase() })) };
  const { context, target } = await readTarget(versionId);
  if (!concurrencyToken?.trim()) throw badRequest("Jeton de concurrence manquant (If-Match).", undefined, "VERSION_TOKEN_REQUIRED");
  const targetItems = await readItems(context, target);
  // The write's key binds the client's key to the request's canonical fingerprint: a receipt is only found, and replayed,
  // for the very same request. A replay returns its first success whatever the draft's token has become since.
  const operationKey = derivedUuid(input.operation_key, priceProposalRequestFingerprint({
    versionId: target.version.id, targetUpdatedAt: input.target_updated_at, selections: input.selections }));
  const receipt = await getEstimateBatchReceipt(target.version.id, operationKey);
  if (receipt) {
    const lineIds = receipt.receipt.operations.map((operation) => String((operation as { id?: unknown }).id ?? ""));
    return applyResult(input, targetItems, lineIds, receipt.results, receipt.version);
  }
  assertDraftStatus(target.version.status);
  // The editor's queue sends its latest token: the search's own token, exact to the microsecond, proves the user saw
  // these lines as they are.
  if (!sameEstimateVersionToken(target.version.updated_at, input.target_updated_at)) {
    throw conflict("Ce devis a changé depuis la recherche des prix (enregistrement en cours ou autre écriture). Relancez la recherche.",
      undefined, "PRICE_PROPOSAL_TARGET_CHANGED");
  }
  const selected = new Set(input.selections.map((selection) => selection.line_id));
  const lines = targetItems.filter((item) => selected.has(item.id) && isLineWithoutPrice(item));
  const kinds = new Set(input.selections.map((selection) => selection.proposal_id.split(":")[0]));
  // Recomputed now, through the writer's simulation: a PU that is no longer the one confirmed refuses the whole batch.
  const proposals = await buildProposals({ context, target, targetItems, lines,
    catalogue: kinds.has("offer") || kinds.has("article"), previous: kinds.has("estimate-line"),
    only: new Map(input.selections.map((selection) => [selection.line_id, selection.proposal_id])) });
  let operations;
  try {
    // FO selection tokens derive from the write's key: a concurrent copy of this request writes the same operations,
    // which the writer then replays instead of refusing.
    operations = planPriceProposalOperations({ status: target.version.status, lines: targetItems, selections: input.selections,
      proposals: proposals.byLine, newSelectionId: (lineId) => derivedUuid(operationKey, `selection:${lineId.toLowerCase()}`) });
  } catch (error) {
    if (!(error instanceof PriceProposalPlanError)) throw error;
    throw new ApiError({ status: PLAN_ERROR_STATUS[error.code], code: error.code, message: `${error.message} Aucun prix n’a été appliqué.`,
      details: error.lineId ? { line_id: error.lineId } : undefined });
  }
  const result = await executeEstimateBatch(target.version.id, operations as BatchOperations, {
    concurrencyToken, operationKey, maxOperations: operations.length, targetItems,
  }).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === "ESTIMATE_BATCH_IDEMPOTENCY_CONFLICT") {
      throw conflict("Cette clé d’opération correspond à une autre application de prix. Aucun prix n’a été appliqué.",
        undefined, "PRICE_PROPOSAL_IDEMPOTENCY_CONFLICT");
    }
    if (error instanceof ApiError && error.code === "ESTIMATE_BATCH_RECEIPT_TOO_LARGE") {
      throw new ApiError({ status: 413, code: "PRICE_PROPOSAL_TOO_LARGE", message:
        "Cette application dépasse la taille d’une écriture atomique. Appliquez les prix en plusieurs fois. Aucun prix n’a été appliqué." });
    }
    throw error;
  });
  if (!result.committed) {
    const failed = result.results.at(-1);
    const title = failed ? targetItems.find((item) => item.id === operations[failed.index]?.id)?.title : undefined;
    const code = failed?.status === "error" ? failed.code : "PRICE_PROPOSAL_REFUSED";
    const cause = failed?.status === "error" ? failed.message : "Application refusée.";
    throw new ApiError({ status: /CONFLICT|STALE|LOCK/.test(code) ? 409 : 400, code,
      message: `${title ? `« ${title} » : ` : ""}${cause} Aucun prix n’a été appliqué.` });
  }
  return applyResult(input, targetItems, operations.map((operation) => operation.id), result.results, result.version);
}
